#!/usr/bin/env python3
"""
extensions/touchpad/helpers/evdev_helper.py

Minimal, hardened open-on-demand Linux evdev touchpad reader using Python 3
standard library modules only. Communicates via bounded NDJSON over stdin/stdout.
"""

import errno
import fcntl
import glob
import json
import os
import re
import select
import stat
import struct
import sys
import time

PROTOCOL_VERSION = 1
MAX_CMD_LINE_BYTES = 4096
INPUT_MAJOR = 13
MAX_MT_SLOTS = 32
MOVE_THROTTLE_INTERVAL_S = 0.016

EVENT_NODE_RE = re.compile(r"^/dev/input/event[0-9]+$")

# Linux asm-generic ioctl encoding
_IOC_NRBITS = 8
_IOC_TYPEBITS = 8
_IOC_SIZEBITS = 14
_IOC_DIRBITS = 2

_IOC_NRSHIFT = 0
_IOC_TYPESHIFT = _IOC_NRSHIFT + _IOC_NRBITS
_IOC_SIZESHIFT = _IOC_TYPESHIFT + _IOC_TYPEBITS
_IOC_DIRSHIFT = _IOC_SIZESHIFT + _IOC_SIZEBITS

_IOC_NONE = 0
_IOC_WRITE = 1
_IOC_READ = 2


def _IOC(direction, ioc_type, nr, size):
    return (
        (direction << _IOC_DIRSHIFT)
        | (ord(ioc_type) << _IOC_TYPESHIFT)
        | (nr << _IOC_NRSHIFT)
        | (size << _IOC_SIZESHIFT)
    )


def _IOR(ioc_type, nr, size):
    return _IOC(_IOC_READ, ioc_type, nr, size)


def EVIOCGNAME(length):
    return _IOC(_IOC_READ, "E", 0x06, length)


def EVIOCGPROP(length):
    return _IOC(_IOC_READ, "E", 0x09, length)


def EVIOCGMTSLOTS(length):
    return _IOC(_IOC_READ, "E", 0x0A, length)


def EVIOCGKEY(length):
    return _IOC(_IOC_READ, "E", 0x18, length)


def EVIOCGBIT(ev_type, length):
    return _IOC(_IOC_READ, "E", 0x20 + ev_type, length)


def EVIOCGABS(abs_code):
    return _IOR("E", 0x40 + abs_code, 24)


# Linux input event constants
EV_SYN = 0x00
EV_KEY = 0x01
EV_ABS = 0x03
EV_MAX = 0x1F

SYN_REPORT = 0
SYN_DROPPED = 3

KEY_MAX = 0x2FF
ABS_MAX = 0x3F
INPUT_PROP_MAX = 0x1F

INPUT_PROP_DIRECT = 0x01

BTN_LEFT = 0x110
BTN_TOOL_FINGER = 0x145
BTN_TOUCH = 0x14A
BTN_TOOL_DOUBLETAP = 0x14D
BTN_TOOL_TRIPLETAP = 0x14E
BTN_TOOL_QUADTAP = 0x14F

ABS_X = 0x00
ABS_Y = 0x01
ABS_MT_SLOT = 0x2F
ABS_MT_TOUCH_MAJOR = 0x30
ABS_MT_POSITION_X = 0x35
ABS_MT_POSITION_Y = 0x36
ABS_MT_TOOL_TYPE = 0x37
ABS_MT_TRACKING_ID = 0x39

MT_TOOL_FINGER = 0
MT_TOOL_PEN = 1
MT_TOOL_PALM = 2

# Native struct input_event: (tv_sec, tv_usec, type, code, value)
# Signed __s32 value matches kernel ABI so ABS_MT_TRACKING_ID == -1 unpacks directly.
INPUT_EVENT_STRUCT = struct.Struct("llHHi")
INPUT_EVENT_SIZE = INPUT_EVENT_STRUCT.size
ABSINFO_STRUCT = struct.Struct("6i")

PR_SET_PDEATHSIG = 1
SIGTERM = 15


def _setup_parent_death_signal():
    """Ensure the helper terminates immediately if the parent process dies."""
    try:
        import ctypes

        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.prctl(PR_SET_PDEATHSIG, SIGTERM, 0, 0, 0)
    except Exception:
        pass
    if os.getppid() == 1:
        sys.exit(0)


def _clamp01(value):
    if value < 0.0:
        return 0.0
    if value > 1.0:
        return 1.0
    return value


def _test_bit(buf, bit):
    byte_index = bit // 8
    if byte_index < 0 or byte_index >= len(buf):
        return False
    return bool(buf[byte_index] & (1 << (bit % 8)))


def _ioctl_bytes(fd, request, size):
    buf = bytearray(size)
    fcntl.ioctl(fd, request, buf, True)
    return bytes(buf)


def _read_absinfo(fd, code):
    raw = _ioctl_bytes(fd, EVIOCGABS(code), ABSINFO_STRUCT.size)
    # (value, minimum, maximum, fuzz, flat, resolution)
    return ABSINFO_STRUCT.unpack(raw)


def _query_mt_slots(fd, code, num_slots):
    buf = bytearray(struct.pack("I", code) + (b"\x00" * (4 * num_slots)))
    fcntl.ioctl(fd, EVIOCGMTSLOTS(len(buf)), buf, True)
    return list(struct.unpack_from(f"{num_slots}i", buf, 4))


def _read_device_name(fd, fallback_path):
    try:
        raw = _ioctl_bytes(fd, EVIOCGNAME(256), 256)
        name = raw.split(b"\x00", 1)[0].decode("utf-8", errors="replace").strip()
        if name:
            return name
    except OSError:
        pass
    return os.path.basename(fallback_path)


def _has_keyboard_keys(key_bits):
    """Reject any device advertising standard keyboard keycodes in 1..0xFF."""
    if len(key_bits) < 32:
        return True
    # Byte 0 covers codes 0..7; bit 0 is KEY_RESERVED, bits 1..7 are keys.
    if (key_bits[0] & 0xFE) != 0:
        return True
    # Bytes 1..31 cover codes 0x08..0xFF.
    for byte in key_bits[1:32]:
        if byte != 0:
            return True
    return False


def _validate_touchpad_fd(fd, path):
    """
    Validate that an already-opened evdev FD belongs to a safe, non-keyboard,
    non-touchscreen touchpad device. Returns capability metadata dict or None.
    """
    st = os.fstat(fd)
    if not stat.S_ISCHR(st.st_mode):
        return None
    if os.major(st.st_rdev) != INPUT_MAJOR:
        return None

    ev_bits = _ioctl_bytes(fd, EVIOCGBIT(0, (EV_MAX // 8) + 1), (EV_MAX // 8) + 1)
    if not (_test_bit(ev_bits, EV_ABS) and _test_bit(ev_bits, EV_KEY)):
        return None

    key_len = (KEY_MAX // 8) + 1
    key_bits = _ioctl_bytes(fd, EVIOCGBIT(EV_KEY, key_len), key_len)
    if _has_keyboard_keys(key_bits):
        return None
    if not (_test_bit(key_bits, BTN_TOUCH) or _test_bit(key_bits, BTN_TOOL_FINGER)):
        return None

    prop_len = (INPUT_PROP_MAX // 8) + 1
    try:
        prop_bits = _ioctl_bytes(fd, EVIOCGPROP(prop_len), prop_len)
        if _test_bit(prop_bits, INPUT_PROP_DIRECT):
            return None
    except OSError:
        # Older drivers may not support EVIOCGPROP; continue validation
        pass

    abs_len = (ABS_MAX // 8) + 1
    abs_bits = _ioctl_bytes(fd, EVIOCGBIT(EV_ABS, abs_len), abs_len)

    has_mt_xy = _test_bit(abs_bits, ABS_MT_POSITION_X) and _test_bit(
        abs_bits, ABS_MT_POSITION_Y
    )
    has_st_xy = _test_bit(abs_bits, ABS_X) and _test_bit(abs_bits, ABS_Y)

    use_mt = False
    x_info = None
    y_info = None

    if has_mt_xy:
        try:
            mx = _read_absinfo(fd, ABS_MT_POSITION_X)
            my = _read_absinfo(fd, ABS_MT_POSITION_Y)
            if mx[2] > mx[1] and my[2] > my[1]:
                use_mt = True
                x_info = mx
                y_info = my
        except OSError:
            pass

    if not use_mt and has_st_xy:
        try:
            sx = _read_absinfo(fd, ABS_X)
            sy = _read_absinfo(fd, ABS_Y)
            if sx[2] > sx[1] and sy[2] > sy[1]:
                x_info = sx
                y_info = sy
        except OSError:
            pass

    if x_info is None or y_info is None:
        return None

    has_mt_slot = use_mt and _test_bit(abs_bits, ABS_MT_SLOT)
    has_mt_tracking = use_mt and _test_bit(abs_bits, ABS_MT_TRACKING_ID)
    has_mt_tool_type = use_mt and _test_bit(abs_bits, ABS_MT_TOOL_TYPE)
    has_mt_major = use_mt and _test_bit(abs_bits, ABS_MT_TOUCH_MAJOR)

    slot_min = 0
    num_slots = 1
    if has_mt_slot:
        try:
            slot_info = _read_absinfo(fd, ABS_MT_SLOT)
            slot_min = slot_info[1]
            span = (slot_info[2] - slot_info[1]) + 1
            if span >= 1:
                num_slots = min(span, MAX_MT_SLOTS)
        except OSError:
            has_mt_slot = False
            num_slots = 1

    major_min = 0
    major_max = 0
    if has_mt_major:
        try:
            major_info = _read_absinfo(fd, ABS_MT_TOUCH_MAJOR)
            if major_info[2] > major_info[1]:
                major_min = major_info[1]
                major_max = major_info[2]
            else:
                has_mt_major = False
        except OSError:
            has_mt_major = False

    x_span = x_info[2] - x_info[1]
    y_span = y_info[2] - y_info[1]
    if x_info[5] > 0 and y_info[5] > 0 and y_span > 0:
        raw_aspect = (x_span / float(x_info[5])) / (y_span / float(y_info[5]))
    elif y_span > 0:
        raw_aspect = x_span / float(y_span)
    else:
        raw_aspect = 1.625
    aspect_ratio = round(max(1.1, min(2.2, raw_aspect)), 3)

    name = _read_device_name(fd, path)
    return {
        "path": path,
        "name": name,
        "use_mt": use_mt,
        "mt_protocol_b": bool(use_mt and has_mt_slot and has_mt_tracking),
        "has_mt_slot": has_mt_slot,
        "has_mt_tracking": has_mt_tracking,
        "has_mt_tool_type": has_mt_tool_type,
        "has_mt_major": has_mt_major,
        "slot_min": slot_min,
        "num_slots": num_slots,
        "x_min": x_info[1],
        "x_max": x_info[2],
        "y_min": y_info[1],
        "y_max": y_info[2],
        "major_min": major_min,
        "major_max": major_max,
        "aspect_ratio": aspect_ratio,
    }


def _sorted_event_nodes():
    nodes = []
    for path in glob.glob("/dev/input/event*"):
        if EVENT_NODE_RE.match(path):
            num = int(path[len("/dev/input/event") :])
            nodes.append((num, path))
    nodes.sort(key=lambda item: item[0])
    return [path for _, path in nodes]


def _open_validated_node(path):
    """
    Open a single /dev/input/eventN path safely without following symlinks.
    Returns (fd, caps, err_code). Caller owns fd if fd is not None.
    """
    if not EVENT_NODE_RE.match(path):
        return None, None, errno.EINVAL

    real_path = os.path.realpath(path)
    if not EVENT_NODE_RE.match(real_path):
        return None, None, errno.EINVAL

    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
    try:
        fd = os.open(real_path, flags)
    except OSError as exc:
        return None, None, exc.errno or errno.EIO

    try:
        caps = _validate_touchpad_fd(fd, real_path)
    except OSError as exc:
        os.close(fd)
        return None, None, exc.errno or errno.EIO

    if caps is None:
        os.close(fd)
        return None, None, 0

    return fd, caps, 0


class TouchpadSession:
    """Maintains multi-touch slot state and normalizes evdev frames."""

    def __init__(self, fd, caps, clock=time.monotonic, move_throttle_s=MOVE_THROTTLE_INTERVAL_S):
        self.fd = fd
        self.caps = caps
        self._clock = clock
        self.move_throttle_s = max(0.0, float(move_throttle_s))
        self.name = caps["name"]
        self.num_slots = caps["num_slots"]
        self.slot_min = caps["slot_min"]
        self.current_slot = 0
        self.primary_slot = 0
        self.slots = []
        self.btn_touch = False
        self.btn_left = False
        self.btn_tool_finger = False
        self.btn_tool_doubletap = False
        self.btn_tool_tripletap = False
        self.btn_tool_quadtap = False
        self.dropping = False
        self.last_emitted_frame = None
        self.last_emit_time = 0.0
        self.pending_frame = None
        self._reset_state()
        if self.fd is not None:
            self.seed_state()

    def _reset_state(self):
        x_mid = (self.caps["x_min"] + self.caps["x_max"]) // 2
        y_mid = (self.caps["y_min"] + self.caps["y_max"]) // 2
        self.slots = [
            {
                "tracking_id": -1,
                "x": x_mid,
                "y": y_mid,
                "tool_type": MT_TOOL_FINGER,
                "major": self.caps["major_min"],
            }
            for _ in range(self.num_slots)
        ]
        self.current_slot = 0
        self.primary_slot = 0
        self.btn_touch = False
        self.btn_left = False
        self.btn_tool_finger = False
        self.btn_tool_doubletap = False
        self.btn_tool_tripletap = False
        self.btn_tool_quadtap = False
        self.last_emitted_frame = None
        self.last_emit_time = 0.0
        self.pending_frame = None

    def seed_state(self):
        """Seed key bits, active slot, and per-slot coordinates directly from the kernel."""
        self._reset_state()
        key_len = (KEY_MAX // 8) + 1
        try:
            key_state = _ioctl_bytes(self.fd, EVIOCGKEY(key_len), key_len)
            self.btn_touch = _test_bit(key_state, BTN_TOUCH)
            self.btn_left = _test_bit(key_state, BTN_LEFT)
            self.btn_tool_finger = _test_bit(key_state, BTN_TOOL_FINGER)
            self.btn_tool_doubletap = _test_bit(key_state, BTN_TOOL_DOUBLETAP)
            self.btn_tool_tripletap = _test_bit(key_state, BTN_TOOL_TRIPLETAP)
            self.btn_tool_quadtap = _test_bit(key_state, BTN_TOOL_QUADTAP)
        except OSError:
            pass

        if self.caps["mt_protocol_b"]:
            try:
                slot_info = _read_absinfo(self.fd, ABS_MT_SLOT)
                idx = slot_info[0] - self.slot_min
                if 0 <= idx < self.num_slots:
                    self.current_slot = idx
            except OSError:
                self.current_slot = 0

            self._seed_mt_slots()
        else:
            x_code = ABS_MT_POSITION_X if self.caps["use_mt"] else ABS_X
            y_code = ABS_MT_POSITION_Y if self.caps["use_mt"] else ABS_Y
            try:
                self.slots[0]["x"] = _read_absinfo(self.fd, x_code)[0]
                self.slots[0]["y"] = _read_absinfo(self.fd, y_code)[0]
            except OSError:
                pass
            self.slots[0]["tracking_id"] = 0 if self.btn_touch else -1

    def _seed_mt_slots(self):
        n = self.num_slots
        try:
            tids = _query_mt_slots(self.fd, ABS_MT_TRACKING_ID, n)
            for i in range(n):
                self.slots[i]["tracking_id"] = tids[i]
        except OSError:
            pass

        try:
            xs = _query_mt_slots(self.fd, ABS_MT_POSITION_X, n)
            for i in range(n):
                self.slots[i]["x"] = xs[i]
        except OSError:
            pass

        try:
            ys = _query_mt_slots(self.fd, ABS_MT_POSITION_Y, n)
            for i in range(n):
                self.slots[i]["y"] = ys[i]
        except OSError:
            pass

        if self.caps["has_mt_tool_type"]:
            try:
                tools = _query_mt_slots(self.fd, ABS_MT_TOOL_TYPE, n)
                for i in range(n):
                    self.slots[i]["tool_type"] = tools[i]
            except OSError:
                pass

        if self.caps["has_mt_major"]:
            try:
                majors = _query_mt_slots(self.fd, ABS_MT_TOUCH_MAJOR, n)
                for i in range(n):
                    self.slots[i]["major"] = majors[i]
            except OSError:
                pass

    def close(self):
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = None

    def build_frame(self):
        if self.caps["mt_protocol_b"]:
            active_indices = [
                i for i, slot in enumerate(self.slots) if slot["tracking_id"] >= 0
            ]
        else:
            active_indices = [0] if self.btn_touch else []

        tool_fingers = 0
        if self.btn_tool_quadtap:
            tool_fingers = 4
        elif self.btn_tool_tripletap:
            tool_fingers = 3
        elif self.btn_tool_doubletap:
            tool_fingers = 2
        elif self.btn_tool_finger:
            tool_fingers = 1

        touching = bool(active_indices) or self.btn_touch
        if touching:
            fingers = max(len(active_indices), tool_fingers, 1)
        else:
            fingers = 0

        if active_indices:
            if self.primary_slot not in active_indices:
                self.primary_slot = active_indices[0]
            slot = self.slots[self.primary_slot]
            palm = any(
                self.slots[i]["tool_type"] == MT_TOOL_PALM for i in active_indices
            )
        else:
            slot = self.slots[self.primary_slot if 0 <= self.primary_slot < self.num_slots else 0]
            palm = False

        x_span = float(self.caps["x_max"] - self.caps["x_min"])
        y_span = float(self.caps["y_max"] - self.caps["y_min"])
        norm_x = _clamp01((slot["x"] - self.caps["x_min"]) / x_span) if x_span > 0 else 0.5
        norm_y = _clamp01((slot["y"] - self.caps["y_min"]) / y_span) if y_span > 0 else 0.5

        if self.caps["has_mt_major"]:
            m_span = float(self.caps["major_max"] - self.caps["major_min"])
            norm_major = (
                _clamp01((slot["major"] - self.caps["major_min"]) / m_span)
                if m_span > 0
                else 0.0
            )
        else:
            norm_major = 0.0

        return {
            "type": "frame",
            "touching": touching,
            "fingers": fingers,
            "clicked": bool(self.btn_left),
            "palm": palm,
            "x": round(norm_x, 4),
            "y": round(norm_y, 4),
            "major": round(norm_major, 4),
        }

    def record_emitted(self, frame):
        self.last_emitted_frame = frame
        self.last_emit_time = self._clock()
        self.pending_frame = None

    def pending_timeout(self):
        if self.pending_frame is None:
            return None
        remaining = self.move_throttle_s - (self._clock() - self.last_emit_time)
        return remaining if remaining > 0.0 else 0.0

    def flush_pending(self, emit):
        if self.pending_frame is None:
            return
        now = self._clock()
        if (now - self.last_emit_time) < self.move_throttle_s:
            return
        frame = self.pending_frame
        self.pending_frame = None
        if frame != self.last_emitted_frame:
            self.last_emitted_frame = frame
            self.last_emit_time = now
            emit(frame)

    def _is_immediate_transition(self, frame):
        prev = self.last_emitted_frame
        if prev is None:
            return True
        return (
            frame["touching"] != prev["touching"]
            or frame["clicked"] != prev["clicked"]
            or frame["fingers"] != prev["fingers"]
            or frame["palm"] != prev["palm"]
        )

    def process_event(self, ev_type, code, value, emit):
        if ev_type == EV_SYN:
            if code == SYN_DROPPED:
                self.dropping = True
                emit({"type": "reset"})
                if self.fd is not None:
                    self.seed_state()
                else:
                    self._reset_state()
                return
            if code == SYN_REPORT:
                if self.dropping:
                    self.dropping = False
                    if self.fd is not None:
                        self.seed_state()
                    else:
                        self._reset_state()
                frame = self.build_frame()
                if frame == self.last_emitted_frame:
                    self.pending_frame = None
                    return
                now = self._clock()
                if self._is_immediate_transition(frame) or (
                    now - self.last_emit_time
                ) >= self.move_throttle_s:
                    self.last_emitted_frame = frame
                    self.last_emit_time = now
                    self.pending_frame = None
                    emit(frame)
                else:
                    self.pending_frame = frame
            return

        if self.dropping:
            return

        if ev_type == EV_KEY:
            pressed = bool(value)
            if code == BTN_TOUCH:
                self.btn_touch = pressed
                if not self.caps["mt_protocol_b"]:
                    self.slots[0]["tracking_id"] = 0 if pressed else -1
            elif code == BTN_LEFT:
                self.btn_left = pressed
            elif code == BTN_TOOL_FINGER:
                self.btn_tool_finger = pressed
            elif code == BTN_TOOL_DOUBLETAP:
                self.btn_tool_doubletap = pressed
            elif code == BTN_TOOL_TRIPLETAP:
                self.btn_tool_tripletap = pressed
            elif code == BTN_TOOL_QUADTAP:
                self.btn_tool_quadtap = pressed
            return

        if ev_type == EV_ABS:
            if code == ABS_MT_SLOT and self.caps["has_mt_slot"]:
                idx = value - self.slot_min
                if 0 <= idx < self.num_slots:
                    self.current_slot = idx
                return

            slot = self.slots[self.current_slot]
            if code == ABS_MT_TRACKING_ID and self.caps["has_mt_tracking"]:
                slot["tracking_id"] = value
            elif code == ABS_MT_POSITION_X and self.caps["use_mt"]:
                slot["x"] = value
            elif code == ABS_MT_POSITION_Y and self.caps["use_mt"]:
                slot["y"] = value
            elif code == ABS_MT_TOOL_TYPE and self.caps["has_mt_tool_type"]:
                slot["tool_type"] = value
            elif code == ABS_MT_TOUCH_MAJOR and self.caps["has_mt_major"]:
                slot["major"] = value
            elif code == ABS_X and not self.caps["use_mt"]:
                self.slots[0]["x"] = value
            elif code == ABS_Y and not self.caps["use_mt"]:
                self.slots[0]["y"] = value


def _write_message(stdout_fd, payload):
    data = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
    view = memoryview(data)
    written = 0
    total = len(data)
    while written < total:
        try:
            n = os.write(stdout_fd, view[written:])
        except BrokenPipeError:
            sys.exit(0)
        except OSError as exc:
            if exc.errno in (errno.EPIPE, errno.EBADF):
                sys.exit(0)
            if exc.errno == errno.EINTR:
                continue
            raise
        if n <= 0:
            sys.exit(0)
        written += n


def _handle_probe():
    nodes = _sorted_event_nodes()
    found_nodes = len(nodes)
    had_permission_denied = False
    had_error = False
    device_name = None
    aspect_ratio = None

    for path in nodes:
        fd = None
        try:
            fd, caps, err_code = _open_validated_node(path)
            if fd is not None and caps is not None:
                device_name = caps["name"]
                aspect_ratio = caps.get("aspect_ratio")
                break
            if err_code in (errno.EACCES, errno.EPERM):
                had_permission_denied = True
            elif err_code not in (0, errno.ENOENT, errno.ENODEV):
                had_error = True
        finally:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass

    if device_name is not None:
        result = {
            "type": "probe",
            "foundNodes": found_nodes,
            "accessible": True,
            "deviceName": device_name,
            "reason": "ok",
        }
        if aspect_ratio is not None:
            result["aspectRatio"] = aspect_ratio
        return result
    if found_nodes == 0:
        reason = "no-touchpad"
    elif had_permission_denied:
        reason = "permission-denied"
    elif had_error:
        reason = "error"
    else:
        reason = "no-touchpad"

    return {
        "type": "probe",
        "foundNodes": found_nodes,
        "accessible": False,
        "deviceName": None,
        "reason": reason,
    }


def _open_touchpad_session():
    nodes = _sorted_event_nodes()
    had_permission_denied = False

    for path in nodes:
        fd, caps, err_code = _open_validated_node(path)
        if fd is not None and caps is not None:
            return TouchpadSession(fd, caps), "ok"
        if err_code in (errno.EACCES, errno.EPERM):
            had_permission_denied = True

    reason = "permission-denied" if had_permission_denied else "no-touchpad"
    return None, reason


def _drain_evdev(session, emit):
    """Read all currently queued input_event structs from non-blocking evdev FD."""
    buf = bytearray()
    while True:
        try:
            chunk = os.read(session.fd, INPUT_EVENT_SIZE * 64)
        except BlockingIOError:
            break
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                break
            if exc.errno == errno.EINTR:
                continue
            if exc.errno in (errno.ENODEV, errno.EIO, errno.EBADF):
                return False
            return False

        if not chunk:
            return False

        buf.extend(chunk)
        offset = 0
        limit = len(buf) - (len(buf) % INPUT_EVENT_SIZE)
        while offset < limit:
            _sec, _usec, ev_type, code, value = INPUT_EVENT_STRUCT.unpack_from(
                buf, offset
            )
            offset += INPUT_EVENT_SIZE
            session.process_event(ev_type, code, value, emit)
        if offset:
            del buf[:offset]

    return True


def main():
    _setup_parent_death_signal()

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()

    def emit(payload):
        _write_message(stdout_fd, payload)

    emit({"type": "ready", "version": PROTOCOL_VERSION})

    session = None
    stdin_buf = bytearray()
    discard_until_newline = False

    def close_session():
        nonlocal session
        if session is not None:
            session.close()
            session = None

    def dispatch_command(raw_line):
        nonlocal session
        try:
            msg = json.loads(raw_line.decode("utf-8"))
        except Exception:
            return False

        if not isinstance(msg, dict):
            return False

        cmd = msg.get("cmd")
        if cmd == "probe":
            emit(_handle_probe())
        elif cmd == "start":
            close_session()
            new_session, reason = _open_touchpad_session()
            if new_session is not None:
                session = new_session
                emit(
                    {
                        "type": "status",
                        "layer": 1,
                        "deviceName": session.name,
                        "aspectRatio": session.caps["aspect_ratio"],
                    }
                )
                initial_frame = session.build_frame()
                if initial_frame["touching"] or initial_frame["clicked"]:
                    session.record_emitted(initial_frame)
                    emit(initial_frame)
            else:
                emit(
                    {
                        "type": "status",
                        "layer": 2,
                        "reason": reason,
                    }
                )
        elif cmd == "stop":
            close_session()
        elif cmd == "quit":
            close_session()
            return True
        return False

    try:
        while True:
            read_fds = [stdin_fd]
            if session is not None and session.fd is not None:
                read_fds.append(session.fd)

            timeout = session.pending_timeout() if session is not None else None
            try:
                readable, _, _ = select.select(read_fds, [], [], timeout)
            except InterruptedError:
                continue
            except OSError as exc:
                if exc.errno == errno.EINTR:
                    continue
                if session is not None:
                    close_session()
                    emit(
                        {
                            "type": "status",
                            "layer": 2,
                            "reason": "device-disconnected",
                        }
                    )
                    continue
                break

            if stdin_fd in readable:
                try:
                    chunk = os.read(stdin_fd, MAX_CMD_LINE_BYTES)
                except InterruptedError:
                    chunk = None
                except OSError as exc:
                    if exc.errno == errno.EINTR:
                        chunk = None
                    else:
                        break

                if chunk == b"":
                    break

                if chunk:
                    stdin_buf.extend(chunk)
                    while True:
                        nl = stdin_buf.find(b"\n")
                        if nl == -1:
                            if len(stdin_buf) > MAX_CMD_LINE_BYTES:
                                stdin_buf.clear()
                                discard_until_newline = True
                            break

                        line = bytes(stdin_buf[:nl])
                        del stdin_buf[: nl + 1]

                        if discard_until_newline:
                            discard_until_newline = False
                            continue

                        if len(line) > MAX_CMD_LINE_BYTES:
                            continue

                        line = line.strip()
                        if not line:
                            continue

                        should_quit = dispatch_command(line)
                        if should_quit:
                            return

            if session is not None and session.fd in readable:
                ok = _drain_evdev(session, emit)
                if not ok:
                    close_session()
                    emit(
                        {
                            "type": "status",
                            "layer": 2,
                            "reason": "device-disconnected",
                        }
                    )

            if session is not None:
                session.flush_pending(emit)
    except KeyboardInterrupt:
        pass
    finally:
        close_session()


if __name__ == "__main__":
    main()
