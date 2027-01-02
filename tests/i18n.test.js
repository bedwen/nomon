/**
 * tests/i18n.test.js
 *
 * Unit and contract tests for per-extension isolated gettext i18n infrastructure
 * and the Nomon Salah pilot migration.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {execCommand, readTextFile} from '../shared/async.js';
import {
    formatGregorianDate,
    gregorianToHijri,
} from '../shared/salah/hijriCalendar.js';
import {
    buildCitySelectorOptions,
    formatCityPresetLabel,
} from '../shared/salah/salahCityPresets.js';
import {
    evaluateEnableToggleState,
    validateCoordinateInput,
    validateCoordinatePair,
} from '../shared/salah/salahCoordinatesLogic.js';
import {
    CLOCK_FORMAT_12H,
    formatLocalPrayerTime,
    formatPrayerTimeParts,
} from '../shared/salah/salahFormatLogic.js';
import {
    CALCULATION_METHODS,
    getCalculationMethodLabel,
} from '../shared/salah/salahMethods.js';
import {
    evaluateSalahReminders,
    getSalahLabel,
} from '../shared/salah/salahReminderLogic.js';
import {normalizeTranslator} from '../shared/salah/salahTranslator.js';
import {
    formatMonthYearTitle,
    serializeTimetableCsv,
    serializeTimetableIcs,
} from '../shared/salah/timetableExportLogic.js';
import {assert, assertEqual, describe, test} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function removeDirRecursive(path) {
    const dir = Gio.File.new_for_path(path);
    try {
        const info = dir.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let child;
            while ((child = enumerator.next_file(null)) !== null)
                removeDirRecursive(GLib.build_filenamev([path, child.get_name()]));
            enumerator.close(null);
        }
        dir.delete(null);
    } catch {
        // Ignore non-existent paths
    }
}

function writeTextSync(path, content) {
    const file = Gio.File.new_for_path(path);
    const parent = file.get_parent();
    if (parent && !parent.query_exists(null))
        parent.make_directory_with_parents(null);
    file.replace_contents(
        new TextEncoder().encode(content),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null
    );
}

describe('Gettext i18n — Pure shared/salah/ Translator Contract', () => {
    test('salahReminderLogic defaults to English and applies custom translator t', () => {
        const fajrMs = Date.UTC(2026, 11, 20, 5, 30, 0);
        const prayerTimes = {fajr: fajrMs};
        const formatTime = () => '05:30';

        // Default English (no translator)
        assertEqual(getSalahLabel('fajr'), 'Fajr');
        const preDefault = evaluateSalahReminders({
            nowMs: fajrMs - 10 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
        });
        assertEqual(preDefault.length, 1);
        assertEqual(preDefault[0].title, 'Fajr in 10 min');
        assertEqual(preDefault[0].body, 'Fajr prayer begins at 05:30.');

        const atDefault = evaluateSalahReminders({
            nowMs: fajrMs,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
        });
        assertEqual(atDefault.length, 1);
        assertEqual(atDefault[0].title, 'Fajr Prayer Time');
        assertEqual(atDefault[0].body, 'It is now time for Fajr (05:30).');

        // Custom French translator
        const frDict = {
            'Fajr': 'Fajr',
            'Dhuhr': 'Dhouhr',
            '{prayer} in {minutes} min': '{prayer} dans {minutes} min',
            '{prayer} prayer begins at {time}.': 'La prière de {prayer} commence à {time}.',
            '{prayer} Prayer Time': 'Heure de la prière de {prayer}',
            'It is now time for {prayer} ({time}).': 'C’est maintenant l’heure de {prayer} ({time}).',
        };
        const t = s => frDict[s] ?? s;

        assertEqual(getSalahLabel('dhuhr', t), 'Dhouhr');
        const preFr = evaluateSalahReminders({
            nowMs: fajrMs - 10 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes: {dhuhr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            t,
        });
        assertEqual(preFr[0].title, 'Dhouhr dans 10 min');
        assertEqual(preFr[0].body, 'La prière de Dhouhr commence à 05:30.');

        const atFr = evaluateSalahReminders({
            nowMs: fajrMs,
            dateKey: '2026-12-20',
            prayerTimes: {dhuhr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            t,
        });
        assertEqual(atFr[0].title, 'Heure de la prière de Dhouhr');
        assertEqual(atFr[0].body, 'C’est maintenant l’heure de Dhouhr (05:30).');
    });

    test('hijriCalendar, salahCoordinatesLogic, salahFormatLogic, salahCityPresets, and timetableExportLogic honor translator t', () => {
        const dict = {
            'Sun': 'Dim',
            'Dec': 'Déc.',
            'Rajab': 'Rajab',
            'AH': 'H',
            'Latitude': 'Latitude',
            'Longitude': 'Longitude',
            '{label} is required.': '{label} est requis.',
            '{label} must be between {min} and {max}.': '{label} doit être compris entre {min} et {max}.',
            'Select a city or apply valid non-zero coordinates below to enable prayer time calculation.': 'Sélectionnez une ville.',
            'AM': 'MATIN',
            'PM': 'SOIR',
            'Custom Coordinates': 'Coordonnées personnalisées',
            'December': 'Décembre',
            'Date': 'Date',
            'Hijri': 'Hégirien',
            'Sunrise': 'Lever du soleil',
            'Dhuhr': 'Dhouhr',
            'Isha': 'Icha',
            'Nomon Salah Prayer Times': 'Horaires de prière Nomon Salah',
        };
        const t = s => dict[s] ?? s;

        // hijriCalendar
        assertEqual(formatGregorianDate(2026, 12, 20), 'Sun, 20 Dec 2026');
        assertEqual(formatGregorianDate(2026, 12, 20, t), 'Dim, 20 Déc. 2026');
        assert(gregorianToHijri(2026, 12, 20).formatted.endsWith(' AH'));
        assert(gregorianToHijri(2026, 12, 20, 0, t).formatted.endsWith(' H'));

        // salahCoordinatesLogic
        assert(evaluateEnableToggleState(false, 0, 0).subtitle.includes('Select a city'));
        assertEqual(evaluateEnableToggleState(false, 0, 0, t).subtitle, 'Sélectionnez une ville.');
        assertEqual(validateCoordinateInput('', {min: -90, max: 90, label: 'Latitude'}).error, 'Latitude is required.');
        assertEqual(validateCoordinateInput('', {min: -90, max: 90, label: 'Latitude', t}).error, 'Latitude est requis.');
        assertEqual(validateCoordinatePair('200', '10', t).latError, 'Latitude doit être compris entre -90 et 90.');

        // salahFormatLogic
        assertEqual(formatPrayerTimeParts(15, 5, CLOCK_FORMAT_12H), '3:05 PM');
        assertEqual(formatPrayerTimeParts(15, 5, CLOCK_FORMAT_12H, t), '3:05 SOIR');

        // salahCityPresets
        assertEqual(formatCityPresetLabel(null), 'Custom Coordinates');
        assertEqual(formatCityPresetLabel(null, t), 'Coordonnées personnalisées');
        assertEqual(buildCitySelectorOptions(t)[0].label, 'Coordonnées personnalisées');

        // timetableExportLogic
        assertEqual(formatMonthYearTitle(2026, 12), 'December 2026');
        assertEqual(formatMonthYearTitle(2026, 12, t), 'Décembre 2026');
        const csvDefault = serializeTimetableCsv([]);
        const csvFr = serializeTimetableCsv([], {t});
        assert(csvDefault.startsWith('Date,Hijri,Fajr,Sunrise,Dhuhr,Asr,Maghrib,Isha'));
        assert(csvFr.startsWith('Date,Hégirien,Fajr,Lever du soleil,Dhouhr,Asr,Maghrib,Icha'));

        const icsFr = serializeTimetableIcs([], {dtStamp: '20261220T000000Z', t});
        assert(icsFr.includes('X-WR-CALNAME:Horaires de prière Nomon Salah'));
    });

    test('SalahNotificationService applies custom translator t to reminders and silent mode actions', async () => {
        const {SalahNotificationService} = await import('../extensions/salah/services/salahNotificationService.js');
        const notifications = [];
        const actions = [];
        const mockSettings = {
            get_boolean: key => key === 'notify-at-time' || key === 'silent-mode-enabled',
            get_int: () => 15,
        };
        const mockMain = {
            messageTray: {add: () => {}},
            notify: (title, body) => notifications.push({title, body}),
        };
        const mockMessageTray = {
            Source: class {
                constructor(params) {
                    this.title = params.title;
                    this.iconName = params.iconName;
                }
                addNotification(n) {
                    notifications.push(n);
                }
                destroy() {}
            },
            Notification: class {
                constructor(params) {
                    this.title = params.title;
                    this.body = params.body;
                    this.source = params.source;
                }
                addAction(label, cb) {
                    actions.push({label, cb});
                }
            },
        };
        const frDict = {
            'Dhuhr': 'Dhouhr',
            '{prayer} Prayer Time': 'Heure de la prière de {prayer}',
            'It is now time for {prayer} ({time}).': 'C’est maintenant l’heure de {prayer} ({time}).',
            '{body} · Silent Mode active': '{body} · Mode silencieux actif',
            'Unmute Now': 'Rétablir le son maintenant',
        };

        const svc = new SalahNotificationService(mockSettings, {
            silentModeService: {activate: async () => {}, restore: () => {}},
            mainModule: mockMain,
            messageTrayModule: mockMessageTray,
            t: s => frDict[s] ?? s,
        });

        const dhuhrMs = Date.UTC(2026, 11, 20, 12, 15, 0);
        svc.evaluateAndNotify({
            nowMs: dhuhrMs,
            dateKey: '2026-12-20',
            prayerTimes: {dhuhr: dhuhrMs},
            formatTime: () => '12:15',
            reminderEnabled: false,
            notifyAtTime: true,
            soundEnabled: false,
            silentModeEnabled: true,
        });

        assertEqual(notifications.length, 1);
        assertEqual(notifications[0].title, 'Heure de la prière de Dhouhr');
        assertEqual(
            notifications[0].body,
            'C’est maintenant l’heure de Dhouhr (12:15). · Mode silencieux actif'
        );
        assertEqual(actions.length, 1);
        assertEqual(actions[0].label, 'Rétablir le son maintenant');
        svc.dispose();
    });

    test('salahReminderLogic uses tn (ngettext) for singular vs plural minutes and supports {t, tn, tp} and single t', () => {
        const fajrMs = Date.UTC(2026, 11, 20, 5, 30, 0);
        const formatTime = () => '05:30';

        // Default English singular vs plural
        const oneMinDefault = evaluateSalahReminders({
            nowMs: fajrMs - 55_000,
            dateKey: '2026-12-20',
            prayerTimes: {fajr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: false,
        });
        assertEqual(oneMinDefault.length, 1);
        assertEqual(oneMinDefault[0].remainingMinutes, 1);
        assertEqual(oneMinDefault[0].title, 'Fajr in 1 minute');

        const tenMinDefault = evaluateSalahReminders({
            nowMs: fajrMs - 10 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes: {fajr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: false,
        });
        assertEqual(tenMinDefault.length, 1);
        assertEqual(tenMinDefault[0].remainingMinutes, 10);
        assertEqual(tenMinDefault[0].title, 'Fajr in 10 min');

        // Structured {t, tn, tp} bundle with custom French plural rules
        const translator = {
            t: s => ({Dhuhr: 'Dhouhr'}[s] ?? s),
            tn: (singular, plural, n) => {
                if (singular === '{prayer} in {minutes} minute' && plural === '{prayer} in {minutes} min')
                    return n > 1 ? '{prayer} dans {minutes} minutes' : '{prayer} dans {minutes} minute';
                return n === 1 ? singular : plural;
            },
            tp: (_ctx, s) => s,
        };

        const oneMinFr = evaluateSalahReminders({
            nowMs: fajrMs - 55_000,
            dateKey: '2026-12-20',
            prayerTimes: {dhuhr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: false,
            t: translator,
        });
        assertEqual(oneMinFr[0].title, 'Dhouhr dans 1 minute');

        const tenMinFr = evaluateSalahReminders({
            nowMs: fajrMs - 10 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes: {dhuhr: fajrMs},
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: false,
            t: translator,
        });
        assertEqual(tenMinFr[0].title, 'Dhouhr dans 10 minutes');

        // normalizeTranslator handles undefined, function, and partial object gracefully
        const fallback = normalizeTranslator(null);
        assertEqual(fallback.t('Fajr'), 'Fajr');
        assertEqual(fallback.tn('1 min', '2 mins', 1), '1 min');
        assertEqual(fallback.tn('1 min', '2 mins', 2), '2 mins');
        assertEqual(fallback.tp('month-short', 'May'), 'May');
    });

    test('hijriCalendar, timetableExportLogic, and salahFormatLogic disambiguate May via tp and honor positional templates', () => {
        const translator = {
            t: s => ({
                'Fri': 'Ven',
                'Dhu al-Qadah': 'Dhou al-Qi’da',
                'AH': 'H',
                'PM': 'SOIR',
                'AM': 'MATIN',
                '{day} {month} {year} {era}': '{year} {month} {day} ({era})',
                '{weekday}, {day} {month} {year}': '{year}-{month}-{day} [{weekday}]',
                '{month} {year}': '{year} / {month}',
                '{time} {period}': '{period} {time}',
            }[s] ?? s),
            tn: (s, p, n) => (n === 1 ? s : p),
            tp: (ctx, s) => {
                if (ctx === 'month-short' && s === 'May')
                    return 'May.';
                if (ctx === 'month-long' && s === 'May')
                    return 'Mai (complet)';
                return s;
            },
        };

        // Distinct short vs long May contexts + custom positional word order
        assertEqual(formatGregorianDate(2026, 5, 1, translator), '2026-May.-1 [Ven]');
        assertEqual(formatMonthYearTitle(2026, 5, translator), '2026 / Mai (complet)');

        const hijri = gregorianToHijri(2026, 5, 1, 0, translator);
        assertEqual(hijri.formatted, `${hijri.year} ${hijri.monthName} ${hijri.day} (H)`);

        // 12-hour positional template word order (period before time)
        assertEqual(formatPrayerTimeParts(15, 5, CLOCK_FORMAT_12H, translator), 'SOIR 3:05');
        assertEqual(
            formatLocalPrayerTime(Date.UTC(2026, 4, 1, 5, 5, 0), CLOCK_FORMAT_12H, 0, translator),
            'MATIN 5:05'
        );
        // 3-arg overload with translator object instead of numeric offset
        const local12h = formatLocalPrayerTime(Date.UTC(2026, 4, 1, 5, 5, 0), CLOCK_FORMAT_12H, translator);
        assert(local12h.startsWith('MATIN ') || local12h.startsWith('SOIR '));
    });

    test('salahMethods marks all 14 CALCULATION_METHODS and translates via getCalculationMethodLabel', () => {
        const methodEntries = Object.values(CALCULATION_METHODS);
        assertEqual(methodEntries.length, 14, 'Expected 14 built-in calculation methods');

        assertEqual(getCalculationMethodLabel('MWL'), 'Muslim World League');
        assertEqual(getCalculationMethodLabel(CALCULATION_METHODS.ISNA), 'Islamic Society of North America');
        assertEqual(getCalculationMethodLabel('UNKNOWN_METHOD'), 'UNKNOWN_METHOD');
        assertEqual(getCalculationMethodLabel(null), '');

        const frDict = {
            'Muslim World League': 'Ligue islamique mondiale',
            'Umm al-Qura University': 'Université Oumm al-Qoura',
        };
        const t = s => frDict[s] ?? s;
        assertEqual(getCalculationMethodLabel('MWL', t), 'Ligue islamique mondiale');
        assertEqual(
            getCalculationMethodLabel(CALCULATION_METHODS.UMM_AL_QURA, {t}),
            'Université Oumm al-Qoura'
        );
    });

    test('SalahStateService exposes localized setupLabel and forwards {t, tn, tp} to date helpers', async () => {
        const {SalahStateService} = await import('../extensions/salah/services/salahStateService.js');
        const {ResourceTracker} = await import('../shared/lifecycle.js');

        const tracker = new ResourceTracker();
        const mockSettings = {
            connect: () => 0,
            disconnect: () => {},
            get_boolean: () => false,
            get_double: () => 0,
            get_int: () => 0,
            get_string: key => (key === 'calculation-method' ? 'MWL' : 'STANDARD'),
        };
        const states = [];
        const service = new SalahStateService(
            tracker,
            mockSettings,
            null,
            state => states.push(state),
            {
                interfaceSettings: null,
                systemBus: null,
                getNow: () => GLib.DateTime.new_utc(2026, 5, 1, 12, 0, 0),
                t: s => ({'Configure location in Nomon Salah': 'Configurer l’emplacement dans Nomon Salah'}[s] ?? s),
                tn: (s, p, n) => (n === 1 ? s : p),
                tp: (ctx, s) => (ctx === 'month-short' && s === 'May' ? 'Mai-court' : s),
            }
        );

        const state = service.getState();
        assertEqual(state.configured, false);
        assertEqual(state.setupLabel, 'Configurer l’emplacement dans Nomon Salah');
        assert(
            state.gregorianDate.includes('Mai-court'),
            `Expected short-month pgettext context in gregorianDate, got: ${state.gregorianDate}`
        );
        tracker.dispose();
    });

    test('extension.js wires {t, tn, tp} and Island salahCardView.js uses state.setupLabel + Pango.EllipsizeMode.END without island gettext-domain', async () => {
        const [salahExtSrc, cardSrc, extSvcSrc, islandMetaRaw] = await Promise.all([
            readTextFile('extensions/salah/extension.js'),
            readTextFile('extensions/island/ui/salahCardView.js'),
            readTextFile('extensions/island/services/salahExtensionService.js'),
            readTextFile('extensions/island/metadata.json'),
        ]);

        assert(salahExtSrc.includes('this.gettext('), 'extension.js must bind this.gettext');
        assert(salahExtSrc.includes('this.ngettext('), 'extension.js must bind this.ngettext');
        assert(salahExtSrc.includes('this.pgettext('), 'extension.js must bind this.pgettext');

        assert(extSvcSrc.includes('setupLabel:'), 'SalahExtensionService must forward setupLabel in D-Bus state');

        assert(cardSrc.includes("import Pango from 'gi://Pango';"), 'salahCardView.js must import Pango');
        assert(
            cardSrc.includes('this._hijriLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;'),
            'salahCardView.js must ellipsize _hijriLabel'
        );
        assert(
            cardSrc.includes('this._countdownLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;'),
            'salahCardView.js must ellipsize _countdownLabel'
        );
        assert(
            cardSrc.includes('nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;'),
            'salahCardView.js must ellipsize prayer name labels'
        );
        assert(
            cardSrc.includes('state.setupLabel') && cardSrc.includes("DEFAULT_SETUP_LABEL = 'Configure location in Nomon Salah'"),
            'salahCardView.js must use state.setupLabel with English fallback'
        );

        const islandMeta = JSON.parse(islandMetaRaw);
        assertEqual(
            Object.prototype.hasOwnProperty.call(islandMeta, 'gettext-domain'),
            false,
            'extensions/island/metadata.json must not declare gettext-domain yet'
        );
    });
});

describe('Gettext i18n — Salah Metadata, Schema, Catalogs, Static Checks & Build', () => {
    test('extensions/salah declares matching gettext-domain and ships valid POT and FR catalogs', async () => {
        const meta = JSON.parse(await readTextFile('extensions/salah/metadata.json'));
        assertEqual(meta['gettext-domain'], 'nomon-salah');

        const schemaXml = await readTextFile('extensions/salah/schemas/org.gnome.shell.extensions.nomon-salah.gschema.xml');
        assert(
            schemaXml.includes('gettext-domain="nomon-salah"'),
            'Salah GSettings schema must declare gettext-domain="nomon-salah"'
        );

        const pot = await readTextFile('extensions/salah/po/nomon-salah.pot');
        assert(pot.includes('msgid "Nomon Salah Settings"'), 'POT must contain prefs.js strings');
        assert(pot.includes('msgid "Open in Nomon Manager"'), 'POT must contain shared/prefsBridge.js strings');
        assert(pot.includes('msgid "Nomon Manager not found"'), 'POT must contain shared/prefsBridge.js toast strings');
        assert(pot.includes('msgid "{prayer} in {minutes} minute"'), 'POT must contain singular reminder string');
        assert(pot.includes('msgid_plural "{prayer} in {minutes} min"'), 'POT must contain plural reminder string');
        assert(pot.includes('msgctxt "month-short"\nmsgid "May"'), 'POT must disambiguate short May via pgettext');
        assert(pot.includes('msgctxt "month-long"\nmsgid "May"'), 'POT must disambiguate long May via pgettext');
        assert(pot.includes('msgid "{day} {month} {year} {era}"'), 'POT must contain Hijri positional template');
        assert(pot.includes('msgid "{weekday}, {day} {month} {year}"'), 'POT must contain Gregorian positional template');
        assert(pot.includes('msgid "{month} {year}"'), 'POT must contain month-year positional template');
        assert(pot.includes('msgid "{time} {period}"'), 'POT must contain 12h positional template');
        assert(pot.includes('msgid "Configure location in Nomon Salah"'), 'POT must contain setupLabel string');
        for (const method of Object.values(CALCULATION_METHODS)) {
            assert(
                pot.includes(`msgid "${method.name}"`),
                `POT must contain calculation method name: ${method.name}`
            );
        }
        assert(pot.includes('msgid "Calculation method"'), 'POT must contain GSettings schema summaries');

        const frPo = await readTextFile('extensions/salah/po/fr.po');
        assert(frPo.includes('Language: fr'), 'fr.po must declare French locale');
        assert(frPo.includes('msgstr "Paramètres de Nomon Salah"'), 'fr.po must translate prefs title');
        assert(frPo.includes('msgstr "Ouvrir dans Nomon Manager"'), 'fr.po must translate prefsBridge strings');
        assert(frPo.includes('msgstr "Configurer l’emplacement dans Nomon Salah"'), 'fr.po must translate setupLabel');
        assert(frPo.includes('msgstr[0] "{prayer} dans {minutes} minute"'), 'fr.po must provide singular plural form');
        assert(frPo.includes('msgstr[1] "{prayer} dans {minutes} minutes"'), 'fr.po must provide plural form');

        const msgfmtRes = await execCommand([
            'msgfmt',
            '--check',
            '--statistics',
            '-o',
            '/dev/null',
            GLib.build_filenamev([ROOT_DIR, 'extensions', 'salah', 'po', 'fr.po']),
        ]);
        assertEqual(msgfmtRes.ok, true, `msgfmt --check failed on fr.po: ${msgfmtRes.stderr}`);
        assert(
            !msgfmtRes.stderr.includes('untranslated') && !msgfmtRes.stderr.includes('fuzzy'),
            `fr.po must have zero untranslated or fuzzy entries, got: ${msgfmtRes.stderr}`
        );
    });

    test('scripts/extract-pot.sh scans referenced top-level shared/prefsBridge.js and tn/tp keywords in isolation', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-i18n-extract-XXXXXX');
        try {
            const [extractSrc, commonSrc, prefsBridgeSrc] = await Promise.all([
                readTextFile('scripts/extract-pot.sh'),
                readTextFile('scripts/lib/common.sh'),
                readTextFile('shared/prefsBridge.js'),
            ]);
            const tmpExtract = GLib.build_filenamev([tmpRoot, 'scripts', 'extract-pot.sh']);
            writeTextSync(tmpExtract, extractSrc);
            writeTextSync(GLib.build_filenamev([tmpRoot, 'scripts', 'lib', 'common.sh']), commonSrc);
            writeTextSync(GLib.build_filenamev([tmpRoot, 'shared', 'prefsBridge.js']), prefsBridgeSrc);
            await execCommand(['chmod', '+x', tmpExtract]);

            writeTextSync(
                GLib.build_filenamev([tmpRoot, 'extensions', 'demo', 'metadata.json']),
                JSON.stringify({
                    uuid: 'demo@nomon.local',
                    name: 'Demo',
                    description: 'Demo extension',
                    'shell-version': ['50', '51'],
                    'gettext-domain': 'nomon-demo',
                }, null, 2) + '\n'
            );
            writeTextSync(
                GLib.build_filenamev([tmpRoot, 'extensions', 'demo', 'prefs.js']),
                `import {fillManagerBridgePreferencesWindow} from './lib/shared/prefsBridge.js';\nexport const demo = (tn, tp) => [tn('1 item', '{n} items', 2), tp('ctx', 'May'), fillManagerBridgePreferencesWindow];\n`
            );

            const res = await execCommand([tmpExtract, 'demo']);
            assertEqual(res.ok, true, `extract-pot.sh failed: ${res.stderr}`);

            const generatedPot = await readTextFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'demo', 'po', 'nomon-demo.pot'])
            );
            assert(generatedPot.includes('msgid "Open in Nomon Manager"'), 'Isolated POT must include shared/prefsBridge.js');
            assert(generatedPot.includes('msgid "1 item"') && generatedPot.includes('msgid_plural "{n} items"'), 'Isolated POT must extract tn:1,2');
            assert(generatedPot.includes('msgctxt "ctx"\nmsgid "May"'), 'Isolated POT must extract tp:1c,2');
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('scripts/check.sh detects gettext-domain mismatch between metadata.json and GSettings schema', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-i18n-check-XXXXXX');
        try {
            const checkSrc = await readTextFile('scripts/check.sh');
            const tmpCheck = GLib.build_filenamev([tmpRoot, 'scripts', 'check.sh']);
            writeTextSync(tmpCheck, checkSrc);
            await execCommand(['chmod', '+x', tmpCheck]);

            writeTextSync(
                GLib.build_filenamev([tmpRoot, 'extensions', 'sample', 'metadata.json']),
                JSON.stringify({
                    uuid: 'sample@nomon.local',
                    name: 'Sample',
                    description: 'Sample extension',
                    'shell-version': ['50', '51'],
                    'settings-schema': 'org.gnome.shell.extensions.nomon-sample',
                    'gettext-domain': 'nomon-sample',
                }, null, 2) + '\n'
            );
            writeTextSync(
                GLib.build_filenamev([tmpRoot, 'extensions', 'sample', 'schemas', 'org.gnome.shell.extensions.nomon-sample.gschema.xml']),
                `<?xml version="1.0" encoding="UTF-8"?>
<schemalist gettext-domain="nomon-wrong-domain">
  <schema id="org.gnome.shell.extensions.nomon-sample" path="/org/gnome/shell/extensions/nomon-sample/">
    <key name="enabled" type="b">
      <default>false</default>
      <summary>Enabled</summary>
    </key>
  </schema>
</schemalist>
`
            );

            const mismatchRes = await execCommand([tmpCheck]);
            assertEqual(mismatchRes.ok, false, 'check.sh must fail on gettext-domain mismatch');
            assert(
                mismatchRes.stdout.includes('gettext-domain mismatch'),
                `Expected gettext-domain mismatch error, got:\n${mismatchRes.stdout}\n${mismatchRes.stderr}`
            );
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('make build EXT=salah compiles fr.po into dist/salah@nomon.local/locale/fr/LC_MESSAGES/nomon-salah.mo', async () => {
        const tmpDist = GLib.dir_make_tmp('nomon-i18n-dist-XXXXXX');
        try {
            const res = await execCommand([
                '/usr/bin/env',
                `DIST_DIR=${tmpDist}`,
                'make',
                '-C',
                ROOT_DIR,
                '--no-print-directory',
                'build',
                'EXT=salah',
            ]);
            assertEqual(res.ok, true, `make build EXT=salah failed: ${res.stderr}`);

            const moPath = GLib.build_filenamev([
                tmpDist,
                'salah@nomon.local',
                'locale',
                'fr',
                'LC_MESSAGES',
                'nomon-salah.mo',
            ]);
            const moFile = Gio.File.new_for_path(moPath);
            assertEqual(moFile.query_exists(null), true, `Expected compiled .mo file at ${moPath}`);
            const info = moFile.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
            assert(info.get_size() > 0, 'Compiled nomon-salah.mo must be non-empty');

            const rawPoDir = Gio.File.new_for_path(GLib.build_filenamev([tmpDist, 'salah@nomon.local', 'po']));
            assertEqual(rawPoDir.query_exists(null), false, 'Raw po/ sources should not be shipped in dist/<uuid>/');
        } finally {
            removeDirRecursive(tmpDist);
        }
    });
});
