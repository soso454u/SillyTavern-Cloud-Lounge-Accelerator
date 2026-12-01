import test from 'node:test';
import assert from 'node:assert/strict';
import { PerformanceDiagnostics } from '../modules/performance-diagnostics.js';

function fixture() {
    let now = 0, timerId = 0, heap = 100;
    const timers = new Map();
    const observers = [];
    const documentListeners = new Map();
    const windowListeners = new Map();
    class Observer {
        static supportedEntryTypes = ['longtask', 'long-animation-frame'];
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe({ type }) { this.type = type; }
        takeRecords() { return []; }
        disconnect() { this.disconnected = true; }
    }
    const windowRef = {
        document: {
            getElementById: () => null,
            addEventListener(type, listener) { documentListeners.set(type, listener); },
            removeEventListener(type) { documentListeners.delete(type); },
        },
        addEventListener(type, listener) { windowListeners.set(type, listener); },
        removeEventListener(type) { windowListeners.delete(type); },
        location: { origin: 'https://tavern.example' },
        performance: { now: () => now, memory: { get usedJSHeapSize() { return heap; }, totalJSHeapSize: 200, jsHeapSizeLimit: 1000 } },
        PerformanceObserver: Observer,
        setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
        requestAnimationFrame(callback) { return ++timerId; },
        cancelAnimationFrame() {},
    };
    return {
        windowRef, timers, observers, documentListeners, windowListeners,
        advance(value) { now = value; },
        setHeap(value) { heap = value; },
        runTimer(delay) {
            const [id, timer] = [...timers].find(([, item]) => item.delay === delay) || [];
            assert.ok(timer, `expected timer with ${delay}ms delay`);
            timers.delete(id);
            timer.callback();
        },
    };
}

test('data timing capture is opt-in, bounded and excludes URLs, names and credentials', () => {
    const env = fixture();
    let state = 'before';
    const diagnostics = new PerformanceDiagnostics(env.windowRef, { getLifecycleDiagnostics: () => ({ state }) });
    assert.equal(env.observers.length, 0);
    diagnostics.start();
    diagnostics.readEntries(diagnostics.session, 'resource', Array.from({ length: 40 }, (_, index) => ({
        name: `https://tavern.example/api/characters/all?secret=private-${index}`,
        startTime: index + 1, duration: 12, fetchStart: index + 1, responseStart: index + 8, responseEnd: index + 13,
        encodedBodySize: 123, decodedBodySize: 456,
    })));
    state = 'after';
    const report = diagnostics.stop();
    assert.equal(report.dataRequestTimings.length, 32);
    assert.equal(report.dataRequestTimings[0].operation, 'character-list');
    assert.equal(report.dataRequestTimings[0].encodedBytes, 123);
    assert.deepEqual(report.resourceLifecycle.start, { state: 'before' });
    assert.deepEqual(report.resourceLifecycle.end, { state: 'after' });
    assert.doesNotMatch(JSON.stringify(report), /private-|secret=|tavern\.example/);
    assert.equal(env.documentListeners.size, 0);
    assert.equal(env.timers.size, 0);
});

test('character capture uses native milestones and bounded file metadata without retaining payloads', () => {
    const env = fixture();
    const handlers = new Map();
    const eventSource = {
        on(name, callback) { handlers.set(name, callback); },
        removeListener(name) { handlers.delete(name); },
    };
    const diagnostics = new PerformanceDiagnostics(env.windowRef, { eventSource, eventTypes: {
        CHARACTER_PAGE_LOADED: 'page', CHARACTER_EDITOR_OPENED: 'editor', CHARACTER_RENAMED: 'rename',
    } });
    assert.equal(handlers.size, 0);
    diagnostics.start();
    const oldSession = diagnostics.session;
    const onEditor = handlers.get('editor');
    const file = { name: 'PRIVATE-CARD.png', size: 1024, arrayBuffer() { assert.fail('must not read files'); } };
    const files = Array.from({ length: 200 }, () => file);
    env.documentListeners.get('change')({ target: { id: 'character_replace_file', files }, timeStamp: 0 });
    const selection = oldSession.characterOperations[0];
    assert.deepEqual(selection, {
        stage: 'replace-files-selected', atMs: 0, files: 200, inspected: 128, capped: true,
        inspectedBytes: 128 * 1024, formats: { png: 128, json: 0, other: 0 },
    });
    env.advance(15);
    handlers.get('page')({ private: 'PRIVATE-CHARACTER' });
    assert.deepEqual(oldSession.characterOperations.at(-1), { stage: 'list-dom-ready', atMs: 15 });
    env.documentListeners.get('change')({ target: { id: 'char-management-dropdown', selectedOptions: [{ id: 'replace_update' }] }, timeStamp: 15 });
    assert.equal(oldSession.characterOperations.at(-1).stage, 'replace-intent');
    for (let index = 0; index < 40; index++) handlers.get('rename')({ name: 'PRIVATE-CHARACTER' });
    const report = diagnostics.stop();
    assert.equal(report.characterOperations.length, 32);
    assert.equal(report.dropped.characterOperations, 11);
    assert.equal(handlers.size, 0);
    assert.equal(env.documentListeners.size, 0);
    assert.equal(env.timers.size, 0);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
    diagnostics.start();
    onEditor(0);
    assert.equal(diagnostics.session.characterOperations.length, 0, 'old emitter callbacks cannot enter a new capture');
    assert.equal(oldSession.characterOperations.length, 32);
    diagnostics.stop();
});

test('character resource phases remain separate from CPU and server claims', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    diagnostics.start();
    diagnostics.readEntries(diagnostics.session, 'resource', [{
        name: 'https://tavern.example/api/characters/import?private=true', startTime: 1,
        duration: 99, fetchStart: 1, domainLookupStart: 2, domainLookupEnd: 4,
        connectStart: 4, connectEnd: 8, requestStart: 9, responseStart: 80, responseEnd: 100,
    }, {
        name: 'https://tavern.example/api/characters/duplicate', startTime: 101, duration: 4,
        requestStart: 0, responseStart: 0, responseEnd: 105,
    }]);
    const report = diagnostics.stop();
    const [imported, duplicated] = report.dataRequestTimings;
    assert.equal(imported.dnsMs, 2);
    assert.equal(imported.connectMs, 4);
    assert.equal(imported.requestToFirstByteMs, 71);
    assert.equal(imported.receiveMs, 20);
    assert.equal(imported.endAtMs, 100);
    assert.equal(duplicated.operation, 'character-duplicate');
    assert.equal(duplicated.requestToFirstByteMs, null);
    assert.equal(duplicated.dnsMs, null);
    assert.equal(report.characterTimingCoverage.jsonParse, 'not-measured');
    assert.equal(report.characterOperations.length, 0, 'resource arrival must not invent native event correlations');
    assert.doesNotMatch(JSON.stringify(report), /private=true/);
});

test('manual capture records history loading and native swipe milestones without message data', () => {
    const env = fixture();
    const handlers = new Map();
    const eventTypes = Object.fromEntries(['MORE_MESSAGES_LOADED', 'MESSAGE_SWIPED', 'CHAT_CHANGED'].map(name => [name, name]));
    const eventSource = {
        on: (name, callback) => handlers.set(name, callback),
        removeListener: name => handlers.delete(name),
    };
    const frames = new Map();
    let frame = 0;
    env.windowRef.requestAnimationFrame = callback => { frames.set(++frame, callback); return frame; };
    env.windowRef.cancelAnimationFrame = id => frames.delete(id);
    const runFrames = () => {
        const batch = [...frames.values()];
        frames.clear();
        for (const callback of batch) callback();
    };
    const diagnostics = new PerformanceDiagnostics(env.windowRef, { eventSource, eventTypes });
    assert.equal(handlers.size, 0);
    diagnostics.start();
    env.advance(20);
    env.documentListeners.get('click')({ target: { closest: selector => selector === '#show_more_messages' }, timeStamp: 20 });
    env.advance(40);
    handlers.get('MORE_MESSAGES_LOADED')();
    env.advance(50);
    handlers.get('MESSAGE_SWIPED')('private-message-id');
    env.advance(55);
    runFrames();
    env.advance(65);
    runFrames();
    const report = diagnostics.stop();
    assert.deepEqual(report.interactions, [
        { operation: 'history-loaded', atMs: 20, domUpdateMs: 20, nextFrameMs: 45 },
        { operation: 'message-swiped', atMs: 50, domUpdateMs: undefined, nextFrameMs: 15 },
    ]);
    assert.doesNotMatch(JSON.stringify(report), /private-message-id/);
    assert.equal(handlers.size + frames.size + env.timers.size, 0);
});

test('long-frame diagnostics include safe function and code-offset attribution without source URLs', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    diagnostics.start(() => {});
    const current = diagnostics.session;
    diagnostics.readEntries(current, 'long-animation-frame', [{
        startTime: 10, duration: 3500, blockingDuration: 3450,
        renderStart: 11, styleAndLayoutStart: 12,
        scripts: [{
            sourceURL: 'https://tavern.example/scripts/utils.js?user=private',
            sourceFunctionName: 'resetScrollHeight', invoker: 'setTimeout', invokerType: 'user-callback',
            sourceCharPosition: 12345, duration: 3400, forcedStyleAndLayoutDuration: 3000,
        }, {
            sourceURL: 'https://tavern.example/scripts/extensions/third-party/private/index.js',
            sourceFunctionName: 'privateName', invoker: 'privateInvoker', sourceCharPosition: 888,
            duration: 75, forcedStyleAndLayoutDuration: 50,
        }],
    }]);
    const script = current['long-animation-frame'][0].scripts[0];
    assert.deepEqual(script, {
        category: 'native-utilities', functionName: 'resetScrollHeight', invoker: 'setTimeout',
        invokerType: 'user-callback', sourceOffset: 12345, durationMs: 3400, forcedStyleAndLayoutMs: 3000,
    });
    assert.doesNotMatch(JSON.stringify(current['long-animation-frame']), /private|user=/);
    diagnostics.stop();
});

test('long-task attribution exports only coarse frame metadata, never frame URLs or names', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    diagnostics.start(() => {});
    diagnostics.readEntries(diagnostics.session, 'longtask', [{
        startTime: 3, duration: 100,
        attribution: [{
            containerType: 'iframe', containerId: 'private-id', containerName: 'private-name',
            containerSrc: 'https://other.example/private?token=secret',
        }],
    }]);
    const summary = diagnostics.session.longtask[0];
    assert.deepEqual(summary.attribution, [{
        containerType: 'iframe', containerOrigin: 'cross-origin',
        containerIdPresent: true, containerNamePresent: true,
    }]);
    assert.doesNotMatch(JSON.stringify(summary), /private|secret|other\.example/);
    diagnostics.stop();
});

test('opt-in capture samples only numeric heap stages and clears its sample timer on stop', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    const pageSamples = [];
    diagnostics.start(() => {}, { onSample: ({ stage }) => pageSamples.push(stage) });
    assert.equal(env.timers.size, 2, 'page sampling adds no timer');
    env.setHeap(250);
    env.advance(10000);
    env.runTimer(10000);
    env.advance(20000);
    env.runTimer(10000);
    assert.equal(env.timers.size, 1, 'the capture deadline also serves as the last sample');
    env.setHeap(500);
    env.advance(25000);
    const report = diagnostics.stop();
    assert.deepEqual(pageSamples, ['start', '10s', '20s', 'end']);
    assert.deepEqual(report.heapStages.map(({ stage, usedBytes }) => [stage, usedBytes]), [
        ['start', 100], ['10s', 250], ['20s', 250], ['end', 500],
    ]);
    assert.equal(report.schema, 2);
    assert.equal(report.heapCoverage.includes('no forced GC'), true);
    assert.equal([...env.timers.values()].some(timer => timer.delay === 10000), false);
    assert.equal(env.observers.every(observer => observer.disconnected), true);
});

test('generation diagnostics keep the native render event after unlock and distinguish dry-run stages', () => {
    const env = fixture();
    const handlers = new Map();
    const eventSource = {
        on(name, callback) { handlers.set(name, callback); },
        removeListener(name, callback) { if (handlers.get(name) === callback) handlers.delete(name); },
    };
    const eventTypes = Object.fromEntries([
        'GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'MESSAGE_DELETED', 'WORLDINFO_ENTRIES_LOADED', 'WORLDINFO_SCAN_DONE',
        'GENERATE_BEFORE_COMBINE_PROMPTS', 'GENERATE_AFTER_COMBINE_PROMPTS',
        'CHAT_COMPLETION_PROMPT_READY', 'GENERATE_AFTER_DATA', 'STREAM_TOKEN_RECEIVED',
        'CHARACTER_MESSAGE_RENDERED', 'GENERATION_ENDED', 'GENERATION_STOPPED',
    ].map(name => [name, name]));
    const diagnostics = new PerformanceDiagnostics(env.windowRef, { eventSource, eventTypes });
    diagnostics.start(() => {});
    handlers.get('GENERATION_STARTED')('regenerate');
    handlers.get('MESSAGE_DELETED')();
    handlers.get('GENERATE_BEFORE_COMBINE_PROMPTS')();
    handlers.get('GENERATE_AFTER_COMBINE_PROMPTS')();
    handlers.get('CHAT_COMPLETION_PROMPT_READY')();
    handlers.get('GENERATE_AFTER_DATA')();
    handlers.get('STREAM_TOKEN_RECEIVED')();
    handlers.get('GENERATION_ENDED')();
    handlers.get('CHARACTER_MESSAGE_RENDERED')(12, 'first_message');
    handlers.get('CHARACTER_MESSAGE_RENDERED')(13, 'regenerate');
    handlers.get('GENERATION_STARTED')('normal', {}, true);
    handlers.get('GENERATION_AFTER_COMMANDS')('normal', {}, true);
    handlers.get('WORLDINFO_ENTRIES_LOADED')();
    handlers.get('WORLDINFO_SCAN_DONE')();
    handlers.get('WORLDINFO_SCAN_DONE')();
    handlers.get('GENERATE_AFTER_DATA')({}, true);
    handlers.get('STREAM_TOKEN_RECEIVED')();
    const report = diagnostics.stop();
    assert.deepEqual(report.generations.map(({ type, dryRun }) => [type, dryRun]), [['regenerate', false], ['normal', true]]);
    assert.deepEqual(report.generations[0].stages.map(item => item.stage), [
        'generation-started', 'old-message-removed', 'prompt-combine-start',
        'prompt-combine-end', 'prompt-ready', 'generation-data-ready', 'first-token',
        'generation-ended', 'message-rendered',
    ]);
    assert.deepEqual(report.generations[1].stages.map(item => item.stage), [
        'generation-started', 'commands-complete', 'world-entries-loaded', 'first-world-scan-pass-complete',
        'generation-data-ready', 'dry-run-complete',
    ]);
    assert.equal(handlers.size, 0);
});

test('a regenerate click and a rejection before generation start remain visible in the same capture', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    diagnostics.start();
    env.advance(20);
    env.documentListeners.get('click')({ timeStamp: 20, target: { closest: selector => selector === '#option_regenerate' } });
    env.advance(673);
    const reason = new Error('private response text');
    reason.stack = [
        'Error: private response text',
        '    at privateName (https://tavern.example/script.js?token=secret:4277:19)',
        'privateAsync@https://tavern.example/scripts/PromptManager.js:872:22',
        '    at https://tavern.example/scripts/extensions/third-party/private-extension/main.js:12:13',
        '    at https://other.example/private-handler.js:101:102',
        '    at https://tavern.example/scripts/utils.js:99:21',
    ].join('\n');
    const rejection = { timeStamp: 673, reason, preventDefault: () => assert.fail('rejection must remain visible to the browser') };
    env.windowListeners.get('unhandledrejection')(rejection);
    const report = diagnostics.stop();
    assert.ok(Number.isFinite(Date.parse(report.startedAt)));
    assert.deepEqual(report.generations, []);
    assert.deepEqual(report.interactions, [{ operation: 'regenerate-click', atMs: 20 }]);
    assert.deepEqual(report.unhandledRejections, [{
        atMs: 673, name: 'Error', frames: [
            { category: 'native-core', line: 4277, column: 19 },
            { category: 'native-prompt-manager', line: 872, column: 22 },
            { category: 'third-party-extension' },
            { category: 'external' },
        ],
    }]);
    assert.doesNotMatch(JSON.stringify(report), /private|token=|secret|https?:/);
    assert.equal(env.windowListeners.size, 0);
    assert.equal(env.documentListeners.size, 0);
});

test('resource timing capture stores only bounded numeric timings, not request URLs', () => {
    const env = fixture();
    const diagnostics = new PerformanceDiagnostics(env.windowRef);
    diagnostics.start(() => {});
    diagnostics.readEntries(diagnostics.session, 'resource', [{
        name: 'https://tavern.example/api/backends/chat-completions/generate?token=private',
        startTime: 10, requestStart: 11, responseStart: 40, responseEnd: 100, duration: 90,
    }, {
        name: 'https://tavern.example/api/worldinfo/get?token=private',
        startTime: 20, fetchStart: 20, responseStart: 22, responseEnd: 25, duration: 5,
    }, {
        name: 'https://other.example/api/backends/chat-completions/generate',
        startTime: 20, requestStart: 21, responseStart: 22, responseEnd: 25, duration: 5,
    }, {
        name: 'https://tavern.example/api/settings/get?token=private',
        startTime: 20, requestStart: 21, responseStart: 22, responseEnd: 25, duration: 5,
    }]);
    const report = diagnostics.stop();
    assert.deepEqual(report.generationRequestTimings, [{
        startAtMs: 10, requestAtMs: 11, firstByteAtMs: 40, endAtMs: 100, durationMs: 90,
    }]);
    assert.deepEqual(report.worldBookResourceTimings, [{ atMs: 20, totalMs: 5, fetchToFirstByteMs: 2, receiveMs: 3 }]);
    assert.doesNotMatch(JSON.stringify(report), /private|token=|api\/backends|api\/worldinfo|other\.example/);
});
