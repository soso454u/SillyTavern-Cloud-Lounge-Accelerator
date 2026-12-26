import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { Writable } from 'node:stream';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { attachSettingsTransfer } from '../server/native-settings-transfer.js';
import { earlySettings } from '../server/settings-client.js';
import { createDeltaIndex, gear, settingsScope, splitBytes } from '../server/settings-delta.js';

const body = Buffer.from(JSON.stringify({ settings: '合成数据'.repeat(100000) }));
class Negotiator {
    constructor(req) { this.req = req; }
    encoding() { return this.req.headers['accept-encoding']; }
}

function fixture(t, options) {
    const native = { handle: () => {} };
    const route = { path: '/get', methods: { post: true }, stack: [native],
        post(handle) { this.stack.push({ handle }); } };
    const stop = attachSettingsTransfer({ stack: [{ route }] }, options?.negotiator ?? Negotiator, options);
    t.after(stop);
    async function read({ encoding = 'br', account = 'a', bytes = body, policy, status = 200,
        method = 'POST', baseUrl = '/api/settings', abort, existing, request } = {}) {
        const req = { method, baseUrl, headers: { 'accept-encoding': encoding }, user: { profile: { handle: account }, directories: { root: 'test' } } };
        if (request) {
            req.headers['x-cloudmoon-base'] = request.headers?.get('X-CloudMoon-Base');
            req.headers['x-cloudmoon-chunks'] = request.headers?.get('X-CloudMoon-Chunks');
        }
        const headers = { 'Content-Type': 'application/json', 'Content-Length': bytes.length, 'Cache-Control': policy };
        if (existing) headers['Content-Encoding'] = existing;
        const chunks = [];
        const res = Object.assign(new Writable({ write(chunk, _, cb) { chunks.push(chunk); cb(); } }), {
            statusCode: status, setHeader(k, v) { headers[k] = v; }, getHeader: k => headers[k],
            hasHeader: k => k in headers, removeHeader(k) { delete headers[k]; },
            vary(k) { headers.Vary = k; }, append(k, v) { headers[k] = v; },
        });
        const done = once(res, 'close');
        let calls = 0;
        route.stack[0].handle(req, res, () => { calls++; res.end(bytes); });
        if (abort) res.destroy();
        await done;
        assert.equal(calls, 1);
        const output = Buffer.concat(chunks);
        const mode = headers['Server-Timing'];
        if (request) {
            const data = headers['Content-Encoding'] ? brotliDecompressSync(output) : output;
            return new Response(data, { status, headers });
        }
        if (abort) assert.equal(output.length, 0);
        else if (mode) {
            assert.equal(headers.Vary, 'Accept-Encoding');
            assert.equal(headers['Content-Encoding'], encoding);
            assert.equal(headers['Content-Length'], undefined);
            assert.ok((encoding === 'br' ? brotliDecompressSync : gunzipSync)(output).equals(bytes));
        } else assert.ok(output.equals(bytes));
        return mode;
    }
    return { read, stop, route, native };
}

test('uses only identical authenticated bytes and the same encoding, preserving the native handler', async t => {
    const { read, stop, route, native } = fixture(t);
    assert.equal(await read(), 'cloudmoon-br');
    assert.equal(await read(), 'cloudmoon-br-reuse');
    assert.equal(await read({ account: 'b' }), 'cloudmoon-br');
    const changed = Buffer.from(body);
    changed[2] = 88;
    assert.equal(await read({ account: 'b', bytes: changed }), 'cloudmoon-br');
    assert.equal(await read({ account: 'b', bytes: changed, encoding: 'gzip' }), 'cloudmoon-gzip');
    assert.equal(await read({ account: 'b', bytes: changed, encoding: 'gzip' }), 'cloudmoon-gzip-reuse');
    assert.equal(await read({ account: 'b', bytes: changed, encoding: 'gzip', policy: 'no-store' }), 'cloudmoon-gzip');
    const other = { handle() {} };
    route.stack.push(other);
    stop();
    assert.deepEqual(route.stack, [native, other]);
});

test('bypasses errors, small bodies, non-native requests and other encodings', async t => {
    const { read } = fixture(t);
    for (const options of [{ account: '' }, { status: 403 }, { status: 429 }, { status: 500 },
        { encoding: 'identity' }, { encoding: 'deflate' }, { policy: 'private, no-transform' },
        { existing: 'gzip' }, { bytes: Buffer.from('{}') }, { method: 'GET' }, { baseUrl: '/api/chats' }]) {
        assert.equal(await read(options), undefined);
    }
    assert.equal(attachSettingsTransfer({ stack: [] }, Negotiator), null);
    assert.equal(await fixture(t, { negotiator: class {} }).read(), undefined);
});

test('cancelled transfers do not poison the next read and reuse can be disabled', async t => {
    const { read } = fixture(t);
    await read({ abort: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await read(), 'cloudmoon-br');
    const isolated = fixture(t, { reuse: false });
    assert.equal(await isolated.read(), 'cloudmoon-br');
    assert.equal(await isolated.read(), 'cloudmoon-br');
    const privateRead = fixture(t).read;
    assert.equal(await privateRead({ policy: 'no-store' }), 'cloudmoon-br');
    assert.equal(await privateRead(), 'cloudmoon-br');
});

test('cross-visit downloads default on per account and remember opt-out across reloads', async () => {
    const saved = new Map();
    const storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
    function open(scope, localStorage = storage) {
        const window = { addEventListener() {}, fetch() {} };
        runInNewContext('(' + earlySettings + ')(scope, { create() {} })', {
            window, scope, performance, localStorage,
        });
        return window[Symbol.for('cloudmoon.settings.v1')];
    }
    const first = open('a');
    assert.equal(first.enabled, true);
    // No IndexedDB in this fixture. Even a failed cleanup must keep the opt-out.
    await assert.rejects(first.persist(false));
    assert.equal(first.needsClear, true);
    assert.equal(open('a').enabled, false);
    assert.equal(open('b').enabled, true);
    assert.equal(open('b', { getItem() { throw new Error('blocked'); } }).enabled, false);
});

test('negotiated full settings explain index, size and policy misses without changing native bytes', async t => {
    const { read } = fixture(t);
    const scope = settingsScope({ profile: { handle: 'a' }, directories: { root: 'test' } });
    const digest = createHash('sha256').update(body).digest('hex');
    async function check(base, expected, options = {}) {
        const request = { headers: new Headers({ 'X-CloudMoon-Base': 'v1.' + scope + '.' + base }) };
        const response = await read({ request, ...options });
        assert.equal(response.headers.get('X-CloudMoon-Miss'), expected);
        assert.ok(Buffer.from(await response.arrayBuffer()).equals(options.bytes ?? body));
    }
    await check('0'.repeat(64), 'no-index');
    await check('0'.repeat(64), 'index-changed');
    await check(digest, 'policy', { policy: 'no-store' });
    await check(digest, 'size', { bytes: Buffer.from('{}') });
    await check(digest, 'large-change', { bytes: Buffer.from(JSON.stringify({ settings: 'x'.repeat(body.length) })) });
});

test('early browser reconstructs authenticated bytes and falls back only for unusable patches', async t => {
    const { read } = fixture(t);
    const scope = settingsScope({ profile: { handle: 'a' }, directories: { root: 'test' } });
    const modes = [];
    let account = 'a', status = 200, bytes = body, corrupt = false, strip = false;
    const window = {
        addEventListener() {},
        async fetch(url, request) {
            assert.equal(url, '/api/settings/get');
            const response = await read({ account, status, bytes, request });
            const mode = response.headers.get('X-CloudMoon-Settings')?.split('.')[0];
            modes.push(mode);
            if (strip) response.headers.delete('X-CloudMoon-Settings');
            if (corrupt && mode === 'delta') return new Response('broken', { headers: response.headers });
            return response;
        },
    };
    runInNewContext('(' + earlySettings + ')(scope, sha256)', {
        window, scope, sha256: { create() {
            const hash = createHash('sha256');
            return { update: chunk => hash.update(chunk), hex: () => hash.digest('hex') };
        } },
        performance, Headers, Response, Blob, setTimeout: () => 0, clearTimeout,
    });
    async function check(expected, options = {}) {
        modes.length = 0;
        const res = await window.fetch('/api/settings/get', { method: 'POST', body: '{}', ...options });
        assert.equal(res.status, status);
        assert.deepEqual(modes, expected);
        if (status === 200) {
            assert.match(res.headers.get('content-type'), /^application\/json/);
            assert.ok(bytes.equals(Buffer.from(await res.arrayBuffer())));
        }
    }
    await check(['full']);
    await check(['same']);
    bytes = Buffer.from(body);
    bytes.write('改变内容', body.indexOf('合成数据') + 99999);
    await check(['delta']);
    status = 429;
    await check([undefined]);
    status = 403;
    await check([undefined]);
    status = 200;
    account = 'b';
    await check([undefined]);
    account = 'a';
    await check([undefined], { cache: 'no-store' });
    strip = true;
    await check(['same', undefined]);
    strip = false;
    bytes = body;
    corrupt = true;
    await check(['delta', undefined]);
    await check(['full']);
    const { reads } = window[Symbol.for('cloudmoon.settings.v1')];
    assert.deepEqual(Array.from(reads, row => row.mode),
        ['full', 'same', 'delta', 'http', 'http', 'native', 'bypass', 'native', 'native', 'full']);
    assert.deepEqual(Array.from(reads, row => row.reason).filter(Boolean), ['scope', 'missing-header', 'verify']);
    assert.equal(reads[0].base, 'blocked');
    assert.equal(reads[1].base, 'memory');
});

function browserReader(window, scope, storage = {}) {
    runInNewContext('(' + earlySettings + ')(scope, sha256, null, [], splitBytes, gear)', {
        window, scope, splitBytes, gear, btoa, performance, Headers, Response, Blob, ...storage,
        setTimeout: () => 0, clearTimeout, sha256: { create() {
            const hash = createHash('sha256');
            return { update: chunk => hash.update(chunk), hex: () => hash.digest('hex') };
        } },
    });
    return async () => {
        const res = await window.fetch('/api/settings/get', { method: 'POST', body: '{}' });
        return { body: Buffer.from(await res.arrayBuffer()), row: window[Symbol.for('cloudmoon.settings.v1')].reads.at(-1) };
    };
}

test('separate readers can use four authenticated versions without rolling back the current response', async t => {
    const deltas = createDeltaIndex();
    const { read } = fixture(t, { deltas });
    const scope = settingsScope({ profile: { handle: 'a' }, directories: { root: 'test' } });
    let bytes, calls = 0;
    function device() {
        const get = browserReader({
            addEventListener() {},
            async fetch(url, request) {
                assert.equal(url, '/api/settings/get');
                assert.equal(request.body, '{}');
                calls++;
                return read({ bytes, request });
            },
        }, scope);
        return async version => {
            bytes = Buffer.from(body);
            bytes.write('测试' + version, body.indexOf('合成数据') + 99999);
            const before = calls;
            const result = await get();
            assert.ok(bytes.equals(result.body));
            assert.equal(calls, before + 1);
            return result.row;
        };
    }
    const phone = device(), computer = device();
    assert.equal((await phone('01')).mode, 'full');
    const first = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    assert.equal((await computer('02')).mode, 'full');
    assert.equal((await phone('03')).match, 'history');
    assert.equal((await computer('04')).match, 'history');
    assert.equal((await computer('05')).match, 'latest');
    assert.equal(deltas.known(scope).length, 4);
    assert.equal(deltas.known(scope).includes(first), false);
    assert.deepEqual(deltas.known('other'), []);
});

test('cold server uses hints from a saved base and never trusts them without verifying the reconstructed bytes', async t => {
    const { read } = fixture(t);
    const scope = settingsScope({ profile: { handle: 'a' }, directories: { root: 'test' } });
    const bytes = Buffer.from(body);
    bytes.write('修改', body.indexOf('合成数据') + 99999);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const saved = { data: new Blob([bytes]), digest, fullBytes: 12000 };
    const indexedDB = { open() {
        const open = {};
        queueMicrotask(() => {
            open.result = { close() {}, transaction() {
                const tx = { objectStore: () => ({ get: () => ({ result: saved }) }) };
                queueMicrotask(() => tx.oncomplete());
                return tx;
            } };
            open.onsuccess();
        });
        return open;
    } };
    for (const corrupt of [false, true]) {
        let calls = 0;
        const get = browserReader({
            addEventListener() {},
            async fetch(url, request) {
                calls++;
                const response = await read({ bytes: body, request });
                if (!corrupt || calls > 1) return response;
                const data = new Uint8Array(await response.arrayBuffer());
                data[data.length - 1] ^= 1;
                return new Response(data, { headers: response.headers });
            },
        }, scope, { indexedDB, localStorage: { getItem: () => null } });
        const result = await get();
        assert.ok(result.body.equals(body));
        assert.equal(calls, corrupt ? 2 : 1);
        const { row } = result;
        assert.ok(row.hintBytes > 0 && row.hintBytes < 4096);
        if (corrupt) {
            assert.equal(row.reason, 'verify');
            assert.equal(row.match, 'attempted');
        } else {
            assert.equal(row.match, 'recovered');
            assert.equal(row.mode, 'delta');
            assert.equal(row.referenceBytes, 12000);
            assert.ok(row.reusedBytes > 0);
        }
    }
});
