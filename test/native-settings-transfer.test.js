import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { attachSettingsTransfer } from '../server/native-settings-transfer.js';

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
        method = 'POST', baseUrl = '/api/settings', abort, existing } = {}) {
        const req = { method, baseUrl, headers: { 'accept-encoding': encoding }, user: { profile: { handle: account }, directories: { root: 'test' } } };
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
