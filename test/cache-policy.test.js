import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import {
    ACCELERATOR_VERSION,
    createServiceWorkerSource,
    isCacheableResponseMetadata,
    isSafeStaticPath,
} from '../server/worker-template.js';

test('allows only same-origin SillyTavern program resources', () => {
    for (const path of [
        '/script.js',
        '/style.css',
        '/scripts/templates/settings.html',
        '/scripts/extensions/regex/index.js',
        '/css/mobile-styles.css',
        '/lib/jquery-3.5.1.min.js',
        '/locales/zh-cn.json',
        '/img/logo.png',
        '/webfonts/NotoSans/stylesheet.css',
        '/sounds/message.mp3',
    ]) assert.equal(isSafeStaticPath(path), true, path);
});

test('rejects navigation, API, user data, and all third-party extension assets', () => {
    for (const path of [
        '/',
        '/login',
        '/api/settings/get',
        '/api/characters/all',
        '/characters/Alice.png',
        '/backgrounds/room.jpg',
        '/thumbnail?type=avatar',
        '/css/user.css',
        '/user/avatar.png',
        '/scripts/extensions/third-party/example/index.js',
        'script.js',
        '',
    ]) assert.equal(isSafeStaticPath(path), false, path);
});

test('only status 200 responses without authentication challenges are cacheable', () => {
    assert.equal(isCacheableResponseMetadata({ status: 200, type: 'basic' }), true);
    assert.equal(isCacheableResponseMetadata({ status: 401, type: 'basic' }), false);
    assert.equal(isCacheableResponseMetadata({ status: 403, type: 'basic' }), false);
    assert.equal(isCacheableResponseMetadata({ status: 200, type: 'basic', headers: { 'WWW-Authenticate': 'Basic' } }), false);
    assert.equal(isCacheableResponseMetadata({ status: 200, type: 'basic', headers: { 'Proxy-Authenticate': 'Basic' } }), false);
    assert.equal(isCacheableResponseMetadata({ status: 200, type: 'basic', redirected: true }), false);
    assert.equal(isCacheableResponseMetadata({ status: 200, type: 'opaque' }), false);
});

test('worker never intercepts navigation or overrides static request credentials', () => {
    const source = createServiceWorkerSource();
    assert.doesNotThrow(() => new Function(source));
    assert.match(source, new RegExp(`CloudMoon · 云月 · 加速 ${ACCELERATOR_VERSION.replaceAll('.', '\\.')}`));
    assert.match(source, /if \(event\.request\.mode === 'navigate'\) return;/);
    assert.doesNotMatch(source, /handleNavigation/);
    assert.doesNotMatch(source, /respondWith\(handleNavigation/);
    assert.doesNotMatch(source, /credentials:/);
    assert.match(source, /response\.status === 200/);
    assert.match(source, /!response\.redirected/);
    assert.match(source, /response\.headers\.has\('www-authenticate'\)/);
    assert.match(source, /response\.headers\.has\('proxy-authenticate'\)/);
});

test('1Panel example does not publish authentication failures to shared caches', async () => {
    const source = await readFile(new URL('../1panel/nginx-static.conf.example', import.meta.url), 'utf8');
    assert.match(source, /Cache-Control "private,/);
    assert.match(source, /Vary "Authorization, Cookie"/);
    assert.doesNotMatch(source, /Cache-Control "public,/);
    assert.doesNotMatch(source, /add_header Cache-Control .* always/);
});

test('worker leaves extension management alone and handles version signatures', () => {
    const source = createServiceWorkerSource();
    assert.doesNotMatch(source, /isExtensionMutation|forwardMutation/);
    assert.match(source, /VERSION_SIGNATURE/);
    assert.match(source, /acceptVersionSignature/);
    assert.match(source, /await clearResourceCaches\(\)/);
    assert.match(source, /LEGACY_CACHE_PREFIX/);
    assert.match(source, /function openRuntimeCache\(\)/);
    assert.equal(source.match(/caches\.open\(CACHE_NAME\)/g)?.length, 1);
    assert.doesNotMatch(source, /allowThirdPartyAssets/);
    assert.doesNotMatch(source, /importScripts\s*\(/);
});

const origin = 'https://tavern.example';
const staticRequest = name => new Request(origin + '/' + name);
const encoder = new TextEncoder();

function workerFixture({
    source = createServiceWorkerSource(), entries = new Map(), network = () => new Response('native script'),
    metadata = new Map(),
} = {}) {
    const counts = { lookups: 0, writes: 0, clones: 0, requests: 0 };
    const listeners = new Map();
    const cache = {
        async match(request) {
            counts.lookups++;
            const entry = entries.get(request.url);
            return entry && new Response(entry.body, { headers: entry.headers });
        },
        async put(request, response) {
            counts.writes++;
            if (fixture.failWrites) throw new Error('quota exceeded');
            entries.set(request.url, { body: await response.arrayBuffer(), headers: response.headers });
        },
        async keys() { return [...entries.keys()].map(url => new Request(url)); },
        async delete(request) { return entries.delete(request.url ?? request); },
    };
    const worker = runInNewContext(source + '\n({ cacheFirst, getStats, clearResourceCaches, acceptVersionSignature });', {
        self: { addEventListener(name, fn) { listeners.set(name, fn); }, location: { origin } },
        Request, Response, Headers, Blob, URL,
        caches: {
            async open(name) {
                if (!name.endsWith('metadata')) return cache;
                return {
                    async match(key) {
                        const value = metadata.get(key.url ?? key);
                        if (value !== undefined) return new Response(value);
                    },
                    async put(key, response) { metadata.set(key.url ?? key, await response.text()); },
                };
            },
            async keys() { return ['cloud-lounge-static-v2-' + ACCELERATOR_VERSION]; },
            async delete() { entries.clear(); return true; },
        },
        async fetch(request) {
            counts.requests++;
            const response = await network(request);
            Object.defineProperty(response, 'type', { value: 'basic' });
            response.clone = () => { counts.clones++; return Response.prototype.clone.call(response); };
            return response;
        },
    });
    const fixture = { ...worker, counts, entries, listeners, failWrites: false };
    return fixture;
}

function smallCache({ bytes = 10, entries = 700 } = {}) {
    return createServiceWorkerSource()
        .replace('const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;', 'const MAX_RESOURCE_BYTES = 8;')
        .replace('const MAX_CACHE_BYTES = 200 * 1024 * 1024;', `const MAX_CACHE_BYTES = ${bytes};`)
        .replace('const MAX_ENTRIES = 700;', `const MAX_ENTRIES = ${entries};`);
}

test('authentication and rate limit responses pass through untouched without retries or cache writes', async () => {
    for (const status of [401, 403, 429]) {
        const request = staticRequest('script.js');
        const original = new Response(null, { status });
        const worker = workerFixture({ network(input) { assert.equal(input, request); return original; } });
        const { response, writing } = await worker.cacheFirst(request);
        assert.equal(response, original);
        assert.equal(await writing, false);
        assert.equal(worker.counts.requests, 1);
        assert.equal(worker.counts.writes, 0);
    }
});

test('on-demand hits avoid the network and quota errors leave the response intact', async () => {
    const { cacheFirst, counts, entries } = workerFixture();
    const request = staticRequest('script.js');
    assert.equal(await (await cacheFirst(request)).writing, true);
    assert.deepEqual(counts, { lookups: 1, writes: 1, clones: 1, requests: 1 });
    assert.equal(entries.get(request.url).headers.get('x-cloudmoon-cache-bytes'), '13');
    assert.equal(await (await cacheFirst(request)).response.text(), 'native script');
    assert.equal(counts.requests, 1);

    const failing = workerFixture();
    failing.failWrites = true;
    const { response, writing } = await failing.cacheFirst(staticRequest('style.css'));
    assert.equal(await response.text(), 'native script');
    assert.equal(await writing, false);
    assert.deepEqual(failing.counts, { lookups: 1, writes: 1, clones: 1, requests: 1 });
});

test('worker delivers responses before cache writes and rejects oversized bodies with absent or understated lengths', async () => {
    for (const headers of [{}, { 'content-length': '2', 'content-encoding': 'gzip' }]) {
        let stream;
        const fixture = workerFixture({
            source: smallCache(),
            network: () => new Response(new ReadableStream({ start(controller) { stream = controller; } }), { headers }),
        });
        let response, writing;
        fixture.listeners.get('fetch')({
            request: staticRequest('script.js'),
            respondWith(pending) { response = pending; },
            waitUntil(pending) { writing = pending; },
        });
        const body = (await response).text();
        stream.enqueue(encoder.encode('1234'));
        stream.enqueue(encoder.encode('56789'));
        stream.close();
        assert.equal(await body, '123456789');
        await writing;
        assert.equal(fixture.counts.writes, 0);
        assert.equal((await fixture.getStats()).bytes, 0);
    }
});

test('concurrent writes respect byte limits and runtime hits protect recently used entries from eviction', async () => {
    const source = smallCache();
    const network = () => new Response('12345');
    const fixture = workerFixture({ source, network });
    const requests = ['script.js', 'style.css', 'lib.js'].map(staticRequest);
    const first = await Promise.all(requests.slice(0, 2).map(request => fixture.cacheFirst(request)));
    assert.deepEqual(await Promise.all(first.map(({ writing }) => writing)), [true, true]);
    const reopened = workerFixture({ source, network, entries: fixture.entries });
    assert.equal(await (await reopened.cacheFirst(requests[0])).response.text(), '12345');
    const { writing } = await reopened.cacheFirst(requests[2]);
    assert.equal(await writing, true);
    const { bytes, entries, maxBytes } = await reopened.getStats();
    assert.deepEqual({ bytes, entries, maxBytes }, { bytes: 10, entries: 2, maxBytes: 10 });
    assert.deepEqual([...fixture.entries.keys()], [requests[0].url, requests[2].url]);
});

test('entry limits hold on every write and cache clears invalidate in-flight measurements', async () => {
    let stream;
    const fixture = workerFixture({
        source: smallCache({ bytes: 100, entries: 2 }),
        network: request => new Response(request.url.endsWith('/manifest.json')
            ? new ReadableStream({ start(controller) { stream = controller; } }) : '1'),
    });
    const requests = ['script.js', 'style.css', 'lib.js'].map(staticRequest);
    for (const request of requests) {
        assert.equal(await (await fixture.cacheFirst(request)).writing, true);
    }
    assert.deepEqual([...fixture.entries.keys()], requests.slice(1).map(request => request.url));
    const { response, writing } = await fixture.cacheFirst(staticRequest('manifest.json'));
    assert.equal(await fixture.clearResourceCaches(), 1);
    stream.enqueue(encoder.encode('data'));
    stream.close();
    assert.equal(await response.text(), 'data');
    assert.equal(await writing, false);
    assert.equal((await fixture.getStats()).entries, 0);
});

test('worker counts real hits by page and revalidates explicit reloads without counting other tabs', async () => {
    const worker = workerFixture();
    const request = staticRequest('scripts/extensions/tts/index.js');
    assert.equal(await (await worker.cacheFirst(request, 'other')).writing, true);
    assert.equal((await worker.getStats('one')).page, null);
    await worker.cacheFirst(request, 'one');
    for (const cache of ['reload', 'no-cache']) {
        assert.equal(await (await worker.cacheFirst(new Request(request, { cache }), 'two')).writing, true);
    }
    assert.deepEqual({ ...(await worker.getStats('one')).page }, { hits: 1, misses: 0 });
    assert.deepEqual({ ...(await worker.getStats('two')).page }, { hits: 0, misses: 2 });
    assert.equal(worker.counts.requests, 3);
});

test('legacy WARM requests finish immediately without downloading anything', () => {
    const worker = workerFixture();
    let reply;
    worker.listeners.get('message')({
        data: { type: 'WARM', urls: ['/script.js', '/style.css'] },
        ports: [{ postMessage(result) { reply = result; } }],
    });
    assert.equal(reply.skipped, true);
    assert.equal(worker.counts.requests, 0);
    assert.equal(worker.counts.lookups, 0);
});

test('unchanged signatures retain on-demand hits and changed signatures invalidate them', async () => {
    const worker = workerFixture();
    const request = staticRequest('script.js');
    await worker.acceptVersionSignature('one');
    await (await worker.cacheFirst(request)).writing;
    await worker.acceptVersionSignature('one');
    await worker.cacheFirst(request);
    assert.equal(worker.counts.requests, 1);
    await worker.acceptVersionSignature('two');
    assert.equal(worker.entries.size, 0);
    assert.equal(worker.counts.requests, 1);
});

test('an upgrade does not discard fresh assets a second time when only the plugin version changed', async () => {
    const worker = workerFixture();
    const request = staticRequest('script.js');
    await worker.acceptVersionSignature('2.8.10:files');
    await (await worker.cacheFirst(request)).writing;
    await worker.acceptVersionSignature(ACCELERATOR_VERSION + ':files');
    await worker.cacheFirst(request);
    assert.equal(worker.counts.requests, 1);
    await worker.acceptVersionSignature(ACCELERATOR_VERSION + ':changed');
    assert.equal(worker.entries.size, 0);
});

test('navigation, authentication, extension management and chat requests bypass the worker', () => {
    const worker = workerFixture();
    for (const path of ['/', '/login', '/csrf-token', '/api/users/login', '/api/chats/save', '/api/chats/group/save',
        '/api/backends/chat-completions/generate', '/api/backends/text-completions/generate',
        ...['update', 'install', 'delete', 'move', 'switch'].map(action => '/api/extensions/' + action)]) {
        const request = new Request(origin + path, { method: path.startsWith('/api/') ? 'POST' : 'GET' });
        worker.listeners.get('fetch')({ request, respondWith() { assert.fail(path); } });
    }
    assert.equal(worker.counts.requests, 0);
});

test('parallel small assets share the same byte budget and hit on the next visit', async () => {
    const fixture = workerFixture();
    const requests = Array.from({ length: 12 }, (_, index) => staticRequest('scripts/' + index + '.js'));
    const first = await Promise.all(requests.map(request => fixture.cacheFirst(request)));
    await Promise.all(first.map(({ writing }) => writing));
    assert.equal(fixture.entries.size, requests.length);
    await Promise.all(requests.map(request => fixture.cacheFirst(request)));
    assert.equal(fixture.counts.requests, requests.length);
});

test('aggregate write pressure skips only the cache copy and releases the reservation', async () => {
    const source = smallCache({ bytes: 100 }).replace('Math.min(1024 * 1024, MAX_RESOURCE_BYTES)', '1');
    const streams = [];
    const worker = workerFixture({ source, network: () => new Response(new ReadableStream({
        start(controller) { streams.push(controller); },
    })) });
    const assets = await Promise.all(['script.js', 'style.css', 'lib.js'].map(name => worker.cacheFirst(staticRequest(name))));
    const bodies = assets.map(({ response }) => response.text());
    for (const stream of streams) stream.enqueue(encoder.encode('123456'));
    assert.equal(await Promise.race(assets.map(({ writing }) => writing)), false);
    for (const stream of streams) stream.close();
    assert.deepEqual(await Promise.all(bodies), ['123456', '123456', '123456']);
    const results = await Promise.all(assets.map(({ writing }) => writing));
    assert.equal(results.filter(Boolean).length, 2);
    const next = await worker.cacheFirst(staticRequest('manifest.json'));
    streams.at(-1).enqueue(encoder.encode('12345678'));
    streams.at(-1).close();
    assert.equal(await next.writing, true);
});

const settingsPath = '/api/settings/get';
const compressedPath = '/api/plugins/cloud-lounge-accelerator/settings/get';
function settingsRequest(path = settingsPath, body = '{}', signal) {
    return new Request(origin + path, { method: 'POST', cache: 'no-cache', body, signal,
        headers: { 'content-type': 'application/json', 'x-csrf-token': 'fixture' } });
}

function settingsPage(worker, clientId, path = '/') {
    const handle = worker.listeners.get('fetch');
    handle({ resultingClientId: clientId, request: { method: 'GET', mode: 'navigate', destination: 'document', url: origin + path },
        respondWith() { assert.fail('navigation intercepted'); } });
    return request => {
        let result;
        handle({ clientId, request, respondWith(promise) { result = promise; } });
        return result;
    };
}

test('only the next document can route its first native settings read, without caching or affecting other APIs', async () => {
    const source = createServiceWorkerSource({ settings: true, staticCache: false });
    const worker = workerFixture({ source, async network(request) {
        assert.equal(request.url, origin + compressedPath);
        assert.equal(request.credentials, 'same-origin');
        assert.equal(request.cache, 'no-store');
        assert.equal(request.headers.get('x-csrf-token'), 'fixture');
        assert.equal(request.headers.get('x-cloudmoon-settings'), ACCELERATOR_VERSION);
        assert.equal(await request.text(), '{}');
        return Response.json({ presets: ['A', 'B'] }, { headers: { 'x-cloudmoon-settings': ACCELERATOR_VERSION,
            'content-encoding': 'br', 'content-length': '200', 'cache-control': 'private, no-store' } });
    } });
    assert.equal(settingsPage(workerFixture(), 'old')(settingsRequest()), undefined);
    assert.equal(settingsPage(worker, 'login', '/login')(settingsRequest()), undefined);
    assert.equal(settingsPage(worker, '')(settingsRequest()), undefined);
    const run = settingsPage(worker, 'next');
    assert.equal(run(staticRequest('script.js')), undefined);
    for (const path of ['/api/users/login', '/api/chats/save', '/api/settings/save', '/api/presets/save',
        '/api/backends/chat-completions/generate', settingsPath + '?custom=1']) {
        assert.equal(run(settingsRequest(path)), undefined);
    }
    const response = await run(settingsRequest());
    assert.deepEqual(await response.json(), { presets: ['A', 'B'] });
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(response.headers.get('content-length'), null);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(run(settingsRequest()), undefined);
    assert.equal(worker.counts.requests, 1);
    assert.equal(worker.counts.clones, 0);
    assert.equal(worker.counts.writes, 0);
});

test('missing navigation client ID can use the homepage bootstrap script only once', async () => {
    const worker = workerFixture({ source: createServiceWorkerSource({ settings: true, staticCache: false }),
        network: () => Response.json({}, { headers: { 'X-CloudMoon-Settings': ACCELERATOR_VERSION, 'Content-Encoding': 'br', 'X-CloudMoon-Brotli': '24' } }) });
    const script = { method: 'GET', destination: 'script', url: origin + '/script.js', referrer: origin + '/' };
    const run = settingsPage(worker, 'doc', '/login');
    run({ ...script, referrer: origin + '/login' });
    assert.equal(run(settingsRequest()), undefined);
    run(script);
    assert.equal((await run(settingsRequest())).status, 200);
    assert.equal((await worker.getStats('doc')).settings, 'br');
    run(script);
    assert.equal(run(settingsRequest()), undefined);
    assert.equal(worker.counts.requests, 1);
    assert.equal((await worker.getStats('other')).settings, null);
});

test('settings failures bypass the optional route without repeating auth, rate limits or cancellations', async () => {
    const source = createServiceWorkerSource({ settings: true });
    for (const status of [401, 403, 429, 404, 503, 200, 'network']) {
        const paths = [];
        const worker = workerFixture({ source, async network(request) {
            paths.push(new URL(request.url).pathname);
            if (request.url === origin + settingsPath) {
                assert.equal(await request.text(), '{}');
                assert.equal(request.headers.has('x-cloudmoon-settings'), false);
                return new Response('original');
            }
            if (status === 'network') throw Error('offline');
            return new Response('unmarked', { status });
        } });
        const response = await settingsPage(worker, 'page')(settingsRequest());
        if ([401, 403, 429].includes(status)) {
            assert.equal(response.status, status);
            assert.deepEqual(paths, [compressedPath]);
        } else {
            assert.equal(await response.text(), 'original');
            assert.deepEqual(paths, [compressedPath, settingsPath]);
        }
        assert.equal(settingsPage(worker, 'reload')(settingsRequest()), undefined);
        assert.equal(worker.counts.writes, 0);
    }
    const controller = new AbortController();
    const worker = workerFixture({ source, network() { controller.abort(); throw controller.signal.reason; } });
    await assert.rejects(settingsPage(worker, 'aborted')(settingsRequest(settingsPath, '{}', controller.signal)), { name: 'AbortError' });
    assert.equal(worker.counts.requests, 1);
});

test('custom settings bodies pass through unmodified', async () => {
    const original = settingsRequest(settingsPath, '{"custom":true}');
    const worker = workerFixture({ source: createServiceWorkerSource({ settings: true }), async network(request) {
        assert.equal(request, original);
        assert.deepEqual(await request.json(), { custom: true });
        return new Response('native');
    } });
    assert.equal(await (await settingsPage(worker, 'other')(original)).text(), 'native');
});

test('worker restarts keep the longest Retry-After and still leave login, generation and saves native', async () => {
    const metadata = new Map();
    const source = createServiceWorkerSource({ settings: true });
    const paths = [];
    const start = () => workerFixture({ source, metadata, network(request) {
        const path = new URL(request.url).pathname;
        paths.push(path);
        return path === compressedPath
            ? new Response('private error', { status: 429, headers: { 'Retry-After': '300' } })
            : new Response('native');
    } });
    const first = start();
    const until = Date.now() + 300000;
    const denied = await settingsPage(first, 'first')(settingsRequest());
    assert.equal(denied.status, 429);
    const reload = settingsPage(start(), 'reload');
    for (const path of ['/api/users/login', '/api/backends/chat-completions/generate',
        '/api/chats/save', '/api/chats/group/save', '/api/settings/save']) {
        assert.equal(reload(settingsRequest(path)), undefined);
    }
    const result = await reload(settingsRequest());
    assert.deepEqual(paths, [compressedPath, settingsPath]);
    assert.equal(await result.text(), 'native');
    assert.equal(metadata.size, 1);
    const [value] = metadata.values();
    assert.match(value, /^\d+$/);
    assert.ok(Number(value) >= until);
    const [key] = metadata.keys();
    metadata.set(key, String(Date.now() - 1));
    assert.equal((await settingsPage(start(), 'later')(settingsRequest())).status, 429);
});
