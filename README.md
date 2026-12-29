<p align="left">
  <img src="assets/nomon-wordmark.svg" alt="nomon" width="300" />
</p>

Zero-dependency monorepo for lightweight, performant, and conflict-free GNOME Shell 50 extensions and native GTK 4 + Libadwaita desktop applications sharing one calm obsidian design language.

**Interactive Showcase:** [bedwen.github.io/nomon](https://bedwen.github.io/nomon/)

## Extensions

All extensions target **GNOME Shell 50**, live in isolated directories under `extensions/`, and communicate only through explicit D-Bus, GSettings, or JSON contracts with zero cross-extension imports.

| Extension | UUID | Description |
| --- | --- | --- |
| **Nomon Island** (`extensions/island`) | `island@nomon.local` | Floating obsidian top bar replacing the default GNOME panel with spring animations, reorderable modules, live MPRIS media controls, notifications, quick toggles, micro-capsule mode, and fullscreen edge reveal. |
| **Nomon Inset** (`extensions/inset`) | `inset@nomon.local` | Padded maximize, gap-aware half/quarter/fill tiling, automatic BSP tiling, directional window swapping, and clean clearance around Nomon Island and floating docks without reserving workspace struts. |
| **Nomon File** (`extensions/file`) | `file@nomon.local` | Cursor-centered radial action wheel for non-destructive local conversion, metadata stripping, compression, archiving (ZIP / TAR.ZST), PDF merging, and SHA-256 checksum inspection without overwriting originals. |
| **Nomon Clip** (`extensions/clip`) | `clip@nomon.local` | Local clipboard history and pinned snippet vault with search, category filters, color swatches, incognito pause, password-manager exclusion, and optional auto-paste with zero external daemons. |
| **Nomon Focus** (`extensions/focus`) | `focus@nomon.local` | Decoupled Pomodoro focus timer (`org.nomon.Focus`) with companion capsule or integrated Island mode, automatic Do Not Disturb, and session tracking. |
| **Nomon Shelf** (`extensions/shelf`) | `shelf@nomon.local` | Offline temporary drag-and-drop staging shelf (`org.nomon.Shelf`) for local files, text snippets, links, and images with configurable slots (3–8), FIFO/reject overflow policy, and optional Nomon Island drop-shelf integration. |
| **Nomon Salah (Experimental)** (`extensions/salah`) | `salah@nomon.local` | Experimental offline prayer times and Hijri calendar (`org.nomon.Salah`) using the Jean Meeus astronomical ephemeris with zero network access, configurable pre-prayer reminders, and optional Nomon Island card integration. |
| **Nomon Touchpad (Beta · Experimental)** (`extensions/touchpad`) | `touchpad@nomon.local` | Experimental hybrid touchpad control surface turning perimeter edges into continuous sliders and the center into a tactile action grid. Works without root in Gesture mode, or with an optional strict read-only (`MODE="0640"`) `nomon-touchpad` group udev rule for physical coordinates. |

## Native GTK 4 + Libadwaita Applications

Written in pure GJS with zero third-party runtime dependencies:

- **Nomon Manager** (`tools/manager.js`, launch with `make ui`) — Split-view Libadwaita control center for toggling extensions, customizing themes and colors with GNOME theme sync (`Ctrl+,`), viewing live Cairo desktop previews, opening extension preferences, running static quality checks, and performing offline/cache-only CLI tool version checks.
- **Nomon Focus App** (`tools/focus.js`, launch with `make focus`, install launcher with `make install-focus-app`) — Standalone GTK 4 / Libadwaita Focus app with session history charts and GStreamer ambient soundscapes. Synchronizes live over `org.nomon.Focus` when `focus@nomon.local` is active, and runs seamlessly standalone when it is absent or disabled.

## Architecture

- `extensions/` — Isolated source directory per extension (`extension.js`, `prefs.js`, `stylesheet.css`, `schemas/`, `metadata.json`, and unidirectional `logic/` → `services/` → `ui/` layers).
- `shared/` — Zero-dependency core modules bundled independently into each extension's `lib/shared/` directory during build:
  - `async.js` — Non-blocking asynchronous Gio/GLib file, subprocess, and D-Bus helpers.
  - `designTokens.js` — Shared obsidian color, spacing, and typography tokens mirroring `DESIGN.md`.
  - `focusSessionsLogic.js` — Pure session serialization and statistics logic for `~/.local/share/nomon-focus/sessions.json`.
  - `focusTimerLogic.js` — Pure Pomodoro timer state machine shared by `focus@nomon.local` and `tools/focus.js`.
  - `lifecycle.js` — `ResourceTracker` and scoped disposal helpers for signals, timers, cancellables, and cleanup callbacks.
  - `packageUpdateService.js` — Offline/cache-only async service (PackageKit D-Bus and distro CLI fallbacks) for local CLI tool version checks.
  - `packageUpdatesLogic.js` — Pure version comparison and tool dependency evaluation logic.
  - `salah/` — Pure offline Jean Meeus solar ephemeris prayer calculator, Hijri calendar conversion, schedule, and reminder logic.
  - `settings.js` — Safe GSettings key observation helpers integrated with `ResourceTracker`.
  - `shellThemeCssLogic.js` — Pure scoped `.nomon-<slug>-*` CSS override generator for GNOME Shell `St` stylesheets.
  - `shellThemeService.js` — Async runtime stylesheet loader/unloader syncing extensions with `theme.json` and GNOME theme changes.
  - `themeConfigService.js` — Non-blocking async reader/writer and file/GSettings monitor for shared Nomon theme settings.
  - `themeLogic.js` — Pure color math, WCAG contrast checks, GNOME/Yaru accent mapping, surface presets, and theme config validation.
- `tools/` — Native GTK 4 + Libadwaita entrypoints (`manager.js`, `focus.js`) and their modular logic/services/UI trees.
- `docs/` — Zero-dependency static interactive showcase published via GitHub Pages at [https://bedwen.github.io/nomon/](https://bedwen.github.io/nomon/) (preview locally with `make site`).
- `scripts/` — Build, installation, packaging, scaffolding, static quality check, nested dev session, and headless visual test scripts.
- `tests/` — Headless GJS unit and architectural contract test suite (`tests/runner.js`).

## Quick Start

```bash
# 1. Build and install core extensions (island, inset, file, clip, focus, shelf)
#    Experimental extensions (salah, touchpad) are excluded by default.
make install

#    Or install specific extensions / opt in to experimental ones:
make install EXT=island
make install EXTS="island inset"
make install EXT=island,salah
make install EXT=touchpad
make install EXTS=all

# 2. Update only currently installed extensions after pulling latest changes
make update

# 3. Launch the native GTK 4 / Libadwaita extension manager
make ui

# 4. Launch the standalone GTK 4 / Libadwaita Focus app
make focus

# 5. Run static quality checks and GJS unit tests (covers all extensions, including experimental)
make check && make test
```

### Standalone Release Downloads & Updater

Pre-packaged per-extension `.shell-extension.zip` archives and `SHA256SUMS.txt` checksums are published automatically on [GitHub Releases](https://github.com/bedwen/nomon/releases) for every version tag.

You can install or update directly from GitHub Releases without `git` or `make` using `scripts/install.sh` (verifies `SHA256SUMS.txt` before installing):

```bash
# Update only currently installed @nomon.local extensions from the latest release
./scripts/install.sh --update

# Install specific extension(s), core extensions, or all release extensions
./scripts/install.sh --ext island,inset
./scripts/install.sh --core
./scripts/install.sh --all

# Pin a specific release tag or preview changes with --dry-run
./scripts/install.sh --update --tag v1.0.0 --dry-run
```

Or download and verify individual archives manually:

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
gnome-extensions install --force <uuid>.shell-extension.zip
```

On Wayland, log out and log back in after installing or updating so GNOME Shell reloads the extensions.

### All `Makefile` Commands

```bash
make new NAME=slug [TITLE="Name"]       # Scaffold a new extension
make build [EXT=slug | EXTS="a b"]      # Build all (including experimental) or selected extension(s) into dist/
make install [EXT=slug | EXTS="a b"]    # Install core extensions (opt in via EXT=salah, EXTS="island salah", or EXTS=all)
make update                             # Fast-forward pull and rebuild/reinstall only currently installed extensions
make uninstall EXT=slug | EXTS="a b"    # Uninstall selected extension(s) (or EXTS=all)
make pack [EXT=slug | EXTS="a b"]       # Package all (including experimental) or selected extension(s) as .shell-extension.zip
make check                              # Run sync I/O, monkey-patch, layering, docs, and schema checks across all extensions
make test                               # Run GJS unit test suite across all extensions
make ui                                 # Open native GTK 4 / Libadwaita manager UI
make focus                              # Open standalone GTK 4 / Libadwaita Focus app
make install-focus-app                  # Install ~/.local/bin/nomon-focus and .desktop entry
make uninstall-focus-app                # Remove Focus launcher and .desktop entry
make site                               # Serve docs/ locally on http://localhost:8080
make dev [EXT=slug]                     # Start an isolated nested GNOME Shell session
make test-visual [EXT=slug]             # Run isolated headless visual screenshot test
make logs                               # Tail GNOME Shell logs for extensions
make clean                              # Remove dist/ build artifacts
```

`EXT` also accepts comma-separated slugs (for example, `make install EXT=island,inset`), and `make check`, `make test`, `make build`, and `make pack` always cover all extensions—including experimental ones—when run without `EXT`/`EXTS` arguments.

## Performance & Architecture Principles

1. **Zero external runtime dependencies:** Built exclusively on system GJS, St, Clutter, GTK 4, Libadwaita, Gio/GLib, and GStreamer—no npm packages or third-party runtimes.
2. **Non-blocking main thread:** All file, subprocess, and D-Bus calls run asynchronously via `shared/async.js`, enforced statically by `make check`.
3. **Zero memory leaks:** All signals, timers, and cancellables are tracked with `ResourceTracker` (`shared/lifecycle.js`) and disposed cleanly in `disable()`.
4. **SOLID & unidirectional layering:** Pure `logic/` modules have zero GI/UI/service imports; `services/` and `ui/` never import each other and are wired via dependency injection.
5. **No raw monkey-patching:** Never mutate GNOME Shell prototypes directly; use public GNOME Shell 50 APIs and `InjectionManager` only when strictly necessary.
6. **GPU-composited animations:** Animate only transform and opacity properties (no layout-triggering `.ease()` geometry animations).
7. **Full isolation:** Each extension uses a unique UUID (`<slug>@nomon.local`), unique GSettings schema, and `.nomon-<slug>-*` prefixed CSS classes.

## Nomon Touchpad — Architecture & Read-Only Permission Model

`touchpad@nomon.local` is labeled **Beta · Experimental** and excluded from the default `make install` target (opt in with `make install EXT=touchpad` or `make install EXTS=all`).

- **How it works:** Zero-root **Gesture mode** runs directly inside GNOME Shell with no system rules required. Optional **Physical Surface mode** maps perimeter edge sliders and center grid tiles from normalized `[0..1]` touchpad coordinates.
- **Helper process:** Physical mode spawns `python3 -I -u -B helpers/evdev_helper.py` as your normal unprivileged user (never root) with zero network modules. It opens the touchpad file descriptor with `O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC` only while the overlay is active, closes it on release, exits after 30 s idle, and stops automatically when the screen locks.
- **Dedicated group (`nomon-touchpad`):** The optional manual rule at `/etc/udev/rules.d/70-nomon-touchpad.rules` creates an empty unprivileged group named `nomon-touchpad`. It never adds your user to `input` or `root`, avoiding keyboard access and privilege escalation. Log out and back in once after installing the rule so group membership takes effect.
- **Strict read-only permission (`MODE="0640"`):** Grants `crw-r-----` (owner read/write, group read-only, others none) so processes in the group cannot write events or inject clicks/keystrokes. Both udev tags and `ioctl` validation exclude keyboards (`ID_INPUT_KEYBOARD!="1"`, `ID_INPUT_KEY!="1"`, key codes `< 0x100`) and touchscreens (`ID_INPUT_TOUCHSCREEN!="1"`, `INPUT_PROP_DIRECT`). No `sudo` or `pkexec` command is ever executed automatically; copy the install or remove command directly from Preferences.

## Security & License

- **License:** Licensed under the [GNU General Public License v3.0 or later (GPL-3.0-or-later)](LICENSE).
- **Security:** To report a security vulnerability privately, please see [SECURITY.md](SECURITY.md).
