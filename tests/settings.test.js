/**
 * tests/settings.test.js
 *
 * Unit tests for shared/settings.js using minimal GSettings mocks.
 */

import {
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {watchSetting, watchSettings} from '../shared/settings.js';

/**
 * Minimal GSettings mock implementing connect, disconnect, and get_value().deepUnpack().
 */
class MockSettings {
    constructor(initialValues = {}) {
        this._values = new Map(Object.entries(initialValues));
        this._nextId = 1;
        this._handlers = new Map();
    }

    connect(signal, callback) {
        const id = this._nextId++;
        this._handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        this._handlers.delete(id);
    }

    get_value(key) {
        const value = this._values.get(key);
        return {
            deepUnpack: () => value,
        };
    }

    setValue(key, value) {
        this._values.set(key, value);
        const targetSignal = `changed::${key}`;
        for (const {signal, callback} of Array.from(this._handlers.values())) {
            if (signal === targetSignal)
                callback(this, key);
        }
    }

    get activeHandlerCount() {
        return this._handlers.size;
    }
}

describe('shared/settings.js - GSettings Watchers', () => {
    test('watchSetting() observes key changes and unpacks values without immediate call by default', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({'refresh-rate': 60});
        const observed = [];

        watchSetting(tracker, settings, 'refresh-rate', value => observed.push(value));
        assertDeepEqual(observed, []);
        assertEqual(settings.activeHandlerCount, 1);

        settings.setValue('refresh-rate', 120);
        settings.setValue('refresh-rate', 144);
        assertDeepEqual(observed, [120, 144]);

        tracker.dispose();
        assertEqual(settings.activeHandlerCount, 0);

        settings.setValue('refresh-rate', 30);
        assertDeepEqual(observed, [120, 144]);
    });

    test('watchSetting() invokes callback immediately when immediate is true', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({
            'enabled-modules': ['clock', 'media'],
        });
        const observed = [];

        watchSetting(
            tracker,
            settings,
            'enabled-modules',
            value => observed.push(value),
            {immediate: true}
        );
        assertDeepEqual(observed, [['clock', 'media']]);

        settings.setValue('enabled-modules', ['clock']);
        assertDeepEqual(observed, [['clock', 'media'], ['clock']]);

        tracker.dispose();
    });

    test('watchSettings() observes multiple keys and cleans up all handlers on dispose()', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({
            width: 300,
            height: 40,
            opacity: 90,
        });
        const changedKeys = [];

        watchSettings(
            tracker,
            settings,
            ['width', 'height'],
            key => changedKeys.push(key)
        );
        assertDeepEqual(changedKeys, []);
        assertEqual(settings.activeHandlerCount, 2);

        settings.setValue('width', 320);
        settings.setValue('opacity', 80); // Not watched
        settings.setValue('height', 48);
        assertDeepEqual(changedKeys, ['width', 'height']);

        tracker.dispose();
        assertEqual(settings.activeHandlerCount, 0);

        settings.setValue('width', 400);
        assertDeepEqual(changedKeys, ['width', 'height']);
    });

    test('watchSettings() invokes callback with null immediately when immediate is true', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({theme: 'dark', accent: 'blue'});
        const changedKeys = [];

        watchSettings(
            tracker,
            settings,
            ['theme', 'accent'],
            key => changedKeys.push(key),
            {immediate: true}
        );
        assertDeepEqual(changedKeys, [null]);

        settings.setValue('accent', 'green');
        assertDeepEqual(changedKeys, [null, 'accent']);

        tracker.dispose();
    });

    test('watchSetting() works cleanly with scoped ResourceTracker instances', () => {
        const root = new ResourceTracker();
        const scope = root.createScope();
        const settings = new MockSettings({visible: true});
        const observed = [];

        watchSetting(scope, settings, 'visible', val => observed.push(val));
        settings.setValue('visible', false);
        assertDeepEqual(observed, [false]);

        scope.dispose();
        assertEqual(settings.activeHandlerCount, 0);
        settings.setValue('visible', true);
        assertDeepEqual(observed, [false]);

        root.dispose();
    });

    test('watchSetting() and watchSettings() skip immediate callbacks when tracker is already disposed', () => {
        const tracker = new ResourceTracker();
        const settings = new MockSettings({theme: 'dark', accent: 'blue'});
        const observedSetting = [];
        const observedSettings = [];

        tracker.dispose();

        watchSetting(tracker, settings, 'theme', val => observedSetting.push(val), {immediate: true});
        watchSettings(tracker, settings, ['theme', 'accent'], key => observedSettings.push(key), {immediate: true});

        assertDeepEqual(observedSetting, []);
        assertDeepEqual(observedSettings, []);
        assertEqual(settings.activeHandlerCount, 0);
    });
});
