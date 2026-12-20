import test from 'node:test';
import assert from 'node:assert/strict';
import { PerformanceConfigController } from '../modules/performance-config.js';

test('coalesces cloud status reads and reuses recent results during startup updates', async () => {
    let resolveResponse;
    let calls = 0;
    let time = 0;
    const controller = new PerformanceConfigController({
        now: () => time,
        fetchImpl: () => {
            calls += 1;
            return new Promise(resolve => { resolveResponse = resolve; });
        },
    });
    const first = controller.refresh();
    const concurrent = controller.refresh();
    assert.equal(calls, 1);
    resolveResponse(Response.json({ ok: true, restartRequired: true, settings: { lazyCharacters: true } }));
    assert.equal(await first, await concurrent);
    time = 1000;
    assert.equal((await controller.refresh()).settings.lazyCharacters, true);
    assert.equal(calls, 1);
    time = 5001;
    const expired = controller.refresh();
    assert.equal(calls, 2);
    resolveResponse(Response.json({ ok: true, settings: { lazyCharacters: false } }));
    assert.equal((await expired).restartRequired, true);
    const forced = controller.refresh({ force: true });
    assert.equal(calls, 3);
    resolveResponse(Response.json({ ok: true, settings: {} }));
    await forced;
});

test('does not repeatedly probe a missing server on each status update', async () => {
    let calls = 0;
    const controller = new PerformanceConfigController({ fetchImpl: async () => {
        calls += 1;
        return Response.json({ ok: false }, { status: 404 });
    } });
    await controller.refresh();
    assert.equal((await controller.refresh()).available, false);
    assert.equal(calls, 1);
});

test('a slow status read cannot overwrite a newer saved performance setting', async () => {
    let resolveRead;
    let calls = 0;
    const controller = new PerformanceConfigController({ fetchImpl: (_, options) => {
        calls += 1;
        if (options.method === 'POST') return Promise.resolve(Response.json({
            ok: true, restartRequired: true, settings: { lazyCharacters: true },
        }));
        return new Promise(resolve => { resolveRead = resolve; });
    } });
    const oldRead = controller.refresh();
    await controller.set('lazyCharacters', true);
    assert.equal((await controller.refresh()).settings.lazyCharacters, true);
    assert.equal(calls, 2);
    resolveRead(Response.json({ ok: true, settings: { lazyCharacters: false } }));
    assert.equal((await oldRead).settings.lazyCharacters, true);
    assert.equal(controller.status.restartRequired, true);
});

test('weak networks retry a transient GET once but never retry saves or authorization failures', async () => {
    let calls = 0;
    const controller = new PerformanceConfigController({ fetchImpl: async (_url, options) => {
        calls++;
        return calls === 2 ? Response.json({ ok: true, settings: {} }) : new Response('', { status: 503 });
    } });
    assert.equal((await controller.refresh()).available, true);
    assert.equal(calls, 2);
    await assert.rejects(controller.set('lazyCharacters', true));
    assert.equal(calls, 3);
    for (const status of [401, 403, 404, 429]) {
        controller.fetchImpl = async () => { calls++; return new Response('', { status }); };
        assert.equal((await controller.refresh({ force: true })).available, false);
    }
    assert.equal(calls, 7);
});

test('a server refusal pauses only optional work, respects Retry-After and never queues a replay', async t => {
    const { OptionalRequests, readStatus } = await import('../modules/status-read.js');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const data = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
    } });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
    });
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const requests = new OptionalRequests();
    let calls = 0;
    const fetchImpl = async () => {
        calls++;
        return calls === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': '180' } })
            : Response.json({ ok: true });
    };
    await readStatus(fetchImpl, '/health', { requests });
    const controller = new PerformanceConfigController({ requests, fetchImpl });
    assert.equal((await controller.refresh()).available, false);
    assert.equal(calls, 1);
    assert.deepEqual([...data.values()], ['181000']);
    t.mock.timers.tick(61000);
    assert.equal(new OptionalRequests().paused(), true);
    t.mock.timers.tick(119000);
    assert.equal(requests.paused(), false);
    assert.equal(calls, 1);
    assert.equal((await controller.refresh()).available, true);
    assert.equal(calls, 2);
});

test('metadata deadline covers the response body and cancellation prevents another attempt', async () => {
    const { readStatus } = await import('../modules/status-read.js');
    const owner = new AbortController();
    let calls = 0;
    const load = readStatus(async (_, { signal }) => {
        calls++;
        return { ok: true, json: () => new Promise((_, reject) => signal.addEventListener('abort', () => {
            owner.abort(); reject(signal.reason);
        })) };
    }, '/health', { timeout: 10, signal: owner.signal });
    await assert.rejects(load, { name: 'AbortError' });
    assert.equal(calls, 1);
});
