import { SNAPSHOT_HASH_VERSION, snapshotToJsonl } from './chat-guard-core.js';

export const SNAPSHOT_LIMITS = Object.freeze({ perChat: 8, totalBytes: 80 * 1024 * 1024, checkpointInterval: 8 });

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

function ancestors(record, recordsById, keep) {
    let current = record;
    while (current && !keep.has(current.id)) {
        keep.add(current.id);
        current = recordsById.get(current.parentId);
    }
}

export function snapshotPrunePlan(records, { perChat = SNAPSHOT_LIMITS.perChat, totalBytes = SNAPSHOT_LIMITS.totalBytes,
    keepLatestOnly = false } = {}) {
    const byId = new Map(records.map(record => [record.id, record]));
    const byChat = new Map();
    for (const record of records) {
        if (!byChat.has(record.key)) byChat.set(record.key, []);
        byChat.get(record.key).push(record);
    }
    const keep = new Set();
    for (const chatRecords of byChat.values()) {
        chatRecords.sort((a, b) => snapshotOrder(b) - snapshotOrder(a));
        const latest = chatRecords.slice(0, keepLatestOnly ? 1 : perChat);
        for (const record of [...latest, ...chatRecords.filter(item => item.protected)]) ancestors(record, byId, keep);
    }
    const removable = records.filter(record => !keep.has(record.id) && !record.protected)
        .sort((a, b) => a.createdAt - b.createdAt);
    let bytes = records.filter(record => keep.has(record.id)).reduce((sum, record) => sum + (record.bytes || 0), 0);
    // Under total pressure, ordinary non-anchor history can go first. Never
    // delete the only latest version, a protected version, or its checkpoint.
    if (bytes > totalBytes) {
        for (const record of records.sort((a, b) => snapshotOrder(a) - snapshotOrder(b))) {
            if (bytes <= totalBytes) break;
            if (!keep.has(record.id) || record.protected) continue;
            const isLatest = byChat.get(record.key)?.[0]?.id === record.id;
            const neededByProtected = records.some(other => other.protected && keep.has(other.id) && isAncestor(record, other, byId));
            const neededByLatest = [...byChat.values()].some(([latest]) => latest && isAncestor(record, latest, byId));
            if (isLatest || neededByProtected || neededByLatest) continue;
            keep.delete(record.id); bytes -= record.bytes || 0;
        }
    }
    return { keep, remove: records.filter(record => !keep.has(record.id) && !record.protected).map(record => record.id),
        bytes, overCapacity: bytes > totalBytes };
}

export function snapshotOrder(record) { return record.sequence ?? record.createdAt ?? 0; }

function isAncestor(ancestor, record, byId) {
    let current = record;
    while (current) {
        if (current.id === ancestor.id) return true;
        current = byId.get(current.parentId);
    }
    return false;
}

export function snapshotUsage(records) {
    return records.reduce((sum, record) => sum + (record.bytes || 0), 0);
}
