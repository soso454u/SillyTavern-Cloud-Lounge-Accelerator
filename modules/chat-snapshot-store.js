import { reconstructSnapshot, snapshotPrunePlan, snapshotUsage, SNAPSHOT_LIMITS } from './chat-snapshot-model.js';

const DATABASE = 'cloudmoon-chat-guard';
const STORE = 'snapshots';

export class ChatSnapshotStore {
    constructor({ indexedDB = globalThis.indexedDB } = {}) { this.indexedDB = indexedDB; }

    open() {
        if (this.db) return Promise.resolve();
        if (!this.indexedDB) return Promise.reject(new Error('当前浏览器不支持 IndexedDB，聊天本地备份不可用'));
        this.opening ??= new Promise((resolve, reject) => {
            const request = this.indexedDB.open(DATABASE, 1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore(STORE, { keyPath: 'id' });
                store.createIndex('chatKey', 'key', { unique: false });
                store.createIndex('createdAt', 'createdAt', { unique: false });
            };
            request.onsuccess = () => {
                this.db = request.result;
                this.db.onversionchange = () => this.close();
                resolve();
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

    async append(record, limits) {
        await this.put(record);
        const records = await this.getAll();
        const plan = snapshotPrunePlan(records, limits);
        if (plan.remove.length) {
            await this.transaction('readwrite', store => Promise.all(plan.remove.map(id => this.request(store, 'delete', id))));
        }
        return { record, removed: plan.remove.length, bytes: plan.bytes, overCapacity: plan.overCapacity };
    }

    async list(key = null) {
        const records = await this.getAll();
        return records.filter(record => !key || record.key === key).sort((a, b) => b.createdAt - a.createdAt);
    }

    async latest(key) { return (await this.list(key))[0] ?? null; }

    async read(id) {
        const records = await this.getAll();
        return reconstructSnapshot(records.find(record => record.id === id), new Map(records.map(record => [record.id, record])));
    }

    async update(id, patch) {
        const record = await this.get(id);
        if (!record) return null;
        return this.put({ ...record, ...patch });
    }

    async clearOrdinary() {
        const records = await this.getAll();
        const plan = snapshotPrunePlan(records, { keepLatestOnly: true });
        if (plan.remove.length) await this.transaction('readwrite', store => Promise.all(plan.remove.map(id => this.request(store, 'delete', id))));
        return plan.remove.length;
    }

    async usage() { return snapshotUsage(await this.getAll()); }
    close() { this.db?.close(); this.db = null; this.opening = null; }
}
