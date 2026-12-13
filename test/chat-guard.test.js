import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatGuard } from '../modules/chat-guard.js';
import { createSnapshotRecord, reconstructSnapshot, snapshotPrunePlan, snapshotUsage } from '../modules/chat-snapshot-model.js';
import { snapshotFromServer, snapshotHash } from '../modules/chat-guard-core.js';

class MemoryStore {
    constructor() { this.records = []; this.db = true; }
    async open() { this.db = true; }
    close() { this.db = false; }
    async latest(key) { return this.records.filter(item => item.key === key).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null; }
    async append(record) {
        if (this.failure) throw this.failure;
        this.records.push(record);
        const plan = snapshotPrunePlan(this.records);
        this.records = this.records.filter(item => plan.keep.has(item.id));
        return { record, bytes: plan.bytes, overCapacity: plan.overCapacity };
    }
    async update(id, patch) { const index = this.records.findIndex(item => item.id === id); if (index < 0) return null; this.records[index] = { ...this.records[index], ...patch }; return this.records[index]; }
    async list() { return [...this.records].sort((a, b) => b.createdAt - a.createdAt); }
    async read(id) { return reconstructSnapshot(this.records.find(item => item.id === id), new Map(this.records.map(item => [item.id, item]))); }
    async usage() { return snapshotUsage(this.records); }
    async clearOrdinary() { const plan = snapshotPrunePlan(this.records, { keepLatestOnly: true }); const count = plan.remove.length; this.records = this.records.filter(item => plan.keep.has(item.id)); return count; }
}

const identity = { account: '', kind: 'character', avatar: 'alice.png', chatId: 'chat', characterName: 'Alice' };
function context(messages = [{ mes: 'hello', extra: { reasoning: 'raw' } }]) {
    return { characterId: 0, groupId: null, chatId: 'chat', characters: [{ avatar: 'alice.png', name: 'Alice' }],
        chatMetadata: { integrity: 'id' }, chat: structuredClone(messages), saveChat: async () => undefined };
}
function fixture(t, current = context()) {
    const handlers = new Map(), notices = [];
    const eventSource = { on(name, callback) { handlers.set(name, [...(handlers.get(name) ?? []), callback]); },
        removeListener(name, callback) { handlers.set(name, (handlers.get(name) ?? []).filter(item => item !== callback)); } };
    const store = new MemoryStore();
    const guard = new ChatGuard({ eventSource, eventTypes: Object.fromEntries(['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED',
        'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'GENERATION_ENDED', 'CHAT_CHANGED'].map(key => [key, key])),
        getContext: () => current, getRequestHeaders: () => ({}), getAccountHandle: async () => 'default-user',
        scheduler: { schedule: callback => callback() }, store, host: { getContext: () => current },
        fetchImpl: async () => ({ ok: true, json: async () => [{ chat_metadata: current.chatMetadata }, ...current.chat] }),
        toastr: { error: (...args) => notices.push(args), warning: (...args) => notices.push(args) } });
    t.after(async () => { guard.stop(); await guard.queue; });
    return { guard, store, handlers, notices, current };
}

test('captures raw event data incrementally and confirms only an exact server match', async t => {
    const f = fixture(t); assert.equal(await f.guard.start(), true); await f.guard.queue;
    const initial = f.store.records[0];
    assert.equal(initial.checkpoint, true);
    f.current.chat.push({ mes: 'new', swipes: ['new', 'alternative'], extra: { reasoning: 'thinking', api_key: 'secret' } });
    f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    const checked = await f.guard.checkNow();
    assert.equal(checked.state, 'saved');
    const records = f.store.records;
    assert.equal(records.some(record => !record.checkpoint && record.messages === undefined), true);
    const latest = await f.store.read((await f.store.latest(records[0].key)).id);
    assert.equal(latest.messages[1].extra.reasoning, 'thinking');
    assert.equal(latest.messages[1].extra.api_key, undefined);
    assert.ok(latest.hash);
    assert.equal(JSON.stringify(f.store.records).includes('secret'), false);
});

test('a greeting or ambiguous server load never overwrites the last valid local snapshot', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    const first = f.store.records[0]; const originalHash = first.hash;
    f.current.chat = [{ mes: 'greeting only' }];
    f.guard.captureLoad('chat-load'); await f.guard.queue;
    assert.equal(f.store.records.find(record => record.id === first.id).protected, true);
    assert.equal(f.store.records.length, 2);
    assert.equal((await f.store.read(first.id)).messages[0].extra.reasoning, 'raw');
    assert.equal(f.store.records.find(record => record.id === first.id).hash, originalHash);
    assert.equal(f.guard.getStatus().state, 'conflict');
});

test('late async work retains its captured identity and cannot mix two chat files', async t => {
    const current = context(); const f = fixture(t, current);
    await f.guard.start(); await f.guard.queue;
    const other = context([{ mes: 'other chat' }]); other.chatId = 'other';
    Object.assign(f.current, other);
    let release;
    f.store.latest = key => key.includes('"other"') ? new Promise(resolve => { release = () => resolve(null); }) : Promise.resolve(null);
    f.guard.captureLoad('chat-load');
    f.guard.captureMutation('MESSAGE_EDITED', 0);
    await new Promise(resolve => setImmediate(resolve)); release(); await f.guard.queue;
    const keys = new Set(f.store.records.map(record => record.identity.chatId));
    assert.deepEqual(keys, new Set(['chat', 'other']));
    const otherRecord = f.store.records.find(record => record.identity.chatId === 'other');
    const otherSnapshot = await f.store.read(otherRecord.id);
    assert.equal(otherSnapshot.messages[0].mes, 'other chat');
});

test('legal deletion truncates the local version without treating fewer messages as a win', async t => {
    const f = fixture(t, context([{ mes: 'one' }, { mes: 'two' }])); await f.guard.start(); await f.guard.queue;
    f.current.chat.pop(); f.guard.captureMutation('MESSAGE_DELETED', 1);
    assert.equal(f.guard.drafts.get(f.store.records[0].key).snapshot.messages.length, 1);
    await f.guard.captureForSave(f.current, 'delete');
    const latest = await f.store.latest((await f.store.list())[0].key);
    assert.equal(latest.length, 1);
    assert.equal((await f.store.read(latest.id)).messages[0].mes, 'one');
});

test('quota failure keeps the dirty draft and existing snapshots for a later export', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    const original = f.store.records[0];
    f.current.chat.push({ mes: 'important' }); f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    f.store.failure = new Error('QuotaExceededError');
    await f.guard.captureForSave(f.current, 'save-start');
    assert.equal(f.store.records[0].id, original.id);
    assert.equal(f.guard.getStatus().storageError, 'QuotaExceededError');
    assert.equal(f.guard.drafts.get(original.key).snapshot.messages.length, 2);
    assert.equal(f.notices.length > 0, true);
});

test('stop removes listeners and timers without deleting persisted recovery records', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    const count = f.store.records.length;
    f.guard.stop(); await f.guard.queue;
    assert.equal(f.store.records.length, count);
    assert.equal([...f.handlers.values()].every(callbacks => callbacks.length === 0), true);
    assert.equal(f.guard.started, false);
});
