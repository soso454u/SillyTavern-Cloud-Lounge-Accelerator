import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { StartupOptimizer } from '../modules/startup-optimizer.js';

test('joins simultaneous reads only, returns fresh results and never masks a later failure', async () => {
    const optimizer = new StartupOptimizer({});
    let calls = 0;
    const read = () => optimizer.fetchReusable(async () => {
        if (++calls === 3) throw Error('offline');
        return Response.json([{ version: calls }]);
    }, '/scripts/extensions/regex/editor.html', {}, '', 'same');
    const [a, b] = await Promise.all([read(), read()]);
    assert.notEqual(a, b);
    assert.deepEqual(await a.json(), await b.json());
    assert.equal(calls, 1);
    assert.deepEqual(await (await read()).json(), [{ version: 2 }]);
    await assert.rejects(read(), /offline/);
    assert.equal(optimizer.entries.size, 0);
});

test('passes user libraries, settings and full chats through without cloning or retaining them', async t => {
    const originals = { window: globalThis.window, location: globalThis.location, document: globalThis.document };
    let clones = 0;
    let calls = 0;
    const response = { ok: true, clone() { clones += 1; return this; } };
    globalThis.location = { href: 'https://example.test/' };
    globalThis.document = { body: { classList: { remove() {} } } };
    globalThis.window = {
        fetch: async () => { calls += 1; return response; },
        addEventListener() {}, removeEventListener() {},
    };
    t.after(() => {
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });
    const optimizer = new StartupOptimizer({ eventSource: { on() {}, removeListener() {} }, eventTypes: {} });
    optimizer.start();
    for (const path of ['/api/characters/all', '/api/avatars/get', '/api/backgrounds/all',
        '/api/settings/get', '/api/chats/get', '/api/chats/group/get']) {
        assert.equal(await window.fetch(path, { method: 'POST', body: '{}' }), response);
    }
    assert.equal(calls, 6);
    assert.equal(clones, 0);
    assert.equal(optimizer.entries.size, 0);
    optimizer.stop();
});

test('startup events and reconnect never hide the loader or recover / clear a chat', async t => {
    const originals = { window: globalThis.window, location: globalThis.location, document: globalThis.document };
    const events = new Map();
    const windowEvents = new Map();
    let requests = 0;
    globalThis.location = { href: 'https://example.test/' };
    globalThis.document = {
        querySelector: () => null,
        body: {},
        createElement() { assert.fail('startup must not inject recovery UI'); },
    };
    globalThis.window = {
        fetch: async () => { requests += 1; throw new Error('offline'); },
        addEventListener: (name, handler) => windowEvents.set(name, handler),
        removeEventListener: name => windowEvents.delete(name),
    };
    t.after(() => {
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });
    const eventSource = {
        on(name, handler) { events.set(name, [...(events.get(name) || []), handler]); },
        removeListener(name, handler) { events.set(name, (events.get(name) || []).filter(item => item !== handler)); },
        async emit(name) { for (const handler of events.get(name) || []) await handler(); },
    };
    for (const startupFeatures of [true, false]) {
        const optimizer = new StartupOptimizer({
            eventSource, eventTypes: { SETTINGS_LOADED: 'settings', APP_READY: 'ready' },
        });
        const nativeFetch = window.fetch;
        optimizer.start({ startupFeatures });
        assert.notEqual(window.fetch, nativeFetch);
        await eventSource.emit('settings');
        // APP_READY with a blank chat, then a role switch and reconnection.
        await eventSource.emit('ready');
        assert.equal([...events.values()].flat().length, 0, 'startup releases all of its event subscribers');
        assert.equal(window.fetch, nativeFetch, 'both modes release the coordinator when startup completes');
        if (startupFeatures) {
            optimizer.entries.set('fixture', {});
            optimizer.start({ startupFeatures: false, observeStartup: false });
            assert.equal(window.fetch, nativeFetch, 'disabling page acceleration removes post-startup request overhead');
            assert.equal(optimizer.entries.size, 0);
        }
        await eventSource.emit('chat_changed');
        windowEvents.get('online')?.();
        assert.equal(requests, 0);
        assert.equal(windowEvents.has('online'), false);
        optimizer.stop();
    }
    const source = await readFile(new URL('../modules/startup-optimizer.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /action-loader|welcome-screen|openWelcomeScreen|recoverWelcomeScreen|loader\.hide/);
});

test('never clones or reparses full chat payloads for side-channel metrics', async () => {
    const source = await readFile(new URL('../modules/startup-optimizer.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /observe-chat|onChatPayload|inspectChatResponse/);
    assert.doesNotMatch(source, /cloneResponse\(response\).*inspectChat/s);
});

test('chat read failures stay failures and save requests retain their original payload', async t => {
    const originals = { window: globalThis.window, location: globalThis.location };
    const failure = new Error('network failure');
    const response = {
        ok: false, status: 500,
        clone() { assert.fail('must not clone a failed chat'); },
        json() { assert.fail('must not interpret a failed chat as an empty chat'); },
    };
    const calls = [];
    globalThis.location = { href: 'https://example.test/' };
    globalThis.window = {
        fetch: async (input, init) => {
            calls.push({ input, init });
            if (init.signal) throw failure;
            return response;
        },
    };
    t.after(() => {
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });
    const optimizer = new StartupOptimizer({});
    optimizer.installFetchCoordinator();
    for (const path of ['/api/chats/get', '/api/chats/group/get']) {
        const init = { method: 'POST', body: '{"file_name":"fixture"}' };
        assert.equal(await window.fetch(path, init), response);
        assert.deepEqual(calls.at(-1), { input: path, init });
        await assert.rejects(window.fetch(path, { ...init, signal: new AbortController().signal }), value => value === failure);
    }
    for (const path of ['/api/chats/save', '/api/chats/group/save']) {
        const init = { method: 'POST', body: '{"chat":[{"mes":"fixture"}]}' };
        assert.equal(await window.fetch(path, init), response);
        assert.equal(calls.at(-1).init, init);
        assert.equal(calls.at(-1).init.body, init.body);
    }
    assert.equal(calls.length, 6, 'no recovery reads, automatic saves or retries');
    assert.equal(optimizer.entries.size, 0);
});

test('completed startup diagnostics do not inspect later native fetch responses', async t => {
    const originals = { window: globalThis.window, location: globalThis.location };
    const response = {
        get status() { assert.fail('completed diagnostics must not inspect status'); },
        get headers() { assert.fail('completed diagnostics must not inspect headers'); },
    };
    globalThis.location = { href: 'https://example.test/' };
    globalThis.window = { fetch: async () => response };
    t.after(() => {
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });
    const optimizer = new StartupOptimizer({ diagnostics: {
        started: true, completed: true,
        noteRequest() { assert.fail('completed diagnostics must not record requests'); },
    } });
    optimizer.installFetchCoordinator();
    assert.equal(await window.fetch('/api/settings/get', { method: 'POST', body: '{}' }), response);
    window.fetch = optimizer.nativeFetch;
});

test('character writes do not touch pending static reads', async t => {
    const originalWindow = globalThis.window, originalLocation = globalThis.location;
    globalThis.location = { href: 'https://example.test/' };
    globalThis.window = { fetch: async () => new Response('ok') };
    t.after(() => { globalThis.window = originalWindow; globalThis.location = originalLocation; });
    const optimizer = new StartupOptimizer({});
    t.after(() => optimizer.stop());
    optimizer.start({ observeStartup: false });
    let finish;
    const gate = new Promise(resolve => { finish = resolve; });
    const pending = optimizer.fetchReusable(() => gate, '/test', {}, '', 'fixture');
    assert.equal(optimizer.entries.size, 1);
    await window.fetch('/api/characters/import', { method: 'POST' });
    assert.equal(optimizer.entries.size, 1);
    finish(new Response('ok'));
    assert.equal(await (await pending).text(), 'ok');
    optimizer.stop();
});

test('failed reads release the pending entry and preserve HTTP errors', async () => {
    const optimizer = new StartupOptimizer({});
    const request = 'key';
    let calls = 0;
    const native = async () => { calls++; if (calls === 1) throw new Error('offline'); return new Response('not found', { status: 404 }); };
    await assert.rejects(optimizer.fetchReusable(native, '/test', {}, '', request));
    const response = await optimizer.fetchReusable(native, '/test', {}, '', request);
    assert.equal(response.status, 404);
    assert.equal(optimizer.entries.size, 0);
});

test('coalesces only equivalent same-origin reads and respects cancellation, credentials and imports', async t => {
    const { window, location } = globalThis;
    let count = 0;
    globalThis.location = { href: 'https://example.test/' };
    globalThis.window = { fetch: async () => new Response(String(++count)) };
    const optimizer = new StartupOptimizer({});
    t.after(() => { optimizer.stop(); Object.assign(globalThis, { window, location }); });
    optimizer.start();
    const path = '/scripts/extensions/regex/editor.html';
    const read = (options = {}, url = path) => globalThis.window.fetch(url, { method: 'GET', ...options }).then(r => r.text());
    const controller = new AbortController();
    assert.deepEqual(await Promise.all([read(), read(), read({ credentials: 'omit' }),
        read({ headers: { 'X-CSRF-Token': 'other' } }), read({ signal: controller.signal }),
        read({}, 'https://remote.test' + path), read({}, 'https://remote.test' + path),
        read({}, '/api/extensions/discover'), read({}, '/api/extensions/discover')]), ['1','1','2','3','4','5','6','7','8']);
    assert.equal(optimizer.entries.size, 0);
});

test('broken diagnostic readers cannot turn a native success into failure or mask a failed save', async t => {
    const { window, location } = globalThis;
    const failure = new Error('offline');
    const success = new Response('ok');
    let calls = 0;
    globalThis.location = new URL('https://example.test/');
    globalThis.window = { fetch: async () => { if (calls++) throw failure; return success; } };
    const optimizer = new StartupOptimizer({ diagnostics: {
        started: true, completed: false, noteRequest() { throw new Error('unsupported'); },
    } });
    t.after(() => { optimizer.restoreFetchCoordinator(); Object.assign(globalThis, { window, location }); });
    optimizer.installFetchCoordinator();
    assert.equal(await globalThis.window.fetch('/api/characters/all', { method: 'POST' }), success);
    await assert.rejects(globalThis.window.fetch('/api/settings/save', { method: 'POST' }), error => error === failure);
    assert.equal(calls, 2);
});

test('startup caller categories distinguish recent chats, assistant completion and automatic restoration', async t => {
    const { window, location } = globalThis;
    globalThis.location = new URL('https://example.test/');
    globalThis.window = { fetch: async () => new Response('synthetic') };
    const optimizer = new StartupOptimizer({});
    t.after(() => { optimizer.stop(); Object.assign(globalThis, { window, location }); });
    optimizer.start();
    function getRecentChats() { return globalThis.window.fetch('/api/chats/recent', { method: 'POST' }); }
    function unshallowPermanentAssistant() { return globalThis.window.fetch('/api/characters/get', { method: 'POST' }); }
    function RA_autoloadchat() { return globalThis.window.fetch('/api/characters/get', { method: 'POST' }); }
    await getRecentChats();
    await unshallowPermanentAssistant();
    await RA_autoloadchat();
    const stats = optimizer.getDiagnosticReport().requestStats;
    assert.deepEqual(stats['/api/chats/recent'].sources, { welcome: 1 });
    assert.deepEqual(stats['/api/characters/get'].sources, { assistant: 1, restore: 1 });
    assert.doesNotMatch(JSON.stringify(stats), /unshallowPermanentAssistant|RA_autoloadchat|synthetic/);
});

test('authentication, extension writes, generation and chat saves return the native promise even during startup', t => {
    const originals = { window: globalThis.window, location: globalThis.location };
    globalThis.location = { href: 'https://example.test/' };
    let promise;
    const calls = [];
    globalThis.window = { fetch(input, init) {
        calls.push([input, init]);
        return promise = Promise.resolve(new Response('native'));
    } };
    const optimizer = new StartupOptimizer({ diagnostics: { started: true, completed: false, noteRequest() {} } });
    t.after(() => {
        optimizer.restoreFetchCoordinator();
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });
    optimizer.installFetchCoordinator();
    for (const path of ['/login', '/csrf-token', '/api/users/login', '/api/extensions/update', '/generate',
        '/api/backends/chat-completions/generate', '/api/backends/text-completions/generate',
        '/api/chats/save', '/api/chats/group/save', '/api/settings/get', '/api/settings/save',
        '/api/chats/recent', '/api/chats/recent', '/api/characters/edit', '/api/extensions/discover']) {
        const options = { method: ['/login', '/csrf-token'].includes(path) ? 'GET' : 'POST' };
        assert.equal(window.fetch(path, options), promise, path);
        assert.equal(calls.at(-1)[1], options);
    }
    assert.equal(calls.length, 15);
});
