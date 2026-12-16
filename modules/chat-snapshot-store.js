import { verifySnapshotRecordHash } from './chat-guard-core.js';
import { SNAPSHOT_LIMITS, reconstructSnapshot, snapshotOrder, snapshotPrunePlan, snapshotUsage } from './chat-snapshot-model.js';

const DATABASE = 'cloudmoon-chat-guard';
const STORE = 'snapshots';
const WRITE_LOCK = 'cloudmoon-chat-guard-write';

export class ChatSnapshotStore {
    constructor({ indexedDB = globalThis.indexedDB, locks = globalThis.navigator?.locks,
        onUnavailable = () => {} } = {}) {
        this.indexedDB = indexedDB; this.locks = locks; this.onUnavailable = onUnavailable;
        this.intentionalCloses = new WeakSet();
    }

    open() {
        if (this.db) return Promise.resolve(false);
        if (!this.indexedDB) return Promise.reject(new Error('当前浏览器不支持 IndexedDB，聊天本地备份不可用'));
        this.opening ??= new Promise((resolve, reject) => {
            let created = false;
            const request = this.indexedDB.open(DATABASE, 1);
            request.onupgradeneeded = () => {
                created = true;
                const database = request.result;
                const store = database.objectStoreNames.contains(STORE) ? request.transaction.objectStore(STORE)
                    : database.createObjectStore(STORE, { keyPath: 'id' });
                if (!store.indexNames.contains('chatKey')) store.createIndex('chatKey', 'key', { unique: false });
                if (!store.indexNames.contains('createdAt')) store.createIndex('createdAt', 'createdAt', { unique: false });
            };
            request.onsuccess = () => {
                const database = request.result;
                this.db = database;
                database.onversionchange = () => {
                    this.onUnavailable('数据库版本发生变化，连接已关闭；请刷新并确认恢复副本');
                    this.close();
                };
                database.onclose = () => {
                    if (this.intentionalCloses.has(database)) return;
                    if (this.db === database) { this.db = null; this.opening = null; }
                    this.onUnavailable('IndexedDB 连接意外关闭，后续快照可能无法保存');
                };
                resolve(created);
            };
            request.onerror = () => reject(request.error ?? new Error('IndexedDB 打开失败'));
            request.onblocked = () => reject(new Error('IndexedDB 被其他页面阻塞，请关闭旧版云月页面后重试'));
        }).catch(error => { this.opening = null; throw error; });
        return this.opening;
    }

    async transaction(mode, action) {
        await this.open();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(STORE, mode);
            const store = transaction.objectStore(STORE);
            let result;
            try { result = action(store); }
            catch (error) { reject(error); return; }
            transaction.oncomplete = () => resolve(result?.result ?? result);
            transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB 事务失败'));
            transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB 事务已中止'));
        });
    }

    request(store, method, ...args) {
        return new Promise((resolve, reject) => {
            const request = store[method](...args);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error ?? new Error(`IndexedDB ${method} 失败`));
        });
    }

    async getAll() { return this.transaction('readonly', store => this.request(store, 'getAll')); }
    async get(id) { return this.transaction('readonly', store => this.request(store, 'get', id)); }
    async put(record) { await this.transaction('readwrite', store => this.request(store, 'put', record)); return record; }

    withWriteLock(action) {
        if (this.locks?.request) return this.locks.request(WRITE_LOCK, { mode: 'exclusive' }, () => action(true));
        return action(false);
    }

    async append(record, limits) {
        return this.withWriteLock(async safePrune => {
            const before = await this.getAll();
            const sequence = Math.max(0, ...before.map(snapshotOrder)) + 1;
            const latest = before.filter(item => item.key === record.key).sort((a, b) => snapshotOrder(b) - snapshotOrder(a))[0];
            const diverged = record.parentId && latest && latest.id !== record.parentId && latest.hash !== record.hash;
            const stored = { ...record, sequence, protected: record.protected || Boolean(diverged),
                conflictAt: diverged ? Date.now() : record.conflictAt };
            if (diverged) await this.put({ ...latest, protected: true, conflictAt: Date.now() });
            await this.put(stored);
            const records = await this.getAll();
            if (!safePrune) {
                const bytes = snapshotUsage(records);
                return { record: stored, removed: 0, bytes, overCapacity: bytes > (limits?.totalBytes ?? SNAPSHOT_LIMITS.totalBytes),
                    degradedPrune: true };
            }
            const plan = snapshotPrunePlan(records, limits);
            if (plan.remove.length) {
                await this.transaction('readwrite', store => Promise.all(plan.remove.map(id => this.request(store, 'delete', id))));
            }
            return { record: stored, removed: plan.remove.length, bytes: plan.bytes, overCapacity: plan.overCapacity };
        });
    }

    async list(key = null) {
        const records = await this.getAll();
        return records.filter(record => !key || record.key === key).sort((a, b) => snapshotOrder(b) - snapshotOrder(a));
    }

    async latest(key) { return (await this.list(key))[0] ?? null; }

    async read(id) {
        const records = await this.getAll();
        const record = records.find(item => item.id === id);
        const snapshot = reconstructSnapshot(record, new Map(records.map(item => [item.id, item])));
        await verifySnapshotRecordHash(snapshot, record);
        return snapshot;
    }

    async update(id, patch) {
        const record = await this.get(id);
        if (!record) return null;
        return this.put({ ...record, ...patch });
    }

    async clearOrdinary() {
        return this.withWriteLock(async safePrune => {
            if (!safePrune) throw new Error('当前浏览器不支持跨页面安全清理，已保留全部快照');
            const records = await this.getAll();
            const plan = snapshotPrunePlan(records, { keepLatestOnly: true });
            if (plan.remove.length) await this.transaction('readwrite', store => Promise.all(plan.remove.map(id => this.request(store, 'delete', id))));
            return plan.remove.length;
        });
    }

    async usage() { return snapshotUsage(await this.getAll()); }
    close() {
        if (this.db) this.intentionalCloses.add(this.db);
        this.db?.close(); this.db = null; this.opening = null;
    }
}
