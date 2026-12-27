/**
 * tests/packageUpdates.test.js
 *
 * Unit tests for shared/packageUpdatesLogic.js covering offline version
 * comparison, cache-only package manager output parsers (PackageKit, apt,
 * dnf, pacman, zypper), security floor evaluation, notification summaries,
 * and weekly rate limiting.
 */

import {
    assert,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {
    SECURITY_TOOL_SPECS,
    WEEKLY_CHECK_INTERVAL_SEC,
    buildUpdateNotificationSummary,
    compareVersions,
    evaluateToolUpdateStatus,
    getDependenciesForExtension,
    parseAptUpgradable,
    parseDnfCheckUpdate,
    parsePackageKitUpdates,
    parsePacmanQu,
    parseVersionString,
    parseZypperUpdates,
    shouldRunPeriodicCheck,
} from '../shared/packageUpdatesLogic.js';

describe('shared/packageUpdatesLogic - Versions & Cache Parsers', () => {
    test('parseVersionString and compareVersions handle CLI banners and distro epochs', () => {
        assertEqual(parseVersionString('ImageMagick 7.1.1-38 Q16-HDRI x86_64'), '7.1.1');
        assertEqual(parseVersionString('GPL Ghostscript 10.02.1 (2023-11-01)'), '10.02.1');
        assertEqual(parseVersionString('8:6.9.12.98+dfsg1-5.2'), '6.9.12.98');
        assertEqual(parseVersionString('12.76'), '12.76');
        assertEqual(parseVersionString('no version here'), null);

        assertEqual(compareVersions('10.02.1', '10.0.0'), 1);
        assertEqual(compareVersions('0.12.2', '0.13.0'), -1);
        assertEqual(compareVersions('7.5.0', '7.5'), 0);
        assertEqual(compareVersions('bad', '1.0'), null);
    });

    test('parseAptUpgradable parses cache-only apt list --upgradable output', () => {
        const out = [
            'Listing... Done',
            'imagemagick/noble-updates 8:6.9.12.98+dfsg1-5.2ubuntu0.1 amd64 [upgradable from: 8:6.9.12.98+dfsg1-5.2]',
            'ghostscript/noble-security 10.02.1~dfsg1-0ubuntu7.4 amd64 [upgradable from: 10.02.1~dfsg1-0ubuntu7.3]',
        ].join('\n');

        const map = parseAptUpgradable(out);
        assertEqual(map.size, 2);
        assertEqual(map.get('imagemagick').source, 'apt');
        assert(map.get('ghostscript').availableVersion.startsWith('10.02.1'));
        assert(map.get('ghostscript').installedVersion.startsWith('10.02.1'));
    });

    test('parseDnfCheckUpdate, parsePacmanQu, parseZypperUpdates, and parsePackageKitUpdates parse accurately', () => {
        const dnf = parseDnfCheckUpdate(
            'ImageMagick.x86_64   1:7.1.1.39-1.fc41   updates\nqpdf.x86_64   11.9.1-1.fc41   updates\n'
        );
        assertEqual(dnf.get('imagemagick').availableVersion, '1:7.1.1.39-1.fc41');
        assertEqual(dnf.get('qpdf').source, 'dnf');

        const pacman = parsePacmanQu('mat2 0.13.4-1 -> 0.14.0-1\nffmpeg 2:7.0-1 -> 2:7.1-1\n');
        assertEqual(pacman.get('mat2').installedVersion, '0.13.4-1');
        assertEqual(pacman.get('mat2').availableVersion, '0.14.0-1');

        const zypper = parseZypperUpdates(
            'S | Repository | Name | Current Version | Available Version | Arch\n' +
            '--+------------+------+-----------------+-------------------+-----\n' +
            'v | repo-oss   | ghostscript | 10.02.0-1.1 | 10.03.1-1.1 | x86_64\n'
        );
        assertEqual(zypper.get('ghostscript').availableVersion, '10.03.1-1.1');

        const pk = parsePackageKitUpdates([
            {packageId: 'qpdf;11.9.1-1;x86_64;updates', summary: 'PDF tool'},
        ]);
        assertEqual(pk.get('qpdf').availableVersion, '11.9.1-1');
        assertEqual(pk.get('qpdf').source, 'packagekit');
    });

    test('parseAptUpgradable and parseDnfCheckUpdate tolerate localized headers and bracket labels', () => {
        const localizedApt = [
            'Listeleniyor... Bitti',
            'imagemagick/noble-updates 8:6.9.12.98+dfsg1-5.2ubuntu0.1 amd64 [suradan yukseltilebilir: 8:6.9.12.98+dfsg1-5.2]',
            'ghostscript/noble-security 10.02.1-0ubuntu7.4 amd64 [aktualisierbar von: 10.02.1-0ubuntu7.3]',
        ].join('\n');
        const aptMap = parseAptUpgradable(localizedApt);
        assertEqual(aptMap.size, 2);
        assertEqual(aptMap.get('imagemagick').installedVersion, '8:6.9.12.98+dfsg1-5.2');
        assertEqual(aptMap.get('ghostscript').installedVersion, '10.02.1-0ubuntu7.3');

        const localizedDnf = [
            'Son ustveri suresi dolma denetimi: 0:12:34 once.',
            'Eski paketler',
            'ImageMagick.x86_64   1:7.1.1.39-1.fc41   updates',
            'qpdf.x86_64   11.9.1-1.fc41   updates',
        ].join('\n');
        const dnfMap = parseDnfCheckUpdate(localizedDnf);
        assertEqual(dnfMap.size, 2);
        assertEqual(dnfMap.get('imagemagick').availableVersion, '1:7.1.1.39-1.fc41');
        assertEqual(dnfMap.get('qpdf').availableVersion, '11.9.1-1.fc41');
    });
});

describe('shared/packageUpdatesLogic - Evaluation & Notifications', () => {
    test('evaluateToolUpdateStatus classifies up-to-date, update-available, outdated-floor, and missing', () => {
        const pending = new Map([
            ['ghostscript', {name: 'ghostscript', installedVersion: '10.02.0', availableVersion: '10.03.1', source: 'apt'}],
        ]);
        const reports = evaluateToolUpdateStatus(SECURITY_TOOL_SPECS, {
            installedBinaries: {
                gs: true,
                mat2: true,
                magick: true,
                zip: true,
            },
            installedVersions: {
                gs: '10.02.0',
                mat2: 'mat2 0.12.2',
                magick: 'ImageMagick 7.1.1-38',
                zip: 'Zip 3.0',
            },
            pendingUpdates: pending,
        });

        assertEqual(reports.find(r => r.id === 'gs').status, 'update-available');
        assertEqual(reports.find(r => r.id === 'mat2').status, 'outdated-floor');
        assertEqual(reports.find(r => r.id === 'magick').status, 'up-to-date');
        assertEqual(reports.find(r => r.id === 'qpdf').status, 'missing');

        const notif = buildUpdateNotificationSummary(reports, {securityOnly: true});
        assert(notif !== null);
        assertEqual(notif.count, 2);
        assert(notif.body.includes('Ghostscript') && notif.body.includes('mat2'));
    });

    test('getDependenciesForExtension and shouldRunPeriodicCheck behave deterministically', () => {
        assert(getDependenciesForExtension('file@nomon.local').length >= 8);
        assertEqual(getDependenciesForExtension('island@nomon.local').length, 0);

        const now = 1_700_000_000;
        assertEqual(shouldRunPeriodicCheck(0, now), true);
        assertEqual(shouldRunPeriodicCheck(now - 3600, now), false);
        assertEqual(shouldRunPeriodicCheck(now - WEEKLY_CHECK_INTERVAL_SEC, now), true);
    });
});
