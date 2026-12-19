import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatSaveObserver } from '../modules/chat-save-observer.js';
import { CHAT_GUARD_STATES, snapshotFromServer } from '../modules/chat-guard-core.js';

const identity = { account: 'account', kind: 'character', avatar: 'alice.png', chatId: 'chat', characterName: 'Alice' };
const data = () => [{ chat_metadata: { integrity: 'id' } }, { mes: 'one', extra: { reasoning: 'r' } }];
const captured = () => ({ ...snapshotFromServer(identity, data()), protected: false });

function fixture(t, remoteData = data()) {
    const statuses = [], protectedSnapshots = [], requests = [];
    const observer = new ChatSaveObserver({ getRequestHeaders: () => ({ test: 'header' }),
        fetchImpl: async (url, init) => { requests.push({ url, init }); return { ok: true, status: 200, json: async () => structuredClone(remoteData) }; },
        onStatus: status => statuses.push(status),
        protectSnapshot: async (...args) => protectedSnapshots.push(args) });
    t.after(() => observer.stop());
    return { observer, statuses, protectedSnapshots, requests };
}

test('manual check confirms only an exact server match', async t => {
    const f = fixture(t);
    const result = await f.observer.check(captured());
    assert.equal(result.state, CHAT_GUARD_STATES.SAVED);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.SAVED);
    assert.ok(f.statuses.at(-1).confirmedAt);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].init.headers.test, 'header');
    assert.equal(f.protectedSnapshots.length, 0);
});

test('manual check protects versions when the server differs or cannot be read', async t => {
    const mismatch = fixture(t, [{ chat_metadata: { integrity: 'id' } }, { mes: 'old' }]);
    await mismatch.observer.check(captured());
    assert.equal(mismatch.statuses.at(-1).state, CHAT_GUARD_STATES.CONFLICT);
    assert.equal(mismatch.protectedSnapshots.length, 1);

    const unreadable = fixture(t);
    unreadable.observer.fetchImpl = async () => { throw new Error('offline'); };
    await unreadable.observer.check(captured());
    assert.equal(unreadable.statuses.at(-1).state, CHAT_GUARD_STATES.UNKNOWN);
    assert.match(unreadable.statuses.at(-1).detail, /offline/);
    assert.equal(unreadable.protectedSnapshots.length, 1);
});

test('discards stale verification responses after a newer target check', async t => {
    const f = fixture(t);
    const releases = [];
    f.observer.fetchImpl = () => new Promise(resolve => { releases.push(() => resolve({ ok: true, json: async () => data() })); });
    const pending = f.observer.check(captured());
    await new Promise(resolve => setImmediate(resolve));
    const newer = f.observer.check(captured());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(releases.length, 2);
    releases.forEach(release => release());
    const [oldResult, newResult] = await Promise.all([pending, newer]);
    assert.equal(oldResult.stale, true);
    assert.notEqual(newResult.state, undefined);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.SAVED);
});

test('verification timeout aborts only the read and leaves save result unknown', async t => {
    const f = fixture(t); f.observer.timeoutMs = 5;
    f.observer.fetchImpl = (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const result = await f.observer.check(captured());
    assert.equal(result.state, CHAT_GUARD_STATES.UNKNOWN);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.UNKNOWN);
    assert.match(f.statuses.at(-1).detail, /aborted/);
});

test('editing or stopping during a manual comparison drops its late confirmation', async t => {
    for (const action of ['invalidate', 'stop']) {
        const f = fixture(t);
        const snapshot = captured();
        const pending = f.observer.check(snapshot);
        f.observer[action](snapshot.key);
        assert.equal((await pending).stale, true);
        assert.equal(f.statuses.length, 0);
    }
});
