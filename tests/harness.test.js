/**
 * tests/harness.test.js
 *
 * Unit tests for per-test GLib timeout handling and NOMON_TEST_TIMEOUT_MS
 * validation in tests/harness.js.
 */

import {
    DEFAULT_TEST_TIMEOUT_MS,
    assert,
    assertEqual,
    assertRejects,
    describe,
    getTestTimeoutMs,
    runWithTimeout,
    sleep,
    test,
} from './harness.js';

describe('Test Harness Per-Test GLib Timeouts', () => {
    test('runWithTimeout resolves fast synchronous and asynchronous tests', async () => {
        const syncResult = await runWithTimeout(() => 42, 500, 'fast-sync');
        assertEqual(syncResult, 42);

        const asyncResult = await runWithTimeout(async () => {
            await sleep(10);
            return 'done';
        }, 500, 'fast-async');
        assertEqual(asyncResult, 'done');
    });

    test('runWithTimeout rejects hanging promises with test name and duration', async () => {
        const err = await assertRejects(
            () => runWithTimeout(() => new Promise(() => {}), 40, 'hanging-promise-case'),
            /timed out after 40ms: hanging-promise-case/
        );
        assert(err instanceof Error, 'Expected timeout rejection to be an Error instance');
    });

    test('runWithTimeout suppresses unhandled rejections from late-failing tasks', async () => {
        let triggerLateReject = null;
        const latePromise = new Promise((_, reject) => {
            triggerLateReject = reject;
        });

        await assertRejects(
            () => runWithTimeout(() => latePromise, 30, 'late-reject-case'),
            /timed out after 30ms: late-reject-case/
        );

        // Reject after timeout has already won; should not produce an unhandled rejection
        triggerLateReject(new Error('late failure after timeout'));
        await sleep(20);
    });

    test('getTestTimeoutMs parses valid positive integers and falls back to DEFAULT_TEST_TIMEOUT_MS on invalid input', () => {
        assertEqual(DEFAULT_TEST_TIMEOUT_MS, 15000);
        assertEqual(getTestTimeoutMs('5000'), 5000);
        assertEqual(getTestTimeoutMs('  250  '), 250);

        const invalidValues = [null, undefined, '', '   ', '0', '-1', '-500', 'abc', '12.5', '100ms', 'NaN', 'Infinity'];
        for (const raw of invalidValues) {
            assertEqual(
                getTestTimeoutMs(raw),
                DEFAULT_TEST_TIMEOUT_MS,
                `Expected invalid NOMON_TEST_TIMEOUT_MS (${String(raw)}) to fall back to ${DEFAULT_TEST_TIMEOUT_MS}`
            );
        }
    });

    test('runWithTimeout propagates synchronous throws and cleans up its GLib timeout source', async () => {
        await assertRejects(
            () => runWithTimeout(() => {
                throw new Error('sync boom');
            }, 40, 'sync-throw-case'),
            /sync boom/
        );

        // Wait past the configured timeout to confirm the cleaned-up timer does not fire
        await sleep(70);
    });
});
