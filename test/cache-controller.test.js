import test from 'node:test';
import assert from 'node:assert/strict';

import { CLIENT_VERSION } from '../client-core.js';
import {
    CacheController,
    hasReliableNativeHttpCache,
    isIOSStandaloneEnvironment,
    serverVersionMatchesClient,
} from '../modules/cache-controller.js';

test('requires the server plugin to match the UI version exactly', () => {
    assert.equal(serverVersionMatchesClient(CLIENT_VERSION), true);
    assert.equal(serverVersionMatchesClient('1.5.0'), false);
    assert.equal(serverVersionMatchesClient('2.0.5'), false);
    assert.equal(serverVersionMatchesClient(undefined), false);
});

test('recognizes only HTTP cache policies with useful browser freshness', () => {
    assert.equal(hasReliableNativeHttpCache({ 'Cache-Control': 'private, max-age=3600' }), true);
    assert.equal(hasReliableNativeHttpCache({ 'Cache-Control': 'public, max-age=600', Age: '250' }), true);
    assert.equal(hasReliableNativeHttpCache({ 'Cache-Control': 'max-age=300', Age: '1' }), false);
    assert.equal(hasReliableNativeHttpCache({ 'Cache-Control': 'no-cache, max-age=86400' }), false);
    assert.equal(hasReliableNativeHttpCache({ 'Cache-Control': 'no-store' }), false);
    assert.equal(hasReliableNativeHttpCache({ ETag: 'abc123' }), false);
    assert.equal(hasReliableNativeHttpCache({
        Date: 'Wed, 09 Sep 2026 00:00:00 GMT',
        Expires: 'Wed, 09 Sep 2026 01:00:00 GMT',
    }), true);
});

test('probes representative CSS and JavaScript without passing through a GET worker route', async () => {
    const requests = [];
    const controller = new CacheController({
        fetchImpl: async (url, init) => {
            requests.push({ url, init });
            return {
                ok: true,
                headers: new Headers({ 'Cache-Control': 'private, max-age=3600' }),
            };
        },
    });

    assert.equal(await controller.probeNativeHttpCache(), true);
    assert.deepEqual(requests.map(request => request.url), ['/style.css', '/script.js']);
    assert.equal(requests.every(request => request.init.method === 'HEAD'), true);
    assert.equal(requests.every(request => request.init.cache === 'no-store'), true);
});

test('keeps worker caching unless every representative asset has a fresh native policy', async () => {
    const controller = new CacheController({
        fetchImpl: async url => ({
            ok: true,
            headers: new Headers({ 'Cache-Control': url.endsWith('style.css') ? 'max-age=3600' : 'no-cache' }),
        }),
    });

    assert.equal(await controller.probeNativeHttpCache(), false);
});

test('retires its worker when the reverse proxy already provides native browser caching', async () => {
    let retired = 0;
    let registered = 0;
    let cacheStatus = '';

    class NativeCacheController extends CacheController {
        async probe() {
            this.health = { ok: true, version: CLIENT_VERSION, appSignature: 'app-v1' };
            this.state = 'available';
            return this.health;
        }

        async probeNativeHttpCache() {
            return true;
        }

        async retireIncompatibleWorker() {
            retired += 1;
            return 1;
        }

        async register() {
            registered += 1;
            return {};
        }
    }

    const controller = new NativeCacheController({
        detectIOSStandalone: () => false,
        onStatus(key, value) {
            if (key === 'cache') cacheStatus = value;
        },
    });

    assert.equal(await controller.startAfterLogin(), null);
    assert.equal(retired, 1);
    assert.equal(registered, 0);
    assert.equal(cacheStatus, '原生缓存');
    assert.deepEqual(controller.getStatus(), {
        state: 'native-http-cache',
        cache: '原生缓存',
        server: '正常',
        entries: null,
        warning: false,
        overall: '浏览器原生缓存',
    });
});

test('retires the worker instead of registering an outdated server worker', async () => {
    let retired = 0;
    let registered = 0;
    let cacheStatus = '';

    class VersionMismatchController extends CacheController {
        async probe() {
            this.health = { ok: true, version: '1.5.0' };
            this.state = 'version-mismatch';
            return this.health;
        }

        async retireIncompatibleWorker() {
            retired += 1;
            return 1;
        }

        async register() {
            registered += 1;
            return {};
        }
    }

    const controller = new VersionMismatchController({
        onStatus(key, value) {
            if (key === 'cache') cacheStatus = value;
        },
    });

    assert.equal(await controller.startAfterLogin(), null);
    assert.equal(retired, 1);
    assert.equal(registered, 0);
    assert.equal(cacheStatus, '已停用（服务端需更新）');
    assert.deepEqual(controller.getStatus(), {
        state: 'version-mismatch',
        cache: '已停用（服务端需更新）',
        server: '需更新（1.5.0）',
        entries: null,
        warning: true,
        overall: '服务端插件需更新',
    });
});

test('detects only standalone iOS and iPadOS web apps', () => {
    assert.equal(isIOSStandaloneEnvironment({ userAgent: 'iPhone', standalone: true }), true);
    assert.equal(isIOSStandaloneEnvironment({ platform: 'MacIntel', maxTouchPoints: 5, displayModeStandalone: true }), true);
    assert.equal(isIOSStandaloneEnvironment({ userAgent: 'iPhone', standalone: false }), false);
    assert.equal(isIOSStandaloneEnvironment({ platform: 'MacIntel', maxTouchPoints: 0, standalone: true }), false);
    assert.equal(isIOSStandaloneEnvironment({ userAgent: 'Android', standalone: true }), false);
});

test('retires root worker for standalone iOS with Basic Auth but keeps other acceleration enabled', async () => {
    let retired = 0;
    let registered = 0;
    let cacheStatus = '';

    class IOSBasicAuthController extends CacheController {
        async probe() {
            this.health = { ok: true, version: CLIENT_VERSION, basicAuthMode: true, appSignature: 'app-v1' };
            this.state = 'available';
            return this.health;
        }

        async retireIncompatibleWorker() {
            retired += 1;
            return 1;
        }

        async register() {
            registered += 1;
            return {};
        }
    }

    const controller = new IOSBasicAuthController({
        detectIOSStandalone: () => true,
        onStatus(key, value) {
            if (key === 'cache') cacheStatus = value;
        },
    });

    assert.equal(await controller.startAfterLogin(), null);
    assert.equal(retired, 1);
    assert.equal(registered, 0);
    assert.equal(cacheStatus, '已停用（iOS 主屏幕 + Basic Auth）');
    assert.deepEqual(controller.getStatus(), {
        state: 'ios-basic-auth',
        cache: '已停用',
        server: '正常',
        entries: null,
        compatibility: 'iOS 主屏幕 + Basic Auth',
        warning: false,
        overall: 'iOS 兼容模式',
    });
});

test('uses the server app signature without probing the authenticated root page', () => {
    const controller = new CacheController();
    controller.health = { appSignature: 'server-app-signature' };
    assert.equal(controller.readVersionSignature(), 'server-app-signature');
    controller.health = {};
    assert.equal(controller.readVersionSignature(), CLIENT_VERSION);
});

test('stop releases a pending worker message without waiting for its timeout', async t => {
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://example.test/' } });
    t.after(() => { if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation); else delete globalThis.location; });
    const controller = new CacheController();
    let sent;
    const requestSent = new Promise(resolve => { sent = resolve; });
    const worker = {
        scriptURL: 'https://example.test/api/plugins/cloud-lounge-accelerator/service-worker.js',
        postMessage(payload, [port]) { port.close(); sent(payload.type); },
    };
    controller.findRegistration = async () => ({ active: worker, unregister: async () => {} });
    const pending = controller.message('WARM');
    assert.equal(await requestSent, 'WARM');
    const cancelled = assert.rejects(pending, { name: 'AbortError' });
    await controller.stop({ clear: false });
    await cancelled;
    assert.equal(controller.pendingMessages.size, 0);
});

test('Basic Auth keeps on-demand caching but skips automatic warmup', async () => {
    const controller = new CacheController({ detectIOSStandalone: () => false });
    controller.probe = async () => (controller.health = { ok: true, basicAuthMode: true });
    controller.probeNativeHttpCache = async () => false;
    controller.register = async () => (controller.registration = {});
    controller.message = async type => { assert.equal(type, 'VERSION_SIGNATURE'); return { version: CLIENT_VERSION }; };
    controller.scheduleWarmup = () => assert.fail('unexpected background requests');
    assert.ok(await controller.startAfterLogin());
});

test('repair performs one immediate warmup without scheduling an idle one', async t => {
    const controller = new CacheController({ detectIOSStandalone: () => false });
    const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { removeItem() {}, setItem() {} } });
    t.after(() => {
        if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
        else delete globalThis.localStorage;
    });
    controller.collectWarmUrls = () => ['/style.css'];
    controller.findRegistration = async () => null;
    controller.clearOwnCaches = async keepMetadata => assert.equal(keepMetadata, true);
    controller.probe = async () => ({ ok: true });
    controller.probeNativeHttpCache = async () => false;
    controller.register = async () => (controller.registration = {});
    controller.scheduleWarmup = () => assert.fail('repair already warms immediately');
    const messages = [];
    controller.message = async type => { messages.push(type); return type === 'VERSION_SIGNATURE' ? { version: CLIENT_VERSION } : { warmed: 1 }; };

    assert.deepEqual(await controller.repair(), { warmed: 1 });
    assert.deepEqual(messages, ['VERSION_SIGNATURE', 'WARM', 'STATS']);
});

test('warmup sends only unique allowlisted static URLs, even after hundreds of private resources', t => {
    const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const oldPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://example.test/' } });
    const entries = [
        ...Array.from({ length: 800 }, (_, i) => ({ name: 'https://example.test/thumbnail?file=' + i })),
        { name: 'https://example.test/api/settings/get' },
        { name: 'https://example.test/characters/a.png' },
        { name: 'https://example.test/scripts/extensions/third-party/example/index.js' },
        { name: 'https://example.test/css/user.css' },
        { name: 'https://other.test/script.js' },
        { name: 'https://example.test/scripts/extensions/regex/dropdown.html' },
        { name: 'https://example.test/img/logo.png' },
        { name: 'https://example.test/script.js' },
        ...Array.from({ length: 800 }, (_, i) => ({ name: 'https://example.test/css/' + i + '.css' })),
    ];
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { getEntriesByType: () => entries } });
    t.after(() => {
        for (const [name, descriptor] of [['location', oldLocation], ['performance', oldPerformance]]) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
        }
    });
    const urls = new CacheController().collectWarmUrls();
    assert.equal(urls.length, 700);
    assert.equal(new Set(urls).size, 700);
    assert.equal(urls[0], 'https://example.test/script.js');
    assert.equal(urls[1], 'https://example.test/css/0.css');
    assert.ok(!urls.includes('https://example.test/scripts/extensions/regex/editor.html'));
    assert.ok(!urls.some(url => /thumbnail|\/api\/|\/characters\/|third-party|user\.css|other\.test/.test(url)));
});

test('rapid cache off/on cannot register before previous cleanup finishes', async () => {
    const c = new CacheController({ detectIOSStandalone: () => false });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const calls = [];
    c.findRegistration = async () => ({ async unregister() { await gate; calls.push('retired'); } });
    c.isOurs = () => true;
    c.probe = async () => ({ ok: true });
    c.probeNativeHttpCache = async () => false;
    c.register = async () => { calls.push('registered'); return {}; };
    c.message = async () => ({});
    const stopping = c.stop({ clear: false });
    const restarting = c.startAfterLogin({ warmup: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, []);
    release();
    await Promise.all([stopping, restarting]);
    assert.deepEqual(calls, ['retired', 'registered']);
});

test('disable during repair prevents worker revival', async () => {
    const c = new CacheController();
    c.findRegistration = async () => null;
    c.clearOwnCaches = async () => {};
    c.startAfterLogin = () => assert.fail('disabled');
    const repair = assert.rejects(c.repair(), { name: 'AbortError' });
    await c.stop();
    await repair;
});

test('repair resumes independent features once after cache failure, unless revoked', async () => {
    const { repairAccelerator } = await import('../modules/repair.js');
    let current = true, resumes = 0, attempts = 0;
    const controller = { stop() {}, resume() { resumes++; }, isCurrent: () => current,
        cacheController: { repair() { attempts++; throw new Error('worker unavailable'); } } };
    await assert.rejects(repairAccelerator(controller), /worker unavailable/);
    current = false;
    await repairAccelerator(controller);
    assert.equal(attempts, 1);
    assert.equal(resumes, 1);
});

test('concurrent metadata probes share one GET, failed refresh discards stale health', async () => {
    let calls = 0;
    const controller = new CacheController({ fetchImpl: async () => ++calls === 1
        ? Response.json({ ok: true, version: CLIENT_VERSION }) : new Response('', { status: 404 }) });
    controller.isSupported = () => true;
    const results = await Promise.all(Array.from({ length: 20 }, () => controller.probe()));
    assert.equal(calls, 1);
    assert.ok(results.every(item => item === results[0]));
    assert.equal(await controller.probe({ force: true }), null);
    assert.equal(controller.health, null);
    assert.equal(controller.backendMissing, true);
    assert.equal(calls, 2);
});

test('overlapping cache starts share metadata and only the latest start configures the worker', async () => {
    let requests = 0, checks = 0;
    const c = new CacheController({ detectIOSStandalone: () => false, fetchImpl: async () => {
        requests++;
        return Response.json({ ok: true, version: CLIENT_VERSION });
    } });
    c.isSupported = () => true;
    c.probeNativeHttpCache = async () => { checks++; return true; };
    c.retireIncompatibleWorker = async () => {};
    await Promise.all([c.startAfterLogin(), c.startAfterLogin()]);
    assert.equal(requests, 1);
    assert.equal(checks, 1);
    assert.equal(c.state, 'native-http-cache');
});

test('a slow settings body suppresses automatic warmup even without Network Information API', () => {
    const startup = { report: { transfers: { '/api/settings/get': { slowest: { downloadMs: 47375 } } } } };
    const c = new CacheController({ startup });
    c.scheduleWarmup('test');
    assert.equal(c.idleHandle, null);
});

test('warmup recovers observed built-in scripts after buffer saturation, respecting query strings and exclusions', t => {
    const old = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://fixture.test/') });
    t.after(() => { if (old) Object.defineProperty(globalThis, 'location', old); else delete globalThis.location; });
    const startup = { assets: new Map([
        ['/scripts/extensions/tts/index.js', { type: 'script' }],
        ['/scripts/extensions/third-party/private/index.js', { type: 'script' }],
        ['/scripts/extensions/a/version.js', { type: 'script', query: true }],
    ]), report: { transfers: { '/scripts/templates/welcomePanel.html': { count: 1 } } } };
    const urls = new CacheController({ startup }).collectWarmUrls();
    assert.deepEqual(urls, ['https://fixture.test/scripts/extensions/tts/index.js', 'https://fixture.test/scripts/templates/welcomePanel.html']);
});

test('only an acknowledged current worker with unrestricted probes may warm', async () => {
    let status = 200, version, scheduled = 0;
    const controller = new CacheController({
        detectIOSStandalone: () => false, fetchImpl: async () => new Response(null, { status }),
    });
    controller.probe = async () => ({ ok: true });
    controller.register = async () => (controller.registration = {});
    controller.message = async () => ({ version });
    controller.scheduleWarmup = () => scheduled++;
    assert.ok(await controller.startAfterLogin());
    version = CLIENT_VERSION;
    status = 429;
    assert.ok(await controller.startAfterLogin());
    status = 200;
    await controller.startAfterLogin({ warmup: () => false });
    assert.equal(scheduled, 0);
    await controller.startAfterLogin();
    assert.equal(scheduled, 1);
});
