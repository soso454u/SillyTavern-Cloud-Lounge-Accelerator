import test from 'node:test';
import assert from 'node:assert/strict';
import { StartupDiagnostics } from '../modules/startup-diagnostics.js';
import { accelerationStatus, extensionTiming, readyTiming, settingsTiming } from '../modules/extension-timing.js';

test('settings timing compares completed transfers and separates unmatched fetches and private local names', () => {
    const early = { startTime: 10, responseStart: 20, responseEnd: 120, transferSize: 1100, encodedBodySize: 1000 };
    const later = { ...early, startTime: 110, responseStart: 130, responseEnd: 330 };
    const diag = { report: { markers: { PLUGIN_ACTIVATED: 100 }, settingsResources: [early, later] },
        readCallers: [[111, 'Local%20Plugin'], [300, 'Other']], previous: JSON.stringify([450, 1, 1000, early]) };
    const result = settingsTiming(diag);
    assert.equal(result.extraBytes, 1000);
    assert.equal(result.previous.bytesPerSecond, 10000);
    assert.equal(result.rows[1].bytesPerSecond, 5000);
    assert.equal(result.rows[0].source, 'early');
    assert.equal(result.rows[1].source, 'third-party');
    assert.ok(result.rows.every(row => row.overlaps));
    assert.equal(result.unmatched.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /Local|Other/);
    assert.equal(settingsTiming(diag, { local: true }).rows[1].name, 'Local Plugin');
    later.transferSize = 0;
    diag.readCallers.push([110, 'Another']);
    const ambiguous = settingsTiming(diag, { local: true });
    assert.equal(ambiguous.rows[1].source, 'unknown');
    assert.equal(ambiguous.extraBytes, 0);
    assert.equal(ambiguous.rows[1].bytesPerSecond, null);
});

test('a legacy worker reply cannot advertise settings compression', async () => {
    const controller = { refreshStats: async () => ({ settings: 'br', compression: true }), getStatus: () => ({ cache: '原生缓存' }) };
    assert.deepEqual(await accelerationStatus(controller), { cache: '原生缓存', settings: '酒馆原生读取' });
});

test('join parallel styles and modules without charging the next interval to a hook or retaining local names', () => {
    const origin = 'https://fixture.test';
    const paths = ['/scripts/extensions/third-party/Private%20Name/index.js', '/scripts/extensions/third-party/Private%20Name/style.css',
        '/scripts/extensions/other/index.js', '/scripts/extensions/other/chunk.js'];
    const tags = [{ src: origin + paths[0] + '?secret', id: 'private-js' }, { href: origin + paths[1], id: 'private-css' },
        { src: origin + paths[2], id: 'other-js' }];
    const handlers = new Map();
    const documentRef = { querySelector: () => null, querySelectorAll: () => tags,
        addEventListener: (type, fn) => handlers.set(type, fn), removeEventListener: type => handlers.delete(type) };
    let now = 100;
    const diag = new StartupDiagnostics({ documentRef, performanceRef: { now: () => now }, locationRef: { origin }, storage: null });
    diag.start();
    diag.recordTransfers(paths.map((path, i) => ({ name: origin + path + '?secret', startTime: [110,111,220,245][i],
        responseEnd: [120,150,260,290][i], initiatorType: i === 1 ? 'link' : 'script' })));
    diag.recordTransfers([
        { name: origin + '/scripts/extensions/other/lang.json', startTime: 170, responseEnd: 200, initiatorType: 'fetch' },
        { name: origin + paths[2], startTime: 295, responseEnd: 298, initiatorType: 'script' },
    ]);
    diag.report.transfers.extensionManifests = { endMs: 100 };
    for (const [i, target] of tags.entries()) {
        now = [160, 151, 300][i];
        handlers.get('load')({ target, type: 'load' });
    }
    now = 320;
    diag.mark('EXTENSION_SETTINGS_LOADED_DISPATCH_START');
    diag.finish();
    assert.equal(handlers.size, 0);
    const host = { getContext: () => ({ getExtensionManifest: () => ({ i18n: { zh: 'lang.json' }, hooks: { activate: 'init' } }) }) };
    const result = extensionTiming(diag, { documentRef, origin, local: true, host });
    assert.equal(result.rows[0].scriptMs, 10);
    assert.equal(result.rows[0].styleMs, 39);
    assert.equal(result.rows[0].activationDeclared, true);
    assert.equal(result.rows[0].gapLocaleMs, 30);
    assert.equal(result.rows[1].localeMs, 30);
    assert.equal(result.rows[1].dependencyMs, 45);
    assert.equal(result.rows[1].repeatedPaths, 1);
    assert.equal(result.localeOutsideEntriesMs, 30);
    assert.equal(result.rows[0].name, 'third-party/Private Name');
    assert.equal(result.rows[0].spanMs, 50);
    assert.equal(result.rows[0].entryTransferMs, 40);
    assert.equal(result.rows[0].gapAfterMs, 60);
    assert.equal(result.rows[1].spanMs, 80);
    assert.equal(result.uncoveredMs, 90);
    assert.doesNotMatch(JSON.stringify([diag.getReport(), extensionTiming(diag, { documentRef, origin })]), /private|secret|other|index\.js/i);
});

test('missing load events, old hosts, overlapping entries and absent resource timing', () => {
    const origin = 'https://fixture.test';
    const tags = ['a', 'b'].map(name => ({ src: '/scripts/extensions/' + name + '/entry.js' }));
    const doc = { querySelectorAll: () => tags };
    const diag = { report: { markers: { SETTINGS_LOADED: 100 }, transfers: { extensionManifests: { endMs: 10 } } },
        assets: new Map([[tags[0].src, { start: 20, end: 80 }], [tags[1].src, { start: 40, end: 55 }]]) };
    const result = extensionTiming(diag, { origin, documentRef: doc });
    assert.equal(result.coveredMs, 60);
    assert.equal(result.rows[0].loadObserved, false);
    assert.equal(result.beforeFirstMs, 10);
    assert.equal(result.rows[0].gapAfterMs, 20);
    assert.equal(result.rows[1].gapAfterMs, 0);
    assert.equal(extensionTiming({}), null);
});

test('ready intervals separate template and native waits without double counting overlapping saves', () => {
    assert.equal(readyTiming({}), null);
    const timing = readyTiming({ markers: { APP_READY_DISPATCH_START: 77980, APP_READY_DISPATCH_END: 113618 },
        transfers: {
            '/api/chats/recent': { count: 1, startMs: 77987, endMs: 83354 },
            '/scripts/templates/welcomePanel.html': { count: 1, startMs: 84000, endMs: 91000 },
            '/api/settings/save': { count: 1, startMs: 85000, endMs: 87000 },
            '/api/characters/get': { count: 1, startMs: 93026, endMs: 113547, slowest: { waitMs: 15464 } },
            '/api/chats/get': { count: 2, startMs: 84000, endMs: 112000 },
        } });
    assert.equal(timing.durationMs, 35638);
    assert.equal(timing.rows.length, 4);
    assert.equal(timing.rows.at(-1).waitMs, 15464);
    assert.equal(timing.uncoveredMs, 2750);
});
