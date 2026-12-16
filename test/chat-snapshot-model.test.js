import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotRecord, reconstructSnapshot, recoveryVersions, snapshotPrunePlan } from '../modules/chat-snapshot-model.js';
import { snapshotFromServer, snapshotHash } from '../modules/chat-guard-core.js';

const identity = { account: 'account', kind: 'character', avatar: 'alice.png', chatId: 'chat' };
const snapshot = messages => ({ ...snapshotFromServer(identity, [{ chat_metadata: { integrity: 'id' } }, ...messages]) });
const record = (id, messages, parent = null, extra = {}) => createSnapshotRecord({ snapshot: snapshot(messages), parent, id, now: Number(id.replace(/\D/g, '')) || 1,
    checkpoint: !parent || extra.checkpoint, changes: extra.changes ?? [], ...extra });

test('reconstructs delta chains without losing swipes, metadata or extra fields', () => {
    const base = record('r1', [{ mes: 'one', swipes: ['one', '1'], extra: { reasoning: 'a' } }]);
    const parent = { ...base, checkpoint: true };
    const delta = createSnapshotRecord({ snapshot: snapshot([{ mes: 'edited', extra: { reasoning: 'b' } }, { mes: 'two' }]), parent,
        id: 'r2', now: 2, changes: [{ index: 0, message: { mes: 'edited', extra: { reasoning: 'b' } } }, { index: 1, message: { mes: 'two' } }] });
    const restored = reconstructSnapshot(delta, new Map([[base.id, base], [delta.id, delta]]));
    assert.equal(restored.messages.length, 2);
    assert.equal(restored.messages[0].extra.reasoning, 'b');
    assert.equal(restored.header.chat_metadata.integrity, 'id');
    const truncated = { ...delta, id: 'r3', parentId: delta.id, length: 1, changes: [] };
    assert.equal(reconstructSnapshot(truncated, new Map([[base.id, base], [delta.id, delta], [truncated.id, truncated]])).messages.length, 1);
    assert.throws(() => reconstructSnapshot(delta, new Map([[delta.id, delta]])), /检查点缺失/);
});

test('ordinary retention keeps recent history and every ancestor required for reconstruction', () => {
    const records = [record('r1', [{ mes: '1' }])];
    for (let i = 2; i <= 12; i++) records.push(record(`r${i}`, [{ mes: String(i) }], records.at(-1), { changes: [], checkpoint: i === 9 }));
    const plan = snapshotPrunePlan(records, { perChat: 3, totalBytes: 1e9 });
    assert.equal(plan.keep.has('r9'), true, 'the retained delta checkpoint must remain');
    assert.equal(plan.keep.has('r12'), true);
    assert.ok(plan.remove.includes('r2'));
    for (const kept of records.filter(item => plan.keep.has(item.id) && !item.checkpoint)) {
        assert.doesNotThrow(() => reconstructSnapshot(kept, new Map(records.filter(item => plan.keep.has(item.id)).map(item => [item.id, item]))));
    }
});

test('protected failure/conflict copies and latest versions survive capacity cleanup', () => {
    const records = [record('r1', [{ mes: '1' }]), record('r2', [{ mes: '2' }], null, { checkpoint: true, protected: true }),
        record('r3', [{ mes: '3' }], null, { checkpoint: true })];
    const plan = snapshotPrunePlan(records, { perChat: 1, totalBytes: 1 });
    assert.equal(plan.keep.has('r2'), true);
    assert.equal(plan.keep.has('r3'), true);
    assert.equal(plan.overCapacity, true);
    assert.equal(plan.remove.includes('r2'), false);
    const clear = snapshotPrunePlan(records, { keepLatestOnly: true });
    assert.equal(clear.keep.has('r2'), true);
    assert.equal(clear.keep.has('r3'), true);
    assert.ok(clear.remove.includes('r1'));
});

test('full records bound JSONL size and deltas avoid storing the whole message array', async () => {
    const base = record('r1', [{ mes: 'x'.repeat(10000) }]);
    const nextSnapshot = snapshot([{ mes: 'x'.repeat(10000) }, { mes: 'new' }]);
    const delta = createSnapshotRecord({ snapshot: nextSnapshot, parent: base, id: 'r2', now: 2,
        hash: await snapshotHash(nextSnapshot), changes: [{ index: 1, message: { mes: 'new' } }] });
    assert.equal(delta.messages, undefined);
    assert.ok(delta.bytes < base.bytes / 2);
});

test('write sequence, not an older device timestamp, determines the latest retained version', () => {
    const older = record('r1', [{ mes: 'newer content written first' }]);
    older.createdAt = 999999; older.sequence = 1;
    const newer = record('r2', [{ mes: 'stale content written last' }]);
    newer.createdAt = 1; newer.sequence = 2;
    const plan = snapshotPrunePlan([older, newer], { perChat: 1, totalBytes: 1e9 });
    assert.equal(plan.keep.has('r2'), true);
    assert.ok(plan.remove.includes('r1'));
});

test('capacity pruning never leaves an ordinary delta without its checkpoint', () => {
    const base = record('r1', [{ mes: 'first' }]);
    const delta = record('r2', [{ mes: 'first' }], base);
    const latest = record('r3', [{ mes: 'latest' }]);
    const plan = snapshotPrunePlan([base, delta, latest], { totalBytes: latest.bytes + delta.bytes });
    assert.ok(plan.keep.has(latest.id));
    assert.ok(!plan.keep.has(delta.id) || plan.keep.has(base.id));
    assert.equal(plan.overCapacity, false);
});

test('keep two ordinary versions per chat plus protected copies and release obsolete dependencies', () => {
    const base = record('r1', []);
    const versions = [base, record('r2', [], base), record('r3', []),
        record('r7', [], null, { protected: true }), { ...record('r8', []), key: 'other' }];
    assert.deepEqual(recoveryVersions([...versions].reverse()).map(row => row.id), ['r8', 'r7', 'r3', 'r2']);
    assert.deepEqual(snapshotPrunePlan(versions).remove, []);
    versions.push(record('r9', []));
    assert.deepEqual(snapshotPrunePlan(versions).remove, ['r1', 'r2']);
    assert.deepEqual(snapshotPrunePlan(versions, { keepLatestOnly: true }).keep, new Set(['r9', 'r8', 'r7']));
});
