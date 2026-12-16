import { SNAPSHOT_HASH_VERSION, snapshotToJsonl } from './chat-guard-core.js';

export const SNAPSHOT_LIMITS = Object.freeze({ perChat: 2, totalBytes: 160 * 1024 * 1024, checkpointInterval: 1 });

export function applySnapshotChanges(base, record) {
    return { ...base, header: record.header, messages: applyChanges(base.messages, record.changes, record.length) };
}

export function applyChanges(messages, changes, length) {
    const output = messages.slice();
    for (const { index, message } of changes ?? []) {
        if (!Number.isInteger(index) || index < 0) throw new Error('快照消息索引无效');
        if (message === null) output.splice(index, 1);
        else output[index] = message;
    }
    if (!Number.isInteger(length) || length < 0) throw new Error('快照消息数量无效');
    output.length = length;
    return output;
}

export function reconstructSnapshot(record, recordsById) {
    if (!record) throw new Error('恢复快照不存在');
    if (record.checkpoint) return { identity: record.identity, key: record.key, header: record.header,
        messages: record.messages, recordId: record.id, hash: record.hash };
    const chain = [];
    let current = record;
    while (current && !current.checkpoint) {
        chain.push(current);
        current = recordsById.get(current.parentId);
    }
    if (!current?.checkpoint || current.id !== record.baseId) throw new Error('快照完整检查点缺失，已停止恢复');
    let snapshot = reconstructSnapshot(current, recordsById);
    for (const delta of chain.reverse()) snapshot = { ...applySnapshotChanges(snapshot, delta), recordId: record.id, hash: record.hash };
    return snapshot;
}

export function createSnapshotRecord({ snapshot, parent = null, reason, checkpoint = false, changes = [],
    protected: protectedSnapshot = false, id, now = Date.now(), hash }) {
    if (!snapshot?.key || !snapshot.identity || !Array.isArray(snapshot.messages)) throw new Error('快照身份或消息无效');
    if (!checkpoint && !parent) throw new Error('增量快照缺少父版本');
    const full = checkpoint || !parent;
    const record = {
        schema: 1, id: id ?? globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`,
        key: snapshot.key, identity: snapshot.identity, createdAt: now, reason, hashVersion: SNAPSHOT_HASH_VERSION,
        parentId: full ? null : parent.id, baseId: full ? null : (parent.baseId ?? parent.id),
        checkpoint: full, protected: protectedSnapshot === true, confirmedAt: null,
        header: snapshot.header, hash, length: snapshot.messages.length,
        messages: full ? snapshot.messages : undefined,
        changes: full ? undefined : changes,
        bytes: 0,
    };
    record.bytes = new TextEncoder().encode(full ? snapshotToJsonl(snapshot) : JSON.stringify({
        header: record.header, changes: record.changes, length: record.length,
    })).byteLength + 512;
    return record;
}

// Both the recovery list and pruning use newest-first order. A protected
// copy never consumes an ordinary slot. Dependencies are retained separately.
export function recoveryVersions(newest, perChat = SNAPSHOT_LIMITS.perChat, keepLatestOnly = false) {
    const counts = new Map();
    return newest.filter(record => {
        const count = counts.get(record.key) ?? 0;
        if (!keepLatestOnly && record.protected) return true;
        counts.set(record.key, count + 1);
        return record.protected || count < (keepLatestOnly ? 1 : Math.max(1, perChat));
    });
}

export function snapshotPrunePlan(records, { perChat = SNAPSHOT_LIMITS.perChat, totalBytes = SNAPSHOT_LIMITS.totalBytes,
    keepLatestOnly = false } = {}) {
    const byId = new Map(records.map(record => [record.id, record]));
    const newest = [...records].sort((a, b) => snapshotOrder(b) - snapshotOrder(a));
    const keep = new Set();
    const seen = new Set();
    const ordinary = [];
    let bytes = 0;

    // A delta is useful only together with the entire chain back to its checkpoint.
    function retain(record, required) {
        const chain = new Set();
        let cost = 0;
        while (record && !keep.has(record.id) && !chain.has(record.id)) {
            chain.add(record.id);
            cost += record.bytes || 0;
            record = byId.get(record.parentId);
        }
        if (!required && bytes + cost > totalBytes) return;
        for (const id of chain) keep.add(id);
        bytes += cost;
    }

    for (const record of recoveryVersions(newest, perChat, keepLatestOnly)) {
        if (!seen.has(record.key) || record.protected) retain(record, true);
        else ordinary.push(record);
        seen.add(record.key);
    }
    for (const record of ordinary) retain(record, false);
    return { keep, remove: records.filter(record => !keep.has(record.id)).map(record => record.id),
        bytes, overCapacity: bytes > totalBytes };
}

export function snapshotOrder(record) { return record.sequence ?? record.createdAt ?? 0; }

export function snapshotUsage(records) {
    return records.reduce((sum, record) => sum + (record.bytes || 0), 0);
}
