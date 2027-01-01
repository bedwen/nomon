/**
 * tests/harness.js
 *
 * Lightweight, zero-dependency GJS (ESM) unit test harness and assertion library.
 */

import GLib from 'gi://GLib';

export const DEFAULT_TEST_TIMEOUT_MS = 15000;

const suites = [];
let currentSuite = null;

/**
 * Parses and validates a per-test timeout duration in milliseconds.
 * Falls back to DEFAULT_TEST_TIMEOUT_MS for missing, non-numeric, or non-positive values.
 */
export function getTestTimeoutMs(rawValue = GLib.getenv('NOMON_TEST_TIMEOUT_MS')) {
    if (typeof rawValue !== 'string')
        return DEFAULT_TEST_TIMEOUT_MS;
    const trimmed = rawValue.trim();
    if (!/^[0-9]+$/.test(trimmed))
        return DEFAULT_TEST_TIMEOUT_MS;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0)
        return DEFAULT_TEST_TIMEOUT_MS;
    return parsed;
}

/**
 * Runs a synchronous or asynchronous test function with a GLib timeout guard.
 */
export async function runWithTimeout(fn, timeoutMs = getTestTimeoutMs(), label = 'test') {
    const effectiveMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : DEFAULT_TEST_TIMEOUT_MS;
    let timerId = 0;
    let taskPromise;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, effectiveMs, () => {
                timerId = 0;
                reject(new Error(`Test timed out after ${effectiveMs}ms: ${label}`));
                return GLib.SOURCE_REMOVE;
            });
        });
        taskPromise = Promise.resolve().then(() => fn());
        // Suppress unhandled rejection warnings if the task rejects after timing out
        taskPromise.catch(() => {});
        return await Promise.race([taskPromise, timeoutPromise]);
    } finally {
        if (timerId !== 0) {
            GLib.Source.remove(timerId);
            timerId = 0;
        }
    }
}

/**
 * Registers a named test suite.
 */
export function describe(name, fn) {
    const suite = {name, tests: []};
    suites.push(suite);
    const previous = currentSuite;
    currentSuite = suite;
    try {
        fn();
    } finally {
        currentSuite = previous;
    }
}

/**
 * Registers a synchronous or asynchronous test case inside the current suite.
 */
export function test(name, fn) {
    if (!currentSuite)
        throw new Error(`test("${name}") must be called inside describe()`);
    currentSuite.tests.push({name, fn});
}

/**
 * Delays execution asynchronously using GLib.timeout_add.
 */
export function sleep(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

/**
 * Asserts that a condition is truthy.
 */
export function assert(condition, message = 'Assertion failed') {
    if (!condition)
        throw new Error(message);
}

/**
 * Asserts strict equality (Object.is semantics for NaN, === otherwise).
 */
export function assertEqual(actual, expected, message = null) {
    if (!Object.is(actual, expected)) {
        const detail = `Expected ${formatValue(expected)}, got ${formatValue(actual)}`;
        throw new Error(message ? `${message}: ${detail}` : detail);
    }
}

/**
 * Asserts deep structural equality for primitives, arrays, and plain objects.
 */
export function assertDeepEqual(actual, expected, message = null) {
    if (!deepEqual(actual, expected)) {
        const detail = `Expected ${formatValue(expected)}, got ${formatValue(actual)}`;
        throw new Error(message ? `${message}: ${detail}` : detail);
    }
}

/**
 * Asserts that a synchronous function throws an error.
 */
export function assertThrows(fn, expectedPattern = null, message = null) {
    let threw = false;
    let caught = null;
    try {
        fn();
    } catch (err) {
        threw = true;
        caught = err;
    }

    if (!threw)
        throw new Error(message ?? 'Expected function to throw an error');

    if (expectedPattern)
        matchErrorPattern(caught, expectedPattern, message);

    return caught;
}

/**
 * Asserts that a promise or async function rejects with an error.
 */
export async function assertRejects(promiseOrFn, expectedPattern = null, message = null) {
    let rejected = false;
    let caught = null;
    try {
        const promise = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
        await promise;
    } catch (err) {
        rejected = true;
        caught = err;
    }

    if (!rejected)
        throw new Error(message ?? 'Expected promise to reject');

    if (expectedPattern)
        matchErrorPattern(caught, expectedPattern, message);

    return caught;
}

function matchErrorPattern(err, expectedPattern, message) {
    const text = err instanceof Error ? err.message : String(err);
    const matches = expectedPattern instanceof RegExp
        ? expectedPattern.test(text)
        : text.includes(String(expectedPattern));

    if (!matches) {
        const detail = `Error "${text}" did not match ${formatValue(expectedPattern)}`;
        throw new Error(message ? `${message}: ${detail}` : detail);
    }
}

function deepEqual(a, b) {
    if (Object.is(a, b))
        return true;

    if (typeof a !== typeof b || a === null || b === null)
        return false;

    if (a instanceof Date || b instanceof Date) {
        if (!(a instanceof Date) || !(b instanceof Date))
            return false;
        return Object.is(a.getTime(), b.getTime());
    }

    if (a instanceof RegExp || b instanceof RegExp) {
        if (!(a instanceof RegExp) || !(b instanceof RegExp))
            return false;
        return a.source === b.source && a.flags === b.flags;
    }

    if (a instanceof Error || b instanceof Error) {
        if (!(a instanceof Error) || !(b instanceof Error))
            return false;
        return a.name === b.name && a.message === b.message;
    }

    if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
        if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor)
            return false;
        if (a instanceof DataView) {
            if (a.byteLength !== b.byteLength)
                return false;
            for (let i = 0; i < a.byteLength; i++) {
                if (a.getUint8(i) !== b.getUint8(i))
                    return false;
            }
            return true;
        }
        if (a.length !== b.length)
            return false;
        for (let i = 0; i < a.length; i++) {
            if (!Object.is(a[i], b[i]))
                return false;
        }
        return true;
    }

    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
            return false;
        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i]))
                return false;
        }
        return true;
    }

    if (a instanceof Set || b instanceof Set) {
        if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size)
            return false;
        const unmatched = Array.from(b);
        for (const valA of a) {
            const idx = unmatched.findIndex(valB => deepEqual(valA, valB));
            if (idx === -1)
                return false;
            unmatched.splice(idx, 1);
        }
        return true;
    }

    if (a instanceof Map || b instanceof Map) {
        if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size)
            return false;
        const unmatched = Array.from(b.entries());
        for (const [keyA, valA] of a.entries()) {
            const idx = unmatched.findIndex(([keyB, valB]) =>
                deepEqual(keyA, keyB) && deepEqual(valA, valB)
            );
            if (idx === -1)
                return false;
            unmatched.splice(idx, 1);
        }
        return true;
    }

    if (typeof a === 'object') {
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length)
            return false;
        for (const key of keysA) {
            if (!Object.prototype.hasOwnProperty.call(b, key))
                return false;
            if (!deepEqual(a[key], b[key]))
                return false;
        }
        return true;
    }

    return false;
}

function formatValue(value) {
    if (typeof value === 'string')
        return JSON.stringify(value);
    if (value instanceof Date)
        return Number.isNaN(value.getTime()) ? 'Date(Invalid)' : `Date(${value.toISOString()})`;
    if (value instanceof RegExp)
        return value.toString();
    if (value instanceof Error)
        return `${value.name}(${JSON.stringify(value.message)})`;
    if (ArrayBuffer.isView(value)) {
        if (value instanceof DataView) {
            const bytes = [];
            for (let i = 0; i < value.byteLength; i++)
                bytes.push(value.getUint8(i));
            return `DataView([${bytes.join(', ')}])`;
        }
        return `${value.constructor.name}([${Array.from(value).join(', ')}])`;
    }
    if (value instanceof Set)
        return `Set(${formatValue(Array.from(value))})`;
    if (value instanceof Map)
        return `Map(${formatValue(Array.from(value.entries()))})`;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/**
 * Executes all registered test suites sequentially and reports results.
 */
export async function runSuites() {
    let passed = 0;
    let failed = 0;
    const failures = [];
    const testTimeoutMs = getTestTimeoutMs();

    for (const suite of suites) {
        print(`\n[${suite.name}]`);
        for (const tc of suite.tests) {
            try {
                await runWithTimeout(tc.fn, testTimeoutMs, `${suite.name} > ${tc.name}`);
                passed++;
                print(`  PASS  ${tc.name}`);
            } catch (err) {
                failed++;
                failures.push({suite: suite.name, test: tc.name, err});
                print(`  FAIL  ${tc.name}`);
                print(`        ${err?.message ?? err}`);
                if (err?.stack) {
                    const firstLines = err.stack.trim().split('\n').slice(0, 4);
                    for (const line of firstLines)
                        print(`        ${line}`);
                }
            }
        }
    }

    const total = passed + failed;
    print(`\n==> Results: ${passed}/${total} passed, ${failed} failed.`);
    return {passed, failed, total, failures};
}
