/**
 * tests/lifecycle.test.js
 *
 * Unit tests for shared/lifecycle.js (ResourceTracker).
 */

import Gio from 'gi://Gio';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    sleep,
    test,
} from './harness.js';
import {ResourceTracker, isObjectDisposed} from '../shared/lifecycle.js';

/**
 * Minimal GObject-like signal emitter mock for deterministic unit testing.
 */
class MockSignalEmitter {
    constructor() {
        this._nextId = 1;
        this._handlers = new Map();
        this.disconnectCalls = [];
    }

    connect(signal, callback) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this.disconnectCalls.push(id);
        if (!this._handlers.has(id))
            throw new Error(`Unknown signal handler id: ${id}`);
        this._handlers.delete(id);
    }

    emit(signal, ...args) {
        for (const {signal: s, callback} of Array.from(this._handlers.values())) {
            if (s === signal)
                callback(this, ...args);
        }
    }

    get activeHandlerCount() {
        return this._handlers.size;
    }
}

describe('shared/lifecycle.js - ResourceTracker', () => {
    test('connect() registers signal and dispose() disconnects it', () => {
        const tracker = new ResourceTracker();
        const emitter = new MockSignalEmitter();
        const received = [];

        const id = tracker.connect(emitter, 'notify', (_obj, val) => received.push(val));
        assert(id > 0, 'connect() should return a positive signal id');
        assertEqual(emitter.activeHandlerCount, 1);

        emitter.emit('notify', 'first');
        assertDeepEqual(received, ['first']);

        tracker.dispose();
        assertEqual(tracker.disposed, true);
        assertEqual(emitter.activeHandlerCount, 0);

        emitter.emit('notify', 'second');
        assertDeepEqual(received, ['first']);
    });

    test('connect() returns 0 for null object or already-disposed tracker', () => {
        const tracker = new ResourceTracker();
        const emitter = new MockSignalEmitter();

        assertEqual(tracker.connect(null, 'changed', () => {}), 0);

        tracker.dispose();
        assertEqual(tracker.connect(emitter, 'changed', () => {}), 0);
        assertEqual(emitter.activeHandlerCount, 0);
    });

    test('disconnect() untracks and disconnects a single signal without affecting others', () => {
        const tracker = new ResourceTracker();
        const emitter = new MockSignalEmitter();
        const events = [];

        const idA = tracker.connect(emitter, 'ping', () => events.push('A'));
        const idB = tracker.connect(emitter, 'ping', () => events.push('B'));
        assertEqual(emitter.activeHandlerCount, 2);

        const removed = tracker.disconnect(emitter, idA);
        assertEqual(removed, true);
        assertEqual(emitter.activeHandlerCount, 1);

        // Disconnecting the same signal again is a safe no-op
        assertEqual(tracker.disconnect(emitter, idA), false);
        assertEqual(tracker.disconnect(null, idB), false);
        assertEqual(tracker.disconnect(emitter, 0), false);

        emitter.emit('ping');
        assertDeepEqual(events, ['B']);

        // dispose() should only disconnect idB (not double-disconnect idA)
        tracker.dispose();
        assertEqual(emitter.activeHandlerCount, 0);
        assertDeepEqual(emitter.disconnectCalls, [idA, idB]);
    });

    test('timeout() fires once when returning false and repeats when returning true', async () => {
        const tracker = new ResourceTracker();
        let onceCount = 0;
        let repeatCount = 0;

        tracker.timeout(10, () => {
            onceCount++;
            return false;
        });

        tracker.timeout(10, () => {
            repeatCount++;
            return repeatCount < 2;
        });

        await sleep(60);
        assertEqual(onceCount, 1);
        assertEqual(repeatCount, 2);
        assertEqual(tracker._sources.size, 0);

        tracker.dispose();
    });

    test('removeSource() cancels a pending timeout before it fires', async () => {
        const tracker = new ResourceTracker();
        let fired = false;

        const id = tracker.timeout(25, () => {
            fired = true;
            return false;
        });

        assertEqual(tracker.removeSource(id), true);
        assertEqual(tracker.removeSource(id), false);

        await sleep(50);
        assertEqual(fired, false);

        tracker.dispose();
    });

    test('timeoutSeconds() fires once/repeats, tracks sources, and works on child scopes', async () => {
        const parent = new ResourceTracker();
        const child = parent.createScope();
        let onceCount = 0;
        let repeatCount = 0;
        let cancelledFired = false;
        let childDisposedFired = false;

        let resolveDone;
        const donePromise = new Promise(resolve => {
            resolveDone = resolve;
        });

        const onceId = parent.timeoutSeconds(0, () => {
            onceCount++;
            if (onceCount >= 1 && repeatCount >= 2)
                resolveDone();
            return false;
        });
        assert(onceId > 0, 'timeoutSeconds() should return a positive source id');

        const repeatId = parent.timeoutSeconds(0, () => {
            repeatCount++;
            const keep = repeatCount < 2;
            if (!keep && onceCount >= 1)
                resolveDone();
            return keep;
        });
        assert(repeatId > 0, 'repeating timeoutSeconds() should return a positive source id');

        const removableId = parent.timeoutSeconds(10, () => {
            cancelledFired = true;
            return false;
        });
        assert(removableId > 0, 'removable timeoutSeconds() should return a positive source id');
        assertEqual(parent.removeSource(removableId), true);
        assertEqual(parent.removeSource(removableId), false);

        const childId = child.timeoutSeconds(10, () => {
            childDisposedFired = true;
            return false;
        });
        assert(childId > 0, 'child scope timeoutSeconds() should return a positive source id');
        assertEqual(child._sources.has(childId), true);

        child.dispose();
        assertEqual(child._sources.size, 0);
        assertEqual(child.timeoutSeconds(1, () => false), 0);

        await Promise.race([
            donePromise,
            sleep(2500),
        ]);
        // Allow one extra tick to verify onceId does not repeat and sources are untracked
        await sleep(20);
        assertEqual(onceCount, 1);
        assertEqual(repeatCount, 2);
        assertEqual(cancelledFired, false);
        assertEqual(childDisposedFired, false);
        assertEqual(parent._sources.size, 0);

        parent.dispose();
        assertEqual(parent.timeoutSeconds(1, () => false), 0);
    });

    test('idle() executes callback and cleans up automatically', async () => {
        const tracker = new ResourceTracker();
        let ran = false;

        const id = tracker.idle(() => {
            ran = true;
            return false;
        });
        assert(id > 0, 'idle() should return a positive source id');

        await sleep(20);
        assertEqual(ran, true);
        assertEqual(tracker._sources.size, 0);

        tracker.dispose();
    });

    test('dispose() cancels pending timers and cancellables', async () => {
        const tracker = new ResourceTracker();
        let timerFired = false;

        tracker.timeout(25, () => {
            timerFired = true;
            return false;
        });
        const cancellable = tracker.createCancellable();
        assertEqual(cancellable.is_cancelled(), false);

        tracker.dispose();
        assertEqual(cancellable.is_cancelled(), true);

        // Creating a cancellable after dispose returns an already-cancelled one
        const lateCancellable = tracker.createCancellable();
        assertEqual(lateCancellable.is_cancelled(), true);

        await sleep(50);
        assertEqual(timerFired, false);
    });

    test('createCancellable() automatically untracks cancelled cancellables and prunes disposed ones', async () => {
        const tracker = new ResourceTracker();

        for (let i = 0; i < 25; i++) {
            const c = tracker.createCancellable();
            assertEqual(tracker._cancellables.size, 1);
            c.cancel();
            assertEqual(tracker._cancellables.size, 0, 'Cancelled cancellable should be removed immediately');
            assertEqual(tracker._cancellableHandlers.size, 0, 'Cancelled cancellable handler should be cleared');
        }

        // Flush deferred idle disconnects
        await sleep(30);

        // Disposed cancellables are pruned cleanly without criticals
        const disposedCancellable = tracker.createCancellable();
        assertEqual(tracker._cancellables.size, 1);
        disposedCancellable.run_dispose();

        const liveCancellable = tracker.createCancellable();
        assertEqual(tracker._cancellables.size, 1, 'Disposed cancellable should be pruned on next createCancellable()');
        assertEqual(tracker._cancellables.has(liveCancellable), true);

        tracker.dispose();
        assertEqual(liveCancellable.is_cancelled(), true);
        assertEqual(tracker._cancellables.size, 0);
        assertEqual(tracker._cancellableHandlers.size, 0);
    });

    test('releaseCancellable() untracks a completed cancellable without cancelling it', () => {
        const tracker = new ResourceTracker();
        const completed = tracker.createCancellable();
        const active = tracker.createCancellable();
        assertEqual(tracker._cancellables.size, 2);

        assertEqual(tracker.releaseCancellable(completed), true);
        assertEqual(tracker.releaseCancellable(completed), false);
        assertEqual(tracker.releaseCancellable(null), false);
        assertEqual(completed.is_cancelled(), false, 'releaseCancellable() must not cancel a completed cancellable');
        assertEqual(tracker._cancellables.size, 1);
        assertEqual(tracker._cancellableHandlers.size, 1);

        tracker.dispose();
        assertEqual(completed.is_cancelled(), false, 'Released cancellable must remain uncancelled after tracker.dispose()');
        assertEqual(active.is_cancelled(), true, 'Active cancellable must be cancelled on tracker.dispose()');
    });

    test('addCleanup() runs in reverse order and runs immediately if already disposed', () => {
        const tracker = new ResourceTracker();
        const order = [];

        tracker.addCleanup(() => order.push('first'));
        tracker.addCleanup(() => order.push('second'));
        tracker.addCleanup(() => order.push('third'));

        tracker.dispose();
        assertDeepEqual(order, ['third', 'second', 'first']);

        tracker.addCleanup(() => order.push('late'));
        assertDeepEqual(order, ['third', 'second', 'first', 'late']);
    });

    test('dispose() is idempotent', () => {
        const tracker = new ResourceTracker();
        const emitter = new MockSignalEmitter();
        let cleanupCalls = 0;

        tracker.connect(emitter, 'tick', () => {});
        tracker.addCleanup(() => {
            cleanupCalls++;
        });

        tracker.dispose();
        tracker.dispose();
        tracker.dispose();

        assertEqual(cleanupCalls, 1);
        assertEqual(emitter.disconnectCalls.length, 1);
    });

    test('debounce() coalesces rapid calls and cancels on dispose()', async () => {
        const tracker = new ResourceTracker();
        const calls = [];
        const debounced = tracker.debounce(20, value => calls.push(value));

        debounced('a');
        debounced('b');
        debounced('c');

        await sleep(45);
        assertDeepEqual(calls, ['c']);

        debounced('cancelled');
        tracker.dispose();
        await sleep(40);
        assertDeepEqual(calls, ['c']);
    });

    test('throttle() invokes leading and trailing calls and cancels pending on dispose()', async () => {
        const tracker = new ResourceTracker();
        const calls = [];
        const throttled = tracker.throttle(30, value => calls.push(value));

        throttled(1);
        throttled(2);
        throttled(3);
        assertDeepEqual(calls, [1]);

        await sleep(50);
        assertDeepEqual(calls, [1, 3]);

        // Wait for the throttle window after the trailing call to elapse
        await sleep(40);
        throttled(4);
        throttled(5);
        tracker.dispose();
        await sleep(50);
        assertDeepEqual(calls, [1, 3, 4]);
    });

    test('createScope() isolates child resources and detaches child on child.dispose()', async () => {
        const parent = new ResourceTracker();
        const child = parent.createScope();
        const emitter = new MockSignalEmitter();
        const events = [];

        parent.connect(emitter, 'event', () => events.push('parent'));
        child.connect(emitter, 'event', () => events.push('child'));

        const parentCancellable = parent.createCancellable();
        const childCancellable = child.createCancellable();

        let childTimerFired = false;
        child.timeout(25, () => {
            childTimerFired = true;
            return false;
        });

        assertEqual(parent._children.size, 1);
        assertEqual(child.disposed, false);

        child.dispose();
        assertEqual(child.disposed, true);
        assertEqual(parent.disposed, false);
        assertEqual(parent._children.size, 0);
        assertEqual(childCancellable.is_cancelled(), true);
        assertEqual(parentCancellable.is_cancelled(), false);

        emitter.emit('event');
        assertDeepEqual(events, ['parent']);

        await sleep(45);
        assertEqual(childTimerFired, false);

        // Child dispose() is idempotent
        child.dispose();

        parent.dispose();
        assertEqual(parentCancellable.is_cancelled(), true);
        assertEqual(emitter.activeHandlerCount, 0);
    });

    test('disposing parent cascades to all active child and grandchild scopes', () => {
        const root = new ResourceTracker();
        const childA = root.createScope();
        const childB = root.createScope();
        const grandChild = childA.createScope();

        const order = [];
        root.addCleanup(() => order.push('root'));
        childA.addCleanup(() => order.push('childA'));
        childB.addCleanup(() => order.push('childB'));
        grandChild.addCleanup(() => order.push('grandChild'));

        const gcCancellable = grandChild.createCancellable();

        root.dispose();

        assertEqual(root.disposed, true);
        assertEqual(childA.disposed, true);
        assertEqual(childB.disposed, true);
        assertEqual(grandChild.disposed, true);
        assertEqual(gcCancellable.is_cancelled(), true);
        assertEqual(root._children.size, 0);
        assertEqual(childA._children.size, 0);
        assertDeepEqual(order, ['childB', 'grandChild', 'childA', 'root']);
    });

    test('createScope() on an already-disposed parent returns an already-disposed scope', () => {
        const parent = new ResourceTracker();
        parent.dispose();

        const child = parent.createScope();
        assertEqual(child.disposed, true);
        assertEqual(parent._children.size, 0);

        const emitter = new MockSignalEmitter();
        assertEqual(child.connect(emitter, 'ping', () => {}), 0);
        assertEqual(child.createCancellable().is_cancelled(), true);
    });

    test('isObjectDisposed() detects null, disposed GObjects, and mock finalized objects without criticals', () => {
        assertEqual(isObjectDisposed(null), true);
        assertEqual(isObjectDisposed(undefined), true);
        assertEqual(isObjectDisposed({}), false);
        assertEqual(isObjectDisposed({is_finalized: () => false}), false);
        assertEqual(isObjectDisposed({is_finalized: () => true}), true);

        const action = new Gio.SimpleAction({name: 'nomon-lifecycle-test'});
        assertEqual(isObjectDisposed(action), false);
        action.run_dispose();
        assertEqual(isObjectDisposed(action), true);
    });

    test('connect(), disconnect(), and dispose() handle disposed GObjects and already-removed handlers cleanly', () => {
        const tracker = new ResourceTracker();
        const action = new Gio.SimpleAction({name: 'nomon-signal-test'});
        let fired = 0;

        const idA = tracker.connect(action, 'activate', () => {
            fired++;
        });
        const idB = tracker.connect(action, 'activate', () => {
            fired++;
        });
        assert(idA > 0 && idB > 0, 'connect() should register signals on live GObject');

        // Manually disconnect idA first; tracker.disconnect() must skip without GLib-GObject-CRITICAL
        action.disconnect(idA);
        assertEqual(tracker.disconnect(action, idA), true);

        // Dispose the GObject from C side before tracker.dispose()
        action.run_dispose();
        assertEqual(isObjectDisposed(action), true);

        // Connecting to an already-disposed GObject returns 0
        assertEqual(tracker.connect(action, 'activate', () => {}), 0);

        // Disposing tracker with a remaining tracked signal on a disposed GObject must not throw or emit criticals
        tracker.dispose();
        assertEqual(tracker.disposed, true);
        assertEqual(fired, 0);
    });

    test('timeout(), timeoutSeconds(), and idle() untrack source IDs even when callbacks throw', async () => {
        const tracker = new ResourceTracker();

        let resolveSeconds;
        const secondsDone = new Promise(resolve => {
            resolveSeconds = resolve;
        });

        tracker.timeout(5, () => {
            throw new Error('intentional timeout failure');
        });
        tracker.idle(() => {
            throw new Error('intentional idle failure');
        });
        tracker.timeoutSeconds(0, () => {
            resolveSeconds();
            throw new Error('intentional timeoutSeconds failure');
        });

        await Promise.race([secondsDone, sleep(1500)]);
        await sleep(30);

        assertEqual(tracker._sources.size, 0, 'Throwing timer/idle callbacks must remove tracked source IDs');
        tracker.dispose();
    });

    test('throttle() never invokes callback after dispose() even on leading call', async () => {
        const tracker = new ResourceTracker();
        const calls = [];
        const throttled = tracker.throttle(50, value => calls.push(value));

        tracker.dispose();
        throttled('after-dispose-leading');
        await sleep(70);
        assertDeepEqual(calls, []);
    });

    test('harness assertDeepEqual properly compares Set and Map values', () => {
        assertDeepEqual(new Set([1, 2, 3]), new Set([3, 2, 1]));
        assertDeepEqual(new Set([{a: 1}, {b: 2}]), new Set([{b: 2}, {a: 1}]));
        assertDeepEqual(new Map([['a', 1], ['b', [2, 3]]]), new Map([['b', [2, 3]], ['a', 1]]));

        assertThrows(() => assertDeepEqual(new Set([1]), new Set([2])));
        assertThrows(() => assertDeepEqual(new Set([1, 2]), new Set([1])));
        assertThrows(() => assertDeepEqual(new Map([['a', 1]]), new Map([['a', 2]])));
        assertThrows(() => assertDeepEqual(new Map([['a', 1]]), new Map([['b', 1]])));
        assertThrows(() => assertDeepEqual(new Set([1]), new Map([['a', 1]])));
        assertThrows(() => assertDeepEqual(new Set(), {}));
        assertThrows(() => assertDeepEqual(new Map(), {}));
    });
});
