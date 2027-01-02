/**
 * shared/focusTimerLogic.js
 *
 * Pure, zero-dependency Pomodoro focus timer state machine and helpers.
 * Shared across the focus@nomon.local Shell extension (bundled into lib/shared/)
 * and the standalone GTK 4 / Libadwaita Focus application.
 */

export const FOCUS_PHASES = Object.freeze({
    FOCUS: 'focus',
    SHORT_BREAK: 'short_break',
    LONG_BREAK: 'long_break',
});

export const FOCUS_STATUS = Object.freeze({
    IDLE: 'idle',
    RUNNING: 'running',
    PAUSED: 'paused',
});

export const DISPLAY_MODES = Object.freeze({
    COMPANION: 'companion',
    INTEGRATED: 'integrated',
});

export const MIN_EXTEND_SEC = 60;
export const MAX_EXTEND_SEC = 3600;
export const DEFAULT_EXTEND_SEC = 300;
export const MAX_REMAINING_SEC = 7200;

export const DEFAULT_FOCUS_CONFIG = Object.freeze({
    focusDurationMin: 25,
    shortBreakMin: 5,
    longBreakMin: 15,
    sessionsBeforeLongBreak: 4,
    autoStartBreaks: false,
    autoStartFocus: false,
    defaultTag: 'Deep Work',
});

export const FOCUS_TIMER_SETTINGS_KEYS = Object.freeze([
    'focus-duration-min',
    'short-break-min',
    'long-break-min',
    'sessions-before-long-break',
    'auto-start-breaks',
    'auto-start-focus',
    'default-tag',
]);

const VALID_PHASES = new Set(Object.values(FOCUS_PHASES));

function clampInt(value, min, max, fallback) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return fallback;
    const rounded = Math.round(value);
    if (rounded < min)
        return min;
    if (rounded > max)
        return max;
    return rounded;
}

/**
 * Sanitizes a user tag string.
 *
 * @param {string|null|undefined} rawTag
 * @param {string} [fallback=DEFAULT_FOCUS_CONFIG.defaultTag]
 * @returns {string}
 */
export function normalizeTag(rawTag, fallback = DEFAULT_FOCUS_CONFIG.defaultTag) {
    if (typeof rawTag !== 'string')
        return fallback;
    const trimmed = rawTag.trim().slice(0, 64);
    return trimmed || fallback;
}

/**
 * Normalizes timer configuration values into safe bounds.
 *
 * @param {object} [raw]
 * @returns {object}
 */
export function normalizeFocusConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        focusDurationMin: clampInt(src.focusDurationMin, 1, 120, DEFAULT_FOCUS_CONFIG.focusDurationMin),
        shortBreakMin: clampInt(src.shortBreakMin, 1, 60, DEFAULT_FOCUS_CONFIG.shortBreakMin),
        longBreakMin: clampInt(src.longBreakMin, 1, 60, DEFAULT_FOCUS_CONFIG.longBreakMin),
        sessionsBeforeLongBreak: clampInt(
            src.sessionsBeforeLongBreak,
            1,
            12,
            DEFAULT_FOCUS_CONFIG.sessionsBeforeLongBreak
        ),
        autoStartBreaks: Boolean(src.autoStartBreaks),
        autoStartFocus: Boolean(src.autoStartFocus),
        defaultTag: normalizeTag(src.defaultTag, DEFAULT_FOCUS_CONFIG.defaultTag),
    };
}

/**
 * Reads all 7 timer configuration keys from a GSettings-like object and
 * returns a normalized timer configuration. Falls back cleanly to defaults
 * when settings are absent or individual keys are unavailable.
 *
 * @param {object|null|undefined} settings
 * @returns {object}
 */
export function readFocusTimerConfig(settings) {
    if (!settings)
        return {...DEFAULT_FOCUS_CONFIG};

    const schema = settings.settings_schema ?? null;
    const hasKey = key => !schema || typeof schema.has_key !== 'function' || schema.has_key(key);

    const readInt = (key, fallback) => {
        if (!hasKey(key) || typeof settings.get_int !== 'function')
            return fallback;
        try {
            return settings.get_int(key);
        } catch {
            return fallback;
        }
    };

    const readBool = (key, fallback) => {
        if (!hasKey(key) || typeof settings.get_boolean !== 'function')
            return fallback;
        try {
            return settings.get_boolean(key);
        } catch {
            return fallback;
        }
    };

    const readString = (key, fallback) => {
        if (!hasKey(key) || typeof settings.get_string !== 'function')
            return fallback;
        try {
            return settings.get_string(key);
        } catch {
            return fallback;
        }
    };

    return normalizeFocusConfig({
        focusDurationMin: readInt('focus-duration-min', DEFAULT_FOCUS_CONFIG.focusDurationMin),
        shortBreakMin: readInt('short-break-min', DEFAULT_FOCUS_CONFIG.shortBreakMin),
        longBreakMin: readInt('long-break-min', DEFAULT_FOCUS_CONFIG.longBreakMin),
        sessionsBeforeLongBreak: readInt(
            'sessions-before-long-break',
            DEFAULT_FOCUS_CONFIG.sessionsBeforeLongBreak
        ),
        autoStartBreaks: readBool('auto-start-breaks', DEFAULT_FOCUS_CONFIG.autoStartBreaks),
        autoStartFocus: readBool('auto-start-focus', DEFAULT_FOCUS_CONFIG.autoStartFocus),
        defaultTag: readString('default-tag', DEFAULT_FOCUS_CONFIG.defaultTag),
    });
}

/**
 * Returns the configured duration in seconds for a given phase.
 *
 * @param {string} phase
 * @param {object} [config]
 * @returns {number}
 */
export function getPhaseDurationSec(phase, config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    switch (phase) {
    case FOCUS_PHASES.SHORT_BREAK:
        return cfg.shortBreakMin * 60;
    case FOCUS_PHASES.LONG_BREAK:
        return cfg.longBreakMin * 60;
    case FOCUS_PHASES.FOCUS:
    default:
        return cfg.focusDurationMin * 60;
    }
}

/**
 * Returns a human-readable label for a phase, optionally localized via `t`.
 *
 * @param {string} phase
 * @param {((text: string) => string)|{t?: (text: string) => string}|null} [t=null]
 * @returns {string}
 */
export function getPhaseLabel(phase, t = null) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));
    switch (phase) {
    case FOCUS_PHASES.SHORT_BREAK:
        return translate('Short Break');
    case FOCUS_PHASES.LONG_BREAK:
        return translate('Long Break');
    case FOCUS_PHASES.FOCUS:
    default:
        return translate('Focus');
    }
}

/**
 * Returns true if the given string is a valid phase identifier.
 *
 * @param {string} phase
 * @returns {boolean}
 */
export function isValidPhase(phase) {
    return VALID_PHASES.has(phase);
}

/**
 * Formats seconds as `MM:SS` (clamped to >= 0).
 *
 * @param {number} seconds
 * @returns {string}
 */
export function formatTimeRemaining(seconds) {
    const safe = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Computes the next phase after `phase` given the updated completed session count.
 *
 * @param {string} phase
 * @param {number} completedSessions
 * @param {object} config
 * @returns {string}
 */
function resolveNextPhase(phase, completedSessions, config) {
    if (phase === FOCUS_PHASES.FOCUS) {
        if (completedSessions > 0 && completedSessions % config.sessionsBeforeLongBreak === 0)
            return FOCUS_PHASES.LONG_BREAK;
        return FOCUS_PHASES.SHORT_BREAK;
    }
    return FOCUS_PHASES.FOCUS;
}

/**
 * Computes how many focus sessions remain until the next long break.
 *
 * @param {number} completedSessions
 * @param {object} config
 * @returns {number}
 */
function computeSessionsUntilLongBreak(completedSessions, config) {
    const cycle = config.sessionsBeforeLongBreak;
    const remainder = completedSessions % cycle;
    return cycle - remainder;
}

/**
 * Creates a clean initial idle timer state.
 *
 * @param {object} [config]
 * @returns {object}
 */
export function createInitialTimerState(config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    const totalSec = getPhaseDurationSec(FOCUS_PHASES.FOCUS, cfg);
    return {
        status: FOCUS_STATUS.IDLE,
        phase: FOCUS_PHASES.FOCUS,
        remainingSec: totalSec,
        totalSec,
        completedSessions: 0,
        sessionsUntilLongBreak: cfg.sessionsBeforeLongBreak,
        tag: cfg.defaultTag,
        startedAtIso: null,
    };
}

/**
 * Starts or resumes the timer.
 *
 * @param {object} state
 * @param {object} [config]
 * @param {object} [options]
 * @param {string} [options.tag]
 * @param {string} [options.nowIso]
 * @returns {object}
 */
export function startTimerState(
    state,
    config = DEFAULT_FOCUS_CONFIG,
    {tag, nowIso = new Date().toISOString()} = {}
) {
    const cfg = normalizeFocusConfig(config);
    const current = state ?? createInitialTimerState(cfg);
    const phase = isValidPhase(current.phase) ? current.phase : FOCUS_PHASES.FOCUS;
    const nextTag = tag !== undefined && tag !== ''
        ? normalizeTag(tag, current.tag || cfg.defaultTag)
        : normalizeTag(current.tag, cfg.defaultTag);

    if (current.status === FOCUS_STATUS.RUNNING) {
        return {
            ...current,
            tag: nextTag,
        };
    }

    const totalSec = current.status === FOCUS_STATUS.PAUSED && current.totalSec > 0
        ? current.totalSec
        : getPhaseDurationSec(phase, cfg);
    const remainingSec = current.status === FOCUS_STATUS.PAUSED && current.remainingSec > 0
        ? Math.min(current.remainingSec, totalSec)
        : totalSec;
    const startedAtIso = current.status === FOCUS_STATUS.PAUSED && current.startedAtIso
        ? current.startedAtIso
        : nowIso;

    return {
        ...current,
        status: FOCUS_STATUS.RUNNING,
        phase,
        totalSec,
        remainingSec,
        tag: nextTag,
        startedAtIso,
        sessionsUntilLongBreak: computeSessionsUntilLongBreak(current.completedSessions || 0, cfg),
    };
}

/**
 * Pauses a running timer.
 *
 * @param {object} state
 * @returns {object}
 */
export function pauseTimerState(state) {
    if (!state || state.status !== FOCUS_STATUS.RUNNING)
        return state;

    return {
        ...state,
        status: FOCUS_STATUS.PAUSED,
    };
}

/**
 * Stops and resets the current phase back to idle.
 *
 * @param {object} state
 * @param {object} [config]
 * @returns {object}
 */
export function stopTimerState(state, config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    const phase = state && isValidPhase(state.phase) ? state.phase : FOCUS_PHASES.FOCUS;
    const totalSec = getPhaseDurationSec(phase, cfg);
    const completedSessions = Math.max(0, state?.completedSessions ?? 0);

    return {
        status: FOCUS_STATUS.IDLE,
        phase,
        remainingSec: totalSec,
        totalSec,
        completedSessions,
        sessionsUntilLongBreak: computeSessionsUntilLongBreak(completedSessions, cfg),
        tag: normalizeTag(state?.tag, cfg.defaultTag),
        startedAtIso: null,
    };
}

/**
 * Switches to a specific phase and resets remaining time to that phase's duration.
 *
 * @param {object} state
 * @param {string} phase
 * @param {object} [config]
 * @returns {object}
 */
export function setPhaseState(state, phase, config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    const nextPhase = isValidPhase(phase) ? phase : FOCUS_PHASES.FOCUS;
    const totalSec = getPhaseDurationSec(nextPhase, cfg);
    const completedSessions = Math.max(0, state?.completedSessions ?? 0);

    return {
        status: FOCUS_STATUS.IDLE,
        phase: nextPhase,
        remainingSec: totalSec,
        totalSec,
        completedSessions,
        sessionsUntilLongBreak: computeSessionsUntilLongBreak(completedSessions, cfg),
        tag: normalizeTag(state?.tag, cfg.defaultTag),
        startedAtIso: null,
    };
}

/**
 * Updates the active session tag.
 *
 * @param {object} state
 * @param {string} tag
 * @param {object} [config]
 * @returns {object}
 */
export function setTagState(state, tag, config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    const current = state ?? createInitialTimerState(cfg);
    return {
        ...current,
        tag: normalizeTag(tag, cfg.defaultTag),
    };
}

/**
 * Advances the timer by `elapsedSec` seconds when running.
 * When a phase finishes, transitions to the next phase, honors auto-start flags,
 * and emits a completed session record when a focus phase ends.
 *
 * @param {object} state
 * @param {number} elapsedSec
 * @param {object} [config]
 * @param {object} [options]
 * @param {string} [options.nowIso]
 * @returns {{state: object, completedSession: object|null, phaseFinished: boolean, finishedPhase: string|null, nextPhase: string|null}}
 */
export function advanceTimerState(
    state,
    elapsedSec,
    config = DEFAULT_FOCUS_CONFIG,
    {nowIso = new Date().toISOString()} = {}
) {
    const cfg = normalizeFocusConfig(config);
    if (!state || state.status !== FOCUS_STATUS.RUNNING) {
        return {
            state,
            completedSession: null,
            phaseFinished: false,
            finishedPhase: null,
            nextPhase: null,
        };
    }

    const delta = Number.isFinite(elapsedSec) && elapsedSec > 0 ? elapsedSec : 0;
    const nextRemaining = state.remainingSec - delta;

    if (nextRemaining > 0) {
        return {
            state: {
                ...state,
                remainingSec: nextRemaining,
            },
            completedSession: null,
            phaseFinished: false,
            finishedPhase: null,
            nextPhase: null,
        };
    }

    const finishedPhase = isValidPhase(state.phase) ? state.phase : FOCUS_PHASES.FOCUS;
    let completedSessions = Math.max(0, state.completedSessions ?? 0);
    let completedSession = null;

    if (finishedPhase === FOCUS_PHASES.FOCUS) {
        completedSessions += 1;
        const durationSec = Math.max(1, Math.round(state.totalSec || getPhaseDurationSec(finishedPhase, cfg)));
        const startedAt = typeof state.startedAtIso === 'string' && state.startedAtIso
            ? state.startedAtIso
            : new Date(Date.parse(nowIso) - durationSec * 1000).toISOString();
        completedSession = {
            id: `${Date.parse(nowIso) || Date.now()}-${completedSessions}`,
            startedAt,
            endedAt: nowIso,
            durationSec,
            phase: FOCUS_PHASES.FOCUS,
            tag: normalizeTag(state.tag, cfg.defaultTag),
            completed: true,
        };
    }

    const nextPhase = resolveNextPhase(finishedPhase, completedSessions, cfg);
    const nextTotalSec = getPhaseDurationSec(nextPhase, cfg);
    const shouldAutoStart = finishedPhase === FOCUS_PHASES.FOCUS
        ? cfg.autoStartBreaks
        : cfg.autoStartFocus;

    return {
        state: {
            status: shouldAutoStart ? FOCUS_STATUS.RUNNING : FOCUS_STATUS.IDLE,
            phase: nextPhase,
            remainingSec: nextTotalSec,
            totalSec: nextTotalSec,
            completedSessions,
            sessionsUntilLongBreak: computeSessionsUntilLongBreak(completedSessions, cfg),
            tag: normalizeTag(state.tag, cfg.defaultTag),
            startedAtIso: shouldAutoStart ? nowIso : null,
        },
        completedSession,
        phaseFinished: true,
        finishedPhase,
        nextPhase,
    };
}

/**
 * Skips the current phase without logging a completed focus session.
 * When skipping from an active (`running` or `paused`) state, transitions to
 * `running` if the relevant auto-start preference is enabled, or `paused`
 * otherwise so desktop capsules stay visible. Skipping from `idle` stays `idle`.
 *
 * @param {object} state
 * @param {object} [config]
 * @param {object} [options]
 * @param {string} [options.nowIso]
 * @returns {{state: object}}
 */
export function skipPhaseState(
    state,
    config = DEFAULT_FOCUS_CONFIG,
    {nowIso = new Date().toISOString()} = {}
) {
    const cfg = normalizeFocusConfig(config);
    const current = state ?? createInitialTimerState(cfg);
    const currentPhase = isValidPhase(current.phase) ? current.phase : FOCUS_PHASES.FOCUS;
    const completedSessions = Math.max(0, current.completedSessions ?? 0);
    const nextPhase = currentPhase === FOCUS_PHASES.FOCUS
        ? ((completedSessions + 1) % cfg.sessionsBeforeLongBreak === 0
            ? FOCUS_PHASES.LONG_BREAK
            : FOCUS_PHASES.SHORT_BREAK)
        : FOCUS_PHASES.FOCUS;
    const totalSec = getPhaseDurationSec(nextPhase, cfg);
    const isActive = current.status === FOCUS_STATUS.RUNNING || current.status === FOCUS_STATUS.PAUSED;
    const shouldAutoStart = currentPhase === FOCUS_PHASES.FOCUS
        ? cfg.autoStartBreaks
        : cfg.autoStartFocus;
    const nextStatus = isActive
        ? (shouldAutoStart ? FOCUS_STATUS.RUNNING : FOCUS_STATUS.PAUSED)
        : FOCUS_STATUS.IDLE;

    return {
        state: {
            status: nextStatus,
            phase: nextPhase,
            remainingSec: totalSec,
            totalSec,
            completedSessions,
            sessionsUntilLongBreak: computeSessionsUntilLongBreak(completedSessions, cfg),
            tag: normalizeTag(current.tag, cfg.defaultTag),
            startedAtIso: nextStatus === FOCUS_STATUS.RUNNING ? nowIso : null,
        },
    };
}

/**
 * Extends an active (running or paused) timer session by `deltaSeconds`
 * clamped to `[MIN_EXTEND_SEC, MAX_EXTEND_SEC]` and capped at `MAX_REMAINING_SEC`.
 * Returns `state` unchanged when idle or invalid without mutating input state.
 *
 * @param {object} state
 * @param {number} [deltaSeconds=DEFAULT_EXTEND_SEC]
 * @param {number} [nowMs=Date.now()]
 * @returns {object}
 */
export function extendTimerState(state, deltaSeconds = DEFAULT_EXTEND_SEC, nowMs = Date.now()) {
    if (
        !state ||
        (state.status !== FOCUS_STATUS.RUNNING && state.status !== FOCUS_STATUS.PAUSED)
    ) {
        return state;
    }

    const clampedDelta = clampInt(
        deltaSeconds,
        MIN_EXTEND_SEC,
        MAX_EXTEND_SEC,
        DEFAULT_EXTEND_SEC
    );
    const currentRemaining = Number.isFinite(state.remainingSec) && state.remainingSec > 0
        ? state.remainingSec
        : 0;
    const nextRemaining = Math.min(MAX_REMAINING_SEC, currentRemaining + clampedDelta);
    const appliedDelta = Math.max(0, nextRemaining - currentRemaining);

    const baseTotal = Number.isFinite(state.totalSec) && state.totalSec > 0
        ? state.totalSec
        : (Number.isFinite(state.durationSec) && state.durationSec > 0
            ? state.durationSec
            : currentRemaining);
    const nextTotalSec = Math.max(nextRemaining, baseTotal + appliedDelta);
    const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const endAtMs = state.status === FOCUS_STATUS.RUNNING
        ? Math.round(safeNowMs + nextRemaining * 1000)
        : null;

    return {
        ...state,
        remainingSec: nextRemaining,
        totalSec: nextTotalSec,
        durationSec: nextTotalSec,
        endAtMs,
    };
}

/**
 * Re-applies updated durations to an idle timer without interrupting an active run.
 *
 * @param {object} state
 * @param {object} config
 * @returns {object}
 */
export function applyConfigToTimerState(state, config = DEFAULT_FOCUS_CONFIG) {
    const cfg = normalizeFocusConfig(config);
    const current = state ?? createInitialTimerState(cfg);
    const completedSessions = Math.max(0, current.completedSessions ?? 0);
    const sessionsUntilLongBreak = computeSessionsUntilLongBreak(completedSessions, cfg);

    if (current.status === FOCUS_STATUS.IDLE) {
        const totalSec = getPhaseDurationSec(current.phase, cfg);
        return {
            ...current,
            totalSec,
            remainingSec: totalSec,
            sessionsUntilLongBreak,
        };
    }

    return {
        ...current,
        sessionsUntilLongBreak,
    };
}
