import test from 'node:test';
import assert from 'node:assert/strict';

import { safeStartupEndpoint, StartupDiagnostics } from '../modules/startup-diagnostics.js';
import { settingsTransferLines } from '../ui/startup-details.js';
import { startupSummary } from '../ui/advanced-panel.js';

function emitter(asyncDispatch = false) {
    const listeners = new Map();
    return {
        on(name, handler) {
            const handlers = listeners.get(name) || [];
            handlers.push(handler);
            listeners.set(name, handlers);
        },
        removeListener(name, handler) {
            listeners.set(name, (listeners.get(name) || []).filter(item => item !== handler));
        },
        emit(name) {
            if (asyncDispatch) return (async () => {
                for (const handler of listeners.get(name) || []) await handler();
            })();
            for (const handler of listeners.get(name) || []) handler();
        },
    };
}

function memoryStorage() {
    const values = new Map();
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
    };
}

test('startup endpoint labels never retain query strings or user-specific paths', () => {
    const locationRef = { origin: 'https://example.test' };
    assert.equal(safeStartupEndpoint('/api/settings/get?token=secret', locationRef), '/api/settings/get');
    assert.equal(safeStartupEndpoint('/api/chats/get/private-chat.jsonl?key=secret', locationRef), '/api/…');
    assert.equal(safeStartupEndpoint('/characters/Alice.png', locationRef), '/characters/…');
});

test('records official startup markers, slow requests, and the 30 second boundary', () => {
    const eventSource = emitter();
    const originalEmit = eventSource.emit;
    const eventTypes = {
        SETTINGS_LOADED: 'settings',
        APP_INITIALIZED: 'initialized',
        APP_READY: 'ready',
    };
    const storage = memoryStorage();
    let elapsed = 1200;
    const diagnostics = new StartupDiagnostics({
        eventSource,
        eventTypes,
        documentRef: { body: {}, querySelector: () => null },
        locationRef: { origin: 'https://example.test' },
        storage,
        performanceRef: { now: () => elapsed },
        PerformanceObserverRef: null,
        MutationObserverRef: null,
        setTimer: () => 1,
        clearTimer() {},
        now: () => 1000,
    });

    diagnostics.start();
    elapsed = 8000;
    eventSource.emit('settings');
    diagnostics.noteRequest({
        input: '/api/chats/get/private.jsonl?token=secret',
        method: 'POST',
        durationMs: 2200,
        status: 200,
    });
    diagnostics.noteRequest({
        input: '/api/settings/get',
        method: 'POST',
        durationMs: 320,
        status: 200,
        responseBytes: 6660000,
        contentEncoding: 'br',
        initiator: 'at QuickReply.init (extensions/quick-reply/index.js:1:1)',
    });
    elapsed = 31000;
    eventSource.emit('initialized');
    elapsed = 32100;
    eventSource.emit('ready');
    assert.equal(eventSource.emit, originalEmit, 'restore the native emitter when startup completes');

    const report = diagnostics.getReport();
    assert.deepEqual(Object.fromEntries(['PLUGIN_ACTIVATED', 'SETTINGS_LOADED', 'APP_INITIALIZED', 'APP_READY']
        .map(name => [name, report.markers[name]])), {
        PLUGIN_ACTIVATED: 1200,
        SETTINGS_LOADED: 8000,
        APP_INITIALIZED: 31000,
        APP_READY: 32100,
    });
    assert.equal(report.slow, true);
    assert.deepEqual(report.slowRequests, [{
        endpoint: '/api/…', method: 'POST', durationMs: 2200, status: 200, failed: false,
    }]);
    assert.deepEqual(report.requestStats['/api/settings/get'], {
        count: 1,
        slowCount: 0,
        totalDurationMs: 320,
        maxDurationMs: 320,
        responseBytes: 6660000,
        sizedResponses: 1,
        timedResponses: 0,
        encodedBodyBytes: 0,
        decodedBodyBytes: 0,
        networkWaitMs: 0,
        downloadMs: 0,
        resourceDurationMs: 0,
        encodings: { br: 1 },
    });
    assert.equal(JSON.stringify(report).includes('secret'), false);
});

test('keeps the slowest requests and exposes timing coverage without reading bodies', () => {
    const diagnostics = new StartupDiagnostics({
        eventSource: emitter(),
        eventTypes: {},
        documentRef: { body: {}, querySelector: () => null },
        locationRef: { origin: 'https://example.test' },
        storage: memoryStorage(),
        performanceRef: {
            now: () => 1000,
            getEntriesByType: () => [{
                type: 'reload',
                startTime: 0,
                fetchStart: 1,
                requestStart: 2,
                responseStart: 30,
                responseEnd: 80,
                domContentLoadedEventEnd: 120,
                loadEventEnd: 180,
                transferSize: 200,
                encodedBodySize: 100,
                decodedBodySize: 300,
            }],
            getEntriesByName: () => [{
                startTime: 10,
                requestStart: 20,
                responseStart: 70,
                responseEnd: 170,
                transferSize: 600,
                encodedBodySize: 500,
                decodedBodySize: 900,
            }],
        },
        PerformanceObserverRef: null,
        MutationObserverRef: null,
        setTimer: () => 1,
        clearTimer() {},
        now: () => 1000,
    });
    diagnostics.start();
    diagnostics.noteRequest({
        input: '/api/settings/get',
        durationMs: 1800,
        status: 200,
        resourceTiming: diagnostics.getResourceTiming('/api/settings/get'),
    });
    diagnostics.noteRequest({ input: '/api/settings/get', durationMs: 4200, status: 200 });
    const report = diagnostics.getReport();
    assert.equal(report.navigationTiming.decodedBodySize, 300);
    assert.equal(report.coverage.resourceTiming, 'available');
    assert.equal(report.coverage.jsonParse, 'not-observed');
    assert.equal(report.slowRequests[0].durationMs, 4200);
    assert.equal(report.requestStats['/api/settings/get'].decodedBodyBytes, 900);
    assert.equal(report.longTaskSupport, 'unsupported');
});

test('counts completed settings transfers before and after activation without confusing headers with body timing', () => {
    const entries = [{ startTime: 10, responseEnd: 20000, decodedBodySize: 57000000 }];
    const diagnostics = new StartupDiagnostics({
        eventTypes: {}, storage: memoryStorage(),
        documentRef: { querySelector: () => null },
        locationRef: { origin: 'https://example.test' },
        performanceRef: { now: () => 24000, getEntriesByName: () => entries },
        PerformanceObserverRef: null, MutationObserverRef: null,
        setTimer: () => 1, clearTimer() {},
    });
    diagnostics.start();
    diagnostics.noteRequest({ input: '/api/settings/get', durationMs: 3000, status: 200 });
    entries.push({ startTime: 25000, responseEnd: 50000, decodedBodySize: 57000000 });
    entries.push({ startTime: 51000, responseEnd: 0 });
    diagnostics.finish();
    const report = diagnostics.getReport();
    assert.equal(report.requestStats['/api/settings/get'].count, 1);
    assert.equal(report.requestStats['/api/settings/get'].timedResponses, 0);
    assert.equal(report.coverage.settingsResourceCount, 2);
    assert.equal(report.coverage.settingsResourcesBeforePlugin, 1);
    assert.equal(report.settingsResources[1].responseEnd, 50000);
    assert.equal(report.slowRequests[0].timing, undefined);
    assert.equal(report.coverage.settingsRequestCountLowerBound, 2);
    assert.match(startupSummary(report), /设置请求至少 2次/);
});

test('counts an early settings read plus a later fetch even when resource timing retains only the early read', () => {
    const diagnostics = new StartupDiagnostics({
        eventTypes: {}, storage: memoryStorage(),
        documentRef: { querySelector: () => null },
        locationRef: { origin: 'https://example.test' },
        performanceRef: {
            now: () => 38000,
            getEntriesByName: () => [{ startTime: 18000, responseEnd: 32000 }],
        },
        PerformanceObserverRef: null, MutationObserverRef: null,
        setTimer: () => 1, clearTimer() {},
    });
    diagnostics.start();
    diagnostics.noteRequest({ input: '/api/settings/get', durationMs: 3000, status: 200 });
    diagnostics.finish();
    const report = diagnostics.getReport();
    assert.equal(report.coverage.settingsResourceCount, 1);
    assert.equal(report.requestStats['/api/settings/get'].count, 1);
    assert.equal(report.coverage.settingsRequestCountLowerBound, 2);
    assert.match(startupSummary(report), /设置请求至少 2次/);
});

test('does not claim Long Task support when WebKit lists only other entry types', () => {
    class Observer {
        static supportedEntryTypes = ['resource', 'navigation'];
        constructor() { assert.fail('unsupported observer must not be constructed'); }
    }
    const diagnostics = new StartupDiagnostics({
        eventTypes: {}, documentRef: { querySelector: () => null },
        PerformanceObserverRef: Observer, MutationObserverRef: null,
        setTimer: () => 1, clearTimer() {},
    });
    diagnostics.start();
    assert.equal(diagnostics.getReport().longTaskSupport, 'unsupported');
});

test('the next startup in a tab compares the first read by start time without retaining names or URLs', t => {
    const previous = globalThis.sessionStorage;
    globalThis.sessionStorage = memoryStorage();
    t.after(() => { if (previous === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = previous; });
    const origin = 'https://example.test';
    function run() {
        const diag = new StartupDiagnostics({ performanceRef: { now: () => 500 }, storage: memoryStorage(), locationRef: { origin } });
        diag.start();
        diag.readCallers.push([101, 'PRIVATE']);
        diag.recordTransfers([100, 20].map(startTime => ({
            name: origin + '/api/settings/get?token=PRIVATE', startTime, responseStart: startTime + 10,
            responseEnd: startTime + 60, encodedBodySize: 40, transferSize: 340,
        })));
        diag.finish();
        return diag;
    }
    assert.equal(run().previous, null);
    const second = run();
    const [readyMs, count, bytes, first] = JSON.parse(second.previous);
    assert.deepEqual([readyMs, count, bytes, first.startTime], [500, 2, 80, 20]);
    assert.doesNotMatch(second.previous + JSON.stringify(second.getReport()), /PRIVATE|example.test/);
});

test('separates remaining activation, awaited settings subscribers, and native welcome work', async () => {
    const eventSource = emitter(true);
    const originalEmit = eventSource.emit;
    let elapsed = 40000;
    let releaseSettings;
    const diagnostics = new StartupDiagnostics({
        eventSource,
        eventTypes: { EXTENSION_SETTINGS_LOADED: 'extensions', SETTINGS_LOADED: 'settings', APP_READY: 'ready' },
        documentRef: { querySelector: () => null }, storage: memoryStorage(),
        performanceRef: { now: () => elapsed },
        PerformanceObserverRef: null, MutationObserverRef: null,
        setTimer: () => 1, clearTimer() {},
    });
    diagnostics.start();
    // This late subscriber would be missed by an ordinary end-marker listener.
    eventSource.on('extensions', () => new Promise(resolve => { releaseSettings = resolve; }));
    elapsed = 65000;
    const pending = eventSource.emit('extensions', { secret: 'must not be recorded' });
    assert.equal(diagnostics.getReport().markers.EXTENSION_SETTINGS_LOADED_DISPATCH_START, 65000);
    assert.equal(diagnostics.getReport().markers.EXTENSION_SETTINGS_LOADED_DISPATCH_END, undefined);
    elapsed = 125000;
    releaseSettings();
    await pending;
    elapsed = 125850;
    await eventSource.emit('settings');
    elapsed = 128100;
    // Includes awaited ready subscribers even when registered after diagnostics.
    const wrappedEmit = eventSource.emit;
    eventSource.emit = function (name, ...args) { return wrappedEmit.call(this, name, ...args); };
    const laterWrapper = eventSource.emit;
    eventSource.on('ready', async () => { elapsed = 136540; });
    await eventSource.emit('ready');
    const report = diagnostics.getReport();
    assert.equal(report.durations.pluginToExtensionSettingsMs, 25000);
    assert.equal(report.durations.extensionSettingsListenersMs, 60000);
    assert.equal(report.durations.extensionSettingsToSettingsMs, 850);
    assert.equal(report.durations.appReadyListenersMs, 8440);
    assert.equal(diagnostics.completed, true);
    assert.equal(eventSource.emit, laterWrapper, 'must not replace a later wrapper');
    assert.equal(JSON.stringify(report).includes('must not be recorded'), false);
    diagnostics.stop();
    assert.equal(eventSource.emit, laterWrapper);
    assert.notEqual(laterWrapper, originalEmit);
});

test('phase observation preserves return identity, arguments, receiver and rejection; restores on stop', async () => {
    const eventSource = emitter();
    const error = new Error('failed');
    const rejection = Promise.reject(error);
    const payload = {};
    eventSource.emit = function (name, arg) {
        assert.equal(this, eventSource);
        assert.equal(name, 'extensions');
        assert.equal(arg, payload);
        return rejection;
    };
    const originalEmit = eventSource.emit;
    const diagnostics = new StartupDiagnostics({
        eventSource, eventTypes: { EXTENSION_SETTINGS_LOADED: 'extensions' },
        documentRef: { querySelector: () => null }, storage: memoryStorage(),
        PerformanceObserverRef: null, MutationObserverRef: null,
        setTimer: () => 1, clearTimer() {},
    });
    diagnostics.start();
    const result = eventSource.emit('extensions', payload);
    assert.equal(result, rejection);
    await assert.rejects(result, value => value === error);
    assert.equal(typeof diagnostics.getReport().markers.EXTENSION_SETTINGS_LOADED_DISPATCH_FAILED, 'number');
    assert.equal(diagnostics.getReport().markers.EXTENSION_SETTINGS_LOADED_DISPATCH_END, undefined);
    diagnostics.stop();
    assert.equal(eventSource.emit, originalEmit);
});

test('finishing diagnostics replaces a queued partial write with the final snapshot', () => {
    const writes = [];
    const timers = new Map();
    const diagnostics = new StartupDiagnostics({
        storage: { setItem: (key, value) => writes.push(JSON.parse(value)) },
        eventTypes: {}, documentRef: { querySelector: () => null },
        PerformanceObserverRef: null, MutationObserverRef: null,
        setTimer(callback) { timers.set(1, callback); return 1; },
        clearTimer(handle) { timers.delete(handle); },
    });
    diagnostics.start();
    assert.equal(timers.size, 1);
    diagnostics.finish();
    assert.equal(timers.size, 0);
    assert.equal(writes.length, 1);
    assert.ok(Number.isFinite(writes[0].markers.APP_READY));
});

test('captures completed same-origin transfers before activation and at ready without retaining URLs', () => {
    const origin = 'https://host.test';
    const entry = (path, startTime, responseEnd) => ({ name: origin + path, startTime, responseEnd,
        requestStart: startTime + 2, responseStart: startTime + 12, transferSize: 40, encodedBodySize: 30, decodedBodySize: 100 });
    const early = [{ ...entry('/api/settings/get?key=secret', 1, 50), contentEncoding: 'BR',
        serverTiming: [{ name: 'app', duration: 6, description: 'secret' },
            { name: 'cloudmoon-secret' }, { name: 'cloudmoon-br-reuse', description: 'secret' }] }, entry('/api/extensions/discover', 60, 90),
        entry('/scripts/extensions/third-party/secret/manifest.json', 91, 140), entry('/scripts/extensions/a/manifest.json', 92, 123)];
    let disconnected = 0;
    class Observer {
        static supportedEntryTypes = ['resource'];
        observe() {}
        takeRecords() { return [entry('/api/characters/all', 170, 220), entry('/api/characters/all', 230, 250),
            { ...entry('/api/settings/save', 260, 290), serverTiming: [{ name: 'app', duration: 5, description: 'secret' }] },
            { ...entry('/api/settings/get', 1, 45), name: 'https://other.test/api/settings/get' }]; }
        disconnect() { disconnected++; }
    }
    const diag = new StartupDiagnostics({ performanceRef: { now: () => 300, getEntriesByType: type => type === 'resource' ? early : [] },
        locationRef: { origin }, PerformanceObserverRef: Observer, storage: memoryStorage() });
    diag.start();
    diag.noteRequest({ input: '/api/settings/save', initiator: 'native-script' });
    diag.finish();
    const { transfers, durations, requestStats } = diag.getReport();
    assert.equal(disconnected, 1);
    assert.equal(transfers['/api/settings/get'].count, 1);
    assert.equal(diag.getReport().settingsResources[0].mode, 'cloudmoon-br-reuse');
    assert.deepEqual(settingsTransferLines(transfers['/api/settings/get']), [
        '设置响应 · 传输正文 30 B · 解压后 100 B · 传输占比 30.0%',
        '设置请求 · 响应编码 br · 等待首字节 0.01 秒 · 下载 0.04 秒 · 服务端报告 0.01 秒',
    ]);
    assert.equal(transfers['/api/settings/save'].slowest.serverReportedMs, 5);
    assert.equal(requestStats['/api/settings/save'].sources['native-script'], 1);
    assert.deepEqual(transfers['/api/characters/all'].slowest, { totalMs: 50, waitMs: 10, downloadMs: 38, serverReportedMs: null });
    assert.equal(transfers['/api/characters/all'].decodedBodySize, 200);
    assert.equal(transfers['/api/characters/all'].repeatedEndpoint, true);
    assert.equal(durations.settingsEndToDiscoveryMs, 10);
    assert.equal(durations.manifestWindowMs, 49);
    assert.equal(durations.manifestEndToExtensionsLoadedMs, null);
    assert.doesNotMatch(JSON.stringify(diag.getReport()), /secret|other.test/);
});

test('optional preset measurements stay numeric, bounded, getter-free and tolerate missing managers', async () => {
    const { settingsFootprint } = await import('../modules/settings-footprint.js');
    let reads = 0;
    const extensions = { apiKey: 'secret', fixture: { get name() { reads++; }, text: 'secret'.repeat(20000) } };
    const script = { settings: { extension_settings: extensions, small: 1 } };
    const host = { getContext: () => ({ getPresetManager: id => id === 'openai' && ({
        getPresetList: () => ({ presets: [{ name: 'secret' }, { prompts: ['字'.repeat(50000)] }] }),
    }) }) };
    const result = await settingsFootprint(script, extensions, host);
    assert.equal(reads, 0);
    assert.equal(result.presets.openai.largest[0].index, 1);
    assert.ok(result.presets.openai.estimatedBytes >= 150000);
    assert.equal(result.extensions.count, 1);
    assert.equal(result.settingsWithoutExtensions.count, 1);
    assert.doesNotMatch(JSON.stringify(result), /fixture|secret|apiKey/);
    assert.equal((await settingsFootprint(null, null, {})).presets.openai, null);
});

test('settings transfer separates totals from the slowest request and omits unavailable metrics', () => {
    assert.deepEqual(settingsTransferLines(), []);
    assert.deepEqual(settingsTransferLines({ count: 1, encodedBodySize: 0, decodedBodySize: 0 }), []);
    assert.deepEqual(settingsTransferLines({ count: 2, encodedBodySize: null, decodedBodySize: 3000,
        slowest: { waitMs: null, downloadMs: 0, serverReportedMs: 120 } }), [
        '设置响应合计 2 次 · 解压后 3.0 KB', '最慢一次 · 下载 0.00 秒 · 服务端报告 0.12 秒',
    ]);
});
