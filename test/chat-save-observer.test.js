import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatSaveObserver } from '../modules/chat-save-observer.js';
import { CHAT_GUARD_STATES, snapshotFromServer } from '../modules/chat-guard-core.js';

const identity = { account: 'account', kind: 'character', avatar: 'alice.png', chatId: 'chat', characterName: 'Alice' };
const data = () => [{ chat_metadata: { integrity: 'id' } }, { mes: 'one', extra: { reasoning: 'r' } }];
const captured = () => ({ ...snapshotFromServer(identity, data()), protected: false });

function fixture(t, remoteData = data()) {
    const statuses = [], protectedSnapshots = [], requests = [];
    const context = { saveChat: async () => 'native-result' };
    const host = { getContext: () => ({ ...context }) };
    const observer = new ChatSaveObserver({ getContext: host.getContext, getRequestHeaders: () => ({ test: 'header' }),
        fetchImpl: async (url, init) => { requests.push({ url, init }); return { ok: true, status: 200, json: async () => structuredClone(remoteData) }; },
        onStatus: status => statuses.push(status), captureForSave: () => captured(),
        protectSnapshot: async (...args) => protectedSnapshots.push(args) });
    assert.equal(observer.start(host), true);
    t.after(() => observer.stop());
    return { observer, host, statuses, protectedSnapshots, requests };
}

test('confirms a native-resolved save only after exact server content verification', async t => {
    const f = fixture(t);
    const result = await f.host.getContext().saveChat();
    assert.equal(result, 'native-result');
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.SAVED);
    assert.ok(f.statuses.at(-1).confirmedAt);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].init.headers.test, 'header');
    assert.equal(f.protectedSnapshots.length, 0);
});

test('does not trust a resolved native save when the server differs or cannot be read', async t => {
    const mismatch = fixture(t, [{ chat_metadata: { integrity: 'id' } }, { mes: 'old' }]);
    await mismatch.host.getContext().saveChat();
    assert.equal(mismatch.statuses.at(-1).state, CHAT_GUARD_STATES.CONFLICT);
    assert.equal(mismatch.protectedSnapshots.length, 1);

    const unreadable = fixture(t);
    unreadable.observer.fetchImpl = async () => { throw new Error('offline'); };
    await unreadable.host.getContext().saveChat();
    assert.equal(unreadable.statuses.at(-1).state, CHAT_GUARD_STATES.UNKNOWN);
    assert.match(unreadable.statuses.at(-1).detail, /offline/);
    assert.equal(unreadable.protectedSnapshots.length, 1);
});

test('a thrown request can still be confirmed when the server wrote it; native arguments and errors are preserved', async t => {
    const original = captured();
    let calls = 0, received;
    const f = fixture(t);
    f.host.getContext = () => ({ async saveChat(...args) { calls++; received = { this: this, args }; throw new Error('save failed'); } });
    f.observer.stop(); f.observer.start(f.host);
    await assert.rejects(f.host.getContext().saveChat({ chatName: 'chat' }), /save failed/);
    assert.equal(calls, 1); assert.equal(received.args.length, 1);
    assert.equal(received.args[0].force, undefined);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.SAVED);
    assert.equal(f.protectedSnapshots.length, 0);
    assert.deepEqual(original.messages, captured().messages);
});

test('a thrown request with an unreadable server is unknown, protected and never retried', async t => {
    let saves = 0;
    const f = fixture(t);
    f.host.getContext = () => ({ async saveChat() { saves++; throw new Error('client disconnected'); } });
    f.observer.stop(); f.observer.start(f.host);
    f.observer.fetchImpl = async () => { throw new Error('still offline'); };
    await assert.rejects(f.host.getContext().saveChat(), /client disconnected/);
    assert.equal(saves, 1);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.UNKNOWN);
    assert.equal(f.protectedSnapshots.length, 1);
});

test('discards stale verification responses after a newer target check', async t => {
    const f = fixture(t);
    const releases = [];
    f.observer.fetchImpl = () => new Promise(resolve => { releases.push(() => resolve({ ok: true, json: async () => data() })); });
    const pending = f.host.getContext().saveChat();
    await new Promise(resolve => setImmediate(resolve));
    const newer = f.observer.check(captured());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(releases.length, 2);
    releases.forEach(release => release());
    const [oldResult, newResult] = await Promise.all([pending, newer]);
    assert.equal(oldResult, 'native-result');
    assert.notEqual(newResult.state, undefined);
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.SAVED);
});

test('verification timeout aborts only the read and leaves save result unknown', async t => {
    const f = fixture(t); f.observer.timeoutMs = 5;
    f.observer.fetchImpl = (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const result = await f.host.getContext().saveChat();
    assert.equal(result, 'native-result');
    assert.equal(f.statuses.at(-1).state, CHAT_GUARD_STATES.UNKNOWN);
    assert.match(f.statuses.at(-1).detail, /aborted/);
});

test('stop restores the original context API and does not delete recovery data', () => {
    const observer = new ChatSaveObserver({});
    const host = { getContext: () => ({}) };
    const original = host.getContext;
    observer.start(host); const wrapped = host.getContext;
    assert.notEqual(wrapped, observer.originalGetContext);
    observer.stop(); assert.equal(host.getContext, original);
    assert.equal(observer.started, false);
});
