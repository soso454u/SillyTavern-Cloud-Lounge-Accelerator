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

test('a refusal on the first static probe stops the second probe and registration', async () => {
    const calls = [];
    const c = new CacheController({ detectIOSStandalone: () => false, fetchImpl: async url => {
        calls.push(url);
        return url.endsWith('/health') ? Response.json({ ok: true, version: CLIENT_VERSION }) : new Response(null, { status: 429 });
    } });
    c.isSupported = () => true;
    c.register = () => assert.fail('registration after a refusal');
    await c.startAfterLogin();
    assert.equal(calls.length, 2);
    assert.equal(c.state, 'skipped');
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
    const pending = controller.message('STATS');
    assert.equal(await requestSent, 'STATS');
    const cancelled = assert.rejects(pending, { name: 'AbortError' });
    await controller.stop({ clear: false });
    await cancelled;
    assert.equal(controller.pendingMessages.size, 0);
});

test('startup and repair only exchange version metadata even with a legacy worker reply', async () => {
    for (const basicAuthMode of [true, false]) {
        const controller = new CacheController({ detectIOSStandalone: () => false });
        controller.findRegistration = async () => null;
        controller.clearOwnCaches = async () => {};
        controller.probe = async () => (controller.health = { ok: true, basicAuthMode });
        controller.probeNativeHttpCache = async () => false;
        controller.register = async () => (controller.registration = {});
        const messages = [];
        controller.message = async type => { messages.push(type); return { changed: false }; };
        assert.ok(await controller.startAfterLogin());
        await controller.repair();
        assert.deepEqual(messages, ['VERSION_SIGNATURE', 'VERSION_SIGNATURE']);
    }
});

test('frontend-only installs retire an orphaned worker on 404 but leave it alone on transient errors', async () => {
    for (const status of [404, 429]) {
        const controller = new CacheController({ fetchImpl: async () => new Response(null, { status }) });
        controller.isSupported = () => true;
        let retired = 0;
        controller.retireIncompatibleWorker = async () => retired++;
        controller.register = () => assert.fail('missing server');
        assert.equal(await controller.startAfterLogin(), null);
        assert.equal(retired, status === 404 ? 1 : 0);
    }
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
    const restarting = c.startAfterLogin();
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

test('upgrade waits for the new worker before sending the signature', async t => {
    const url = 'https://example.test/api/plugins/cloud-lounge-accelerator/service-worker.js?v=';
    const next = Object.assign(new EventTarget(), { scriptURL: url + CLIENT_VERSION, state: 'installing' });
    const previous = { scriptURL: url + 'old', state: 'activated' };
    const registration = { active: previous, installing: next };
    const controller = new CacheController({ detectIOSStandalone: () => false });
    const originals = ['location', 'navigator'].map(name => Object.getOwnPropertyDescriptor(globalThis, name));
    t.after(() => ['location', 'navigator'].forEach((name, i) => {
        if (originals[i]) Object.defineProperty(globalThis, name, originals[i]);
        else delete globalThis[name];
    }));
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://example.test/' } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: {
        getRegistrations: async () => [],
        register: async () => registration,
    } } });
    controller.probe = async () => (controller.health = { version: CLIENT_VERSION, settingsCompression: true });
    controller.probeNativeHttpCache = async () => false;
    let recipient;
    controller.message = async () => { recipient = controller.workerFor(registration); };
    const pending = controller.startAfterLogin();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recipient, undefined);
    registration.active = next;
    registration.installing = null;
    next.state = 'activated';
    next.dispatchEvent(new Event('statechange'));
    await pending;
    assert.equal(recipient, next);
});

test('one failed HEAD does not hide an explicit no-cache policy or override a refusal', async () => {
    for (const [status, result] of [[200, false], [429, null]]) {
        const controller = new CacheController({ fetchImpl: async url => {
            if (url === '/style.css') throw new TypeError('HEAD unavailable');
            return new Response(null, { status, headers: { 'Cache-Control': 'no-cache' } });
        } });
        assert.equal(await controller.probeNativeHttpCache(), result);
    }
});

test('an authentication challenge or rate limit on static probes never starts another worker request', async () => {
    for (const status of [401, 403, 429, 503]) {
        const controller = new CacheController({ detectIOSStandalone: () => false, fetchImpl: async url => {
            if (url.endsWith('/health')) return Response.json({ ok: true, version: CLIENT_VERSION, settingsCompression: true });
            if (url === '/script.js') return new Response(null, { status, headers: status === 503 ? { 'Retry-After': '120' } : {} });
            return new Response(null);
        } });
        controller.isSupported = () => true;
        controller.register = () => assert.fail('worker script requested after an unsuccessful probe');
        controller.retireIncompatibleWorker = () => assert.fail('a temporary refusal must not evict working caches');
        assert.equal(await controller.startAfterLogin(), null);
    }
});
