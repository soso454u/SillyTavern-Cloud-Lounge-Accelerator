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
    const host = { getContext: () => current };
    const guard = new ChatGuard({ eventSource, eventTypes: Object.fromEntries(['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED',
        'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'GENERATION_ENDED', 'CHAT_CHANGED'].map(key => [key, key])),
        getContext: () => host.getContext(), getRequestHeaders: () => ({}), getAccountHandle: async () => 'default-user',
        scheduler: { schedule: callback => callback() }, store,
        fetchImpl: async () => ({ ok: true, json: async () => [{ chat_metadata: current.chatMetadata }, ...current.chat] }),
        toastr: { error: (...args) => notices.push(args), warning: (...args) => notices.push(args) } });
    t.after(async () => { guard.stop(); await guard.queue; });
    return { guard, store, handlers, notices, current, host };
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

test('chat switch flushes the previous dirty draft instead of cancelling its timer', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    f.current.chat.push({ mes: 'must survive switch' }); f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    const other = context([{ mes: 'other' }]); other.chatId = 'other'; Object.assign(f.current, other);
    f.guard.captureLoad('chat-load'); await f.guard.queue;
    const oldRecord = f.store.records.find(record => record.identity.chatId === 'chat' && record.length === 2);
    assert.ok(oldRecord);
    assert.equal((await f.store.read(oldRecord.id)).messages[1].mes, 'must survive switch');
});

test('a mutation arriving during an async write remains dirty for the next checkpoint', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    f.current.chat.push({ mes: 'first' }); f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    const originalAppend = f.store.append.bind(f.store); let release, entered;
    const enteredWrite = new Promise(resolve => { entered = resolve; });
    f.store.append = async record => { entered(); await new Promise(resolve => { release = resolve; }); return originalAppend(record); };
    const writing = f.guard.captureForSave(f.current, 'save-start');
    await enteredWrite;
    f.current.chat.push({ mes: 'during write' }); f.guard.captureMutation('MESSAGE_RECEIVED', 2);
    release(); await writing;
    const draft = f.guard.drafts.get(f.store.records[0].key);
    assert.equal(draft.dirty, true);
    assert.equal(draft.changes.get(2).mes, 'during write');
    f.store.append = originalAppend;
    await f.guard.captureForSave(f.current, 'next-checkpoint');
    const latest = await f.store.latest(draft.snapshot.key);
    assert.equal(latest.length, 3);
    assert.equal((await f.store.read(latest.id)).messages[2].mes, 'during write');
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

test('send, edit, swipe and generation completion preserve full raw candidate data', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    f.current.chat.push({ mes: 'user' }); f.guard.captureMutation('MESSAGE_SENT', 1);
    f.current.chat.push({ mes: 'v1', swipes: ['v1'], swipe_id: 0, extra: { reasoning: 'first' } });
    f.guard.captureMutation('MESSAGE_RECEIVED', 2);
    f.current.chat[2].swipes.push('v2'); f.current.chat[2].swipe_id = 1; f.current.chat[2].mes = 'v2';
    f.current.chat[2].extra.reasoning = 'second'; f.guard.captureMutation('MESSAGE_SWIPED', 2);
    f.current.chat[2].extra.edited = true; f.guard.captureMutation('MESSAGE_EDITED', 2);
    f.guard.captureMutation('GENERATION_ENDED');
    const snapshot = await f.guard.captureForSave(f.current, 'events');
    assert.equal(snapshot.messages.length, 3);
    assert.deepEqual(snapshot.messages[2].swipes, ['v1', 'v2']);
    assert.equal(snapshot.messages[2].extra.reasoning, 'second');
    assert.equal(snapshot.messages[2].extra.edited, true);
    assert.equal(f.handlers.has('STREAM_TOKEN_RECEIVED'), false);
});

test('group and branch chats remain isolated and missing account capability fails closed', async t => {
    const group = context([{ mes: 'group raw' }]);
    group.characterId = null; group.groupId = 'g1'; group.chatId = 'group-file'; group.groups = [{ id: 'g1', name: 'Group' }];
    const f = fixture(t, group); await f.guard.start(); await f.guard.queue;
    assert.equal(f.store.records[0].identity.kind, 'group');
    assert.equal(f.store.records[0].identity.groupId, 'g1');
    const branch = context([{ mes: 'branch' }]); branch.chatId = 'branch-file';
    Object.assign(f.current, branch); f.guard.captureLoad('chat-load'); await f.guard.queue;
    assert.deepEqual(new Set(f.store.records.map(record => record.identity.chatId)), new Set(['group-file', 'branch-file']));

    const unsupported = fixture(t); unsupported.guard.getAccountHandle = async () => { throw new Error('unsupported'); };
    assert.equal(await unsupported.guard.start(), false);
    assert.equal(unsupported.store.records.length, 0);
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
    assert.equal(f.guard.currentSnapshot().messages[1].mes, 'important');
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

test('an immediate restart waits for the previous stop flush and does not close the new session', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    f.current.chat.push({ mes: 'before restart' }); f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    const originalAppend = f.store.append.bind(f.store); let release, entered;
    const enteredWrite = new Promise(resolve => { entered = resolve; });
    f.store.append = async record => { entered(); await new Promise(resolve => { release = resolve; }); return originalAppend(record); };
    const stopping = f.guard.stop(); await enteredWrite;
    const restarting = f.guard.start();
    let restarted = false; void restarting.then(() => { restarted = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(restarted, false);
    release(); await stopping; assert.equal(await restarting, true); await f.guard.queue;
    assert.equal(f.store.db, true);
    assert.equal(f.guard.started, true);
    assert.ok(f.store.records.some(record => record.length === 2));
});

test('empty or greeting-only memory requires an unverified export warning', async t => {
    const f = fixture(t, context([{ mes: 'one' }, { mes: 'two' }])); await f.guard.start(); await f.guard.queue;
    f.current.chat = [{ mes: 'greeting' }]; f.guard.captureLoad('chat-load'); await f.guard.queue;
    const assessment = await f.guard.assessCurrentSnapshot();
    assert.ok(assessment.warnings.some(message => message.includes('一条消息')));
    f.current.chat = []; f.guard.captureLoad('chat-load'); await f.guard.queue;
    const empty = await f.guard.assessCurrentSnapshot();
    assert.ok(empty.warnings.some(message => message.includes('没有任何消息')));
    assert.ok(empty.warnings.some(message => message.includes('无法证明内存完整')));
});

test('pagehide immediately queues dirty drafts without waiting for a frame or the debounce timer', async t => {
    const listeners = new Map();
    const documentListeners = new Map();
    const f = fixture(t);
    f.guard.w = { setTimeout, clearTimeout, document: { hidden: false,
        addEventListener: (name, callback) => documentListeners.set(name, callback),
        removeEventListener: name => documentListeners.delete(name) },
        addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) };
    f.guard.scheduler = { schedule: () => { throw new Error('pagehide must not wait for a frame'); } };
    await f.guard.start(); await f.guard.queue;
    f.current.chat.push({ mes: 'last before close' }); f.guard.captureMutation('MESSAGE_RECEIVED', 1);
    listeners.get('pagehide')(); await f.guard.queue;
    const latest = await f.store.latest(f.store.records[0].key);
    assert.equal(latest.length, 2);
    assert.equal(latest.reason, 'pagehide');
});

test('a corrupt latest chain is isolated while valid memory receives a new full checkpoint', async t => {
    const f = fixture(t); await f.guard.start(); await f.guard.queue;
    const original = f.store.records[0];
    f.store.read = async () => { throw new Error('damaged snapshot'); };
    f.current.chat = [{ mes: 'valid memory after corruption' }]; f.guard.captureLoad('chat-load'); await f.guard.queue;
    assert.equal(f.store.records.find(record => record.id === original.id).protected, true);
    const replacement = f.store.records.find(record => record.id !== original.id);
    assert.equal(replacement.checkpoint, true);
    assert.equal(replacement.parentId, null);
    assert.equal(replacement.messages[0].mes, 'valid memory after corruption');
    assert.match(f.guard.getStatus().storageError, /damaged snapshot/);
});

test('retention pressure stays in the panel without generating warnings or storage errors', t => {
    const { guard, notices } = fixture(t);
    const bytes = 170 * 1024 * 1024;
    for (let i = 0; i < 3; i++) guard.afterUsage({ bytes, overCapacity: true });
    assert.equal(guard.getStatus().retentionBytes, 160 * 1024 * 1024);
    assert.equal(guard.getStatus().bytes, bytes);
    assert.equal(guard.getStatus().storageError, '');
    assert.deepEqual(notices, []);
    guard.onStorageUnavailable('QuotaExceededError');
    guard.afterUsage({ bytes, overCapacity: true });
    assert.equal(guard.getStatus().storageError, 'QuotaExceededError');
    assert.equal(notices.length, 1);
});

test('disable during native account lookup cannot install save hooks or reopen storage', async t => {
    const { guard, store, handlers } = fixture(t);
    let release;
    guard.getAccountHandle = () => new Promise(resolve => { release = resolve; });
    const starting = guard.start();
    await guard.stop();
    release('fixture-user');
    assert.equal(await starting, false);
    assert.equal(store.db, false);
    assert.equal(handlers.size, 0);
    assert.equal(guard.account ?? null, null);
});

test('stop drains captured work even when no draft is dirty', async t => {
    const { guard, store } = fixture(t);
    await guard.start();
    await guard.queue;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let openDuringWrite;
    guard.enqueue(async () => { await gate; openDuringWrite = store.db; });
    const stopping = guard.stop();
    await new Promise(resolve => setImmediate(resolve));
    release();
    await stopping;
    assert.equal(openDuringWrite, true);
    assert.equal(store.db, false);
});

test('enabling ChatGuard leaves native context, save identity, rejection and request count intact', async t => {
    const f = fixture(t);
    let calls = 0, reads = 0;
    const failure = new Error('native failure');
    const save = f.current.saveChat = () => { calls++; return Promise.reject(failure); };
    const { host } = f;
    const { getContext } = host;
    const previous = globalThis.SillyTavern;
    globalThis.SillyTavern = host;
    t.after(() => {
        if (previous === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previous;
    });
    f.guard.observer.fetchImpl = async () => { reads++; throw new Error('unexpected read'); };
    assert.equal(await f.guard.start(), true);
    assert.equal(host.getContext, getContext);
    assert.equal(host.getContext().saveChat, save);
    await assert.rejects(host.getContext().saveChat(), error => error === failure);
    assert.equal(calls, 1);
    assert.equal(reads, 0);
});
