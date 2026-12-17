import { ChatSaveObserver } from './chat-save-observer.js';
import { CHAT_GUARD_STATES, chatKey, cloneChatValue, sha256Text, snapshotFromContext, snapshotHash,
    snapshotToJsonl } from './chat-guard-core.js';
import { createSnapshotRecord, recoveryVersions, SNAPSHOT_LIMITS } from './chat-snapshot-model.js';
import { ChatSnapshotStore } from './chat-snapshot-store.js';

const STATE_LABELS = Object.freeze({
    unloaded: '未加载', loading: '加载中', loaded: '已加载，保存未确认', 'load-failed': '读取失败',
    saving: '保存中', saved: '已确认保存', 'save-failed': '保存失败', unknown: '保存结果未知', conflict: '发现版本冲突',
});
const EVENTS = ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED',
    'GENERATION_ENDED', 'CHAT_CHANGED'];

export class ChatGuard {
    constructor({ eventSource, eventTypes, getContext, getRequestHeaders, getAccountHandle,
        scheduler, store = new ChatSnapshotStore(), fetchImpl = globalThis.fetch,
        windowRef = globalThis, toastr = globalThis.toastr, host = globalThis.SillyTavern }) {
        Object.assign(this, { eventSource, eventTypes, getContext, getRequestHeaders, getAccountHandle, scheduler, store, fetchImpl, w: windowRef, toastr, host });
        this.store.onUnavailable = message => this.onStorageUnavailable(message);
        this.bindings = []; this.drafts = new Map(); this.listeners = new Set(); this.queue = Promise.resolve();
        this.generation = 0; this.status = { state: 'unloaded', label: '尚未加载聊天', bytes: 0, storageError: '' };
        this.observer = new ChatSaveObserver({ getContext, getRequestHeaders, fetchImpl,
            captureForSave: (context, reason) => this.captureForSave(context, reason),
            protectSnapshot: (...args) => this.protectSnapshot(...args),
            confirmSnapshot: snapshot => this.confirmSnapshot(snapshot),
            onStatus: status => this.onSaveStatus(status), windowRef });
    }

    async start() {
        if (this.stopPromise) {
            const generation = this.generation;
            await this.stopPromise;
            if (generation !== this.generation) return false;
        }
        if (this.started) return true;
        if (!this.eventSource?.on || !this.getAccountHandle || !this.store) return false;
        const generation = ++this.generation;
        try {
            this.getContext();
            const handle = await this.getAccountHandle();
            if (generation !== this.generation) return false;
            if (typeof handle !== 'string' || !handle) throw new Error('无法确认当前酒馆账户');
            const account = await sha256Text(handle);
            if (generation !== this.generation) return false;
            await this.prepareStorage(generation);
            if (generation !== this.generation) return false;
            const created = await this.store.open();
            if (generation !== this.generation) {
                if (!this.started && !this.stopPromise) this.store.close();
                return false;
            }
            this.account = account;
            if (created && this.status.bytes > 0) this.onStorageUnavailable('浏览器本地备份已被清空或重新创建');
            if (!this.observer.start(this.host)) throw new Error('ChatGuard 兼容性错误：保存上下文接口不可用');
            this.started = true;
            const bind = (key, callback) => {
                const event = this.eventTypes[key];
                if (!event) return;
                this.eventSource.on(event, callback); this.bindings.push([event, callback]);
            };
            for (const key of EVENTS.slice(0, -1)) bind(key, (...args) => this.captureMutation(key, ...args));
            bind('CHAT_CHANGED', () => this.captureLoad('chat-load'));
            this.onPageHide = () => this.flushLifecycle('pagehide');
            this.onVisibilityChange = () => { if (this.w.document?.hidden) this.flushLifecycle('hidden'); };
            this.onBeforeUnload = event => {
                if (![...this.drafts.values()].some(draft => draft.dirty) && !this.status.storageError) return;
                event.preventDefault(); event.returnValue = '';
            };
            this.w.addEventListener?.('pagehide', this.onPageHide);
            this.w.addEventListener?.('beforeunload', this.onBeforeUnload);
            this.w.document?.addEventListener?.('visibilitychange', this.onVisibilityChange);
            this.captureLoad('start');
            void this.refreshUsage().catch(error => { if (generation === this.generation) this.onStorageUnavailable(error.message); });
            return true;
        } catch (error) {
            if (generation !== this.generation) return false;
            this.status = { ...this.status, state: 'error', label: '聊天保护不可用', storageError: error.message };
            this.emitStatus(); this.toastr?.error?.(error.message, 'CloudMoon · ChatGuard');
            await this.stop(); return false;
        }
    }

    enqueue(task) {
        // Captured writes must drain before closing, including protection
        // updates for a chat which is no longer the active draft.
        this.queue = this.queue.then(async () => {
            try { return await task(); }
            catch (error) {
                this.status = { ...this.status, storageError: error.message };
                this.emitStatus();
                this.toastr?.error?.(`本地备份写入失败，请立即导出当前聊天：${error.message}`, 'CloudMoon · ChatGuard');
                return undefined;
            }
        });
        return this.queue;
    }

    contextSnapshot(context = this.getContext()) {
        return this.account ? snapshotFromContext(context, this.account) : null;
    }

    ensureDraft(context = this.getContext()) {
        const snapshot = this.contextSnapshot(context);
        if (!snapshot) return null;
        let draft = this.drafts.get(snapshot.key);
        if (draft) {
            const active = this.drafts.get(this.activeKey);
            if (active && active !== draft && active.dirty) {
                this.w.clearTimeout(active.timer); active.full = true; active.protect = true;
                this.enqueue(() => this.flush(active, 'chat-switch'));
            }
            this.activeKey = snapshot.key;
            return draft;
        }
        if (this.activeKey && this.activeKey !== snapshot.key) {
            const previous = this.drafts.get(this.activeKey);
            if (previous) this.scheduleFlush(previous, 'chat-switch', true);
        }
        draft = { snapshot, parent: null, changes: new Map(), dirty: true, full: true, sinceCheckpoint: 0,
            timer: null, revision: 0, loading: true };
        this.drafts.set(snapshot.key, draft); this.activeKey = snapshot.key;
        this.setStatus(CHAT_GUARD_STATES.LOADING, '加载中', snapshot.key);
        this.enqueue(() => this.loadDraft(draft));
        return draft;
    }

    async loadDraft(draft) {
        const incoming = draft.snapshot;
        let previous = await this.store.latest(incoming.key);
        const incomingHash = await snapshotHash(incoming);
        let matches = false;
        if (previous) {
            try { matches = await this.recordMatches(previous, incomingHash); }
            catch (error) {
                await this.store.update(previous.id, { protected: true, corruptAt: Date.now() });
                previous = null;
                this.onStorageUnavailable(`最近快照校验失败，已隔离损坏链：${error.message}`);
            }
        }
        if (matches) {
            draft.dirty = draft.revision > 0; draft.full = false; draft.loading = false;
            draft.snapshot.recordId = previous.id;
            this.setStatus(CHAT_GUARD_STATES.LOADED, undefined, incoming.key);
            return;
        }
        if (previous) {
            await this.store.update(previous.id, { protected: true, conflictAt: Date.now() });
            this.setStatus(CHAT_GUARD_STATES.CONFLICT, '本地与服务器加载内容不同，两个版本均已保留', incoming.key);
            this.toastr?.warning?.('检测到本地与服务器聊天版本不同，请在聊天安全保护中检查并导出。', 'CloudMoon · ChatGuard');
        } else this.setStatus(CHAT_GUARD_STATES.LOADED, undefined, incoming.key);
        const record = createSnapshotRecord({ snapshot: incoming, reason: 'chat-load', checkpoint: true, hash: incomingHash, now: this.timestamp() });
        const result = await this.store.append(record);
        if (!result) return;
        draft.parent = record; draft.snapshot.recordId = record.id;
        draft.dirty = draft.revision > 0; draft.full = false; draft.loading = false;
        this.afterUsage(result);
    }

    captureLoad(reason) {
        if (!this.started || !this.account) return;
        const snapshot = this.contextSnapshot();
        if (!snapshot) return;
        const previous = this.drafts.get(snapshot.key);
        const active = this.drafts.get(this.activeKey);
        for (const old of new Set([previous, active].filter(Boolean))) {
            this.w.clearTimeout(old.timer);
            if (old.dirty) {
                old.full = true; old.protect = true;
                this.enqueue(() => this.flush(old, 'chat-switch'));
            }
        }
        const draft = { snapshot, parent: previous?.parent ?? null, changes: new Map(), dirty: true, full: true,
            sinceCheckpoint: 0, timer: null, revision: 0, loading: true };
        this.drafts.set(snapshot.key, draft); this.activeKey = snapshot.key;
        this.setStatus(CHAT_GUARD_STATES.LOADING, '加载中', snapshot.key);
        this.enqueue(() => this.loadDraft(draft));
    }

    captureMutation(event, id) {
        if (!this.started) return;
        const draft = this.ensureDraft();
        if (!draft) return;
        const context = this.getContext();
        const snapshot = this.contextSnapshot(context);
        if (!snapshot || snapshot.key !== draft.snapshot.key) return;
        const length = event === 'MESSAGE_DELETED' && Number.isInteger(id) ? id : context.chat.length;
        const indexes = new Set();
        if (event === 'MESSAGE_DELETED') {
            for (let index = id; index < draft.snapshot.messages.length; index++) indexes.add(index);
        } else if (Number.isInteger(id)) indexes.add(id);
        else if (event === 'GENERATION_ENDED' && context.chat.length) indexes.add(context.chat.length - 1);
        for (const index of indexes) {
            if (index >= 0 && index < context.chat.length) {
                const message = cloneChatValue(context.chat[index]);
                draft.snapshot.messages[index] = message; draft.changes.set(index, message);
            }
        }
        draft.snapshot.messages.length = Math.max(0, length);
        draft.snapshot.header = cloneChatValue(snapshot.header);
        draft.revision++; draft.dirty = true;
        this.setStatus(CHAT_GUARD_STATES.UNKNOWN, '有尚未确认保存的本地变更', draft.snapshot.key);
        this.scheduleFlush(draft, event.toLowerCase());
    }

    scheduleFlush(draft, reason, checkpoint = false, protect = false) {
        if (!draft) return;
        draft.full ||= checkpoint;
        draft.protect ||= protect;
        this.w.clearTimeout(draft.timer);
        draft.timer = this.w.setTimeout(() => { draft.timer = null; this.enqueue(() => this.flush(draft, reason)); }, 500);
    }

    async flush(draft, reason, immediate = false) {
        if (!draft?.dirty) return draft.snapshot;
        if (draft.loading && this.started && !immediate) { this.scheduleFlush(draft, reason, draft.full, draft.protect); return draft.snapshot; }
        if (this.started && !immediate && this.scheduler?.schedule) await this.scheduler.schedule(() => undefined, { priority: 1 });
        const checkpoint = draft.full || !draft.parent || draft.sinceCheckpoint >= SNAPSHOT_LIMITS.checkpointInterval;
        const revision = draft.revision;
        const snapshot = { ...draft.snapshot, header: cloneChatValue(draft.snapshot.header),
            messages: cloneChatValue(draft.snapshot.messages) };
        const hash = await snapshotHash(snapshot);
        const changes = [...draft.changes].map(([index, message]) => ({ index, message }));
        const record = createSnapshotRecord({ snapshot, parent: draft.parent, reason, checkpoint,
            changes, protected: draft.protect, hash, now: this.timestamp() });
        const result = await this.store.append(record);
        if (!result) return snapshot;
        snapshot.recordId = record.id; draft.snapshot.recordId = record.id;
        draft.parent = record;
        for (const { index, message } of changes) if (draft.changes.get(index) === message) draft.changes.delete(index);
        draft.dirty = draft.revision !== revision;
        draft.full = false; draft.protect = false; draft.sinceCheckpoint = checkpoint ? 0 : draft.sinceCheckpoint + 1;
        this.afterUsage(result);
        return snapshot;
    }

    async captureForSave(context, reason) {
        if (!this.started) return null;
        const draft = this.ensureDraft(context);
        if (!draft) return null;
        const current = this.contextSnapshot(context);
        if (!current || current.key !== draft.snapshot.key) return null;
        draft.snapshot.header = cloneChatValue(current.header);
        draft.dirty = true;
        this.w.clearTimeout(draft.timer); draft.timer = null;
        const snapshot = await this.enqueue(async () => {
            if (draft.loading) await this.loadDraft(draft);
            return this.flush(draft, reason);
        });
        return snapshot ? { ...snapshot, key: draft.snapshot.key, identity: draft.snapshot.identity } : null;
    }

    async protectSnapshot(captured, reason, remote = null) {
        if (!this.started || !captured?.key) return;
        if (captured.recordId) this.enqueue(() => this.store.update(captured.recordId, { protected: true }));
        const draft = this.drafts.get(captured.key);
        if (draft) {
            draft.dirty = true;
            this.enqueue(() => { draft.full = true; draft.protect = true; return this.flush(draft, reason); });
        } else {
            this.enqueue(async () => {
                const hash = await snapshotHash(captured);
                const record = createSnapshotRecord({ snapshot: captured, reason, checkpoint: true, protected: true, hash, now: this.timestamp() });
                this.afterUsage(await this.store.append(record));
            });
        }
        if (remote) this.enqueue(async () => {
            const latest = await this.store.latest(remote.key);
            const hash = await snapshotHash(remote);
            if (latest && await this.recordMatches(latest, hash)) { await this.store.update(latest.id, { protected: true }); return; }
            const record = createSnapshotRecord({ snapshot: remote, reason: `${reason}-server`, checkpoint: true, protected: true, hash, now: this.timestamp() });
            this.afterUsage(await this.store.append(record));
        });
    }

    async confirmSnapshot(snapshot) {
        if (snapshot?.recordId) await this.store.update(snapshot.recordId, { confirmedAt: Date.now() }).catch(() => {});
    }

    onSaveStatus(status) {
        if (status.confirmedAt) this.status.confirmedAt = status.confirmedAt;
        this.setStatus(status.state, status.detail, status.key);
    }

    setStatus(state, detail, key = this.activeKey) {
        if (key && this.activeKey && key !== this.activeKey) return;
        this.status = { ...this.status, state, label: detail || STATE_LABELS[state] || state, key, at: Date.now() };
        this.emitStatus();
    }

    emitStatus() { for (const listener of this.listeners) listener(this.getStatus()); }
    getStatus() { return { ...this.status, retentionBytes: SNAPSHOT_LIMITS.totalBytes, enabled: Boolean(this.started), storage: this.store.db ? 'IndexedDB' : '未连接' }; }
    subscribe(listener) { this.listeners.add(listener); listener(this.getStatus()); return () => this.listeners.delete(listener); }

    afterUsage(result) {
        if (!result) return;
        // Retention pressure is informational. Only actual storage errors
        // should trigger warnings or the unsaved-work prompt on page exit.
        this.status = { ...this.status, bytes: result.bytes, pruneDegraded: result.degradedPrune === true };
        this.emitStatus();
    }

    timestamp() { this.lastTimestamp = Math.max(Date.now(), (this.lastTimestamp ?? 0) + 1); return this.lastTimestamp; }

    async refreshUsage() {
        const generation = this.generation;
        const bytes = await this.store.usage();
        if (generation !== this.generation) return;
        if (this.status.bytes > 0 && bytes === 0) this.onStorageUnavailable('浏览器本地备份已被清空或不可读取');
        this.status = { ...this.status, bytes }; this.emitStatus();
    }
    async listSnapshots() { return recoveryVersions(await this.store.list()); }
    async readSnapshot(id) { return this.store.read(id); }
    async compareSnapshot(id) {
        const snapshot = await this.store.read(id);
        return this.observer.check(snapshot);
    }
    async clearOrdinary() { const removed = await this.store.clearOrdinary(); await this.refreshUsage(); return removed; }

    async checkNow() {
        const snapshot = await this.captureForSave(this.getContext(), 'manual-check');
        if (!snapshot) return { state: CHAT_GUARD_STATES.UNKNOWN, detail: '当前没有可检查的聊天' };
        const result = await this.observer.check(snapshot);
        if (result.state === CHAT_GUARD_STATES.SAVED) await this.confirmSnapshot(snapshot);
        return result;
    }

    exportSnapshot(snapshot) { return snapshotToJsonl(snapshot); }
    currentSnapshot() {
        const draft = this.drafts.get(this.activeKey);
        const snapshot = draft?.snapshot ?? this.contextSnapshot();
        return snapshot ? { ...snapshot, header: cloneChatValue(snapshot.header), messages: cloneChatValue(snapshot.messages), recordId: snapshot.recordId ?? 'current-memory' } : null;
    }

    async assessCurrentSnapshot() {
        const snapshot = this.currentSnapshot();
        if (!snapshot) return { snapshot: null, warnings: ['当前没有可导出的聊天'] };
        const warnings = [];
        const records = await this.store.list(snapshot.key);
        const latest = records[0];
        const richer = records.find(record => record.length > snapshot.messages.length);
        if (!snapshot.messages.length) warnings.push('当前内存没有任何消息，可能是读取失败或尚未加载完成');
        else if (snapshot.messages.length === 1 && richer) warnings.push('当前内存只有一条消息，可能是初始问候语而非完整聊天');
        if (richer) {
            const hash = await snapshotHash(snapshot);
            try {
                if (!await this.recordMatches(richer, hash)) warnings.push(`当前内存比最近有效快照少 ${richer.length - snapshot.messages.length} 条消息`);
            } catch { warnings.push('部分历史快照已损坏，当前导出未验证其完整性'); }
        }
        if (['loading', 'load-failed', 'conflict', 'error'].includes(this.status.state)) warnings.push(`当前状态为“${this.status.label}”，无法证明内存完整`);
        return { snapshot, warnings: [...new Set(warnings)] };
    }

    async recordMatches(record, incomingHash) {
        const previous = await this.store.read(record.id);
        return await snapshotHash(previous) === incomingHash;
    }

    async prepareStorage(generation = this.generation) {
        const storage = this.w.navigator?.storage;
        let persistent = false;
        if (storage?.persisted && storage?.persist) {
            persistent = await storage.persisted().catch(() => false);
            if (generation !== this.generation) return;
            if (!persistent) persistent = await storage.persist().catch(() => false);
        }
        if (generation !== this.generation) return;
        this.status.persistence = persistent ? 'granted' : 'best-effort';
        if (!persistent) this.toastr?.warning?.('浏览器未保证永久保留本地备份，重要聊天请定期导出 JSONL。', 'CloudMoon · ChatGuard');
    }

    onStorageUnavailable(message) {
        this.status = { ...this.status, state: 'error', label: '本地保护不可用', storageError: message };
        this.emitStatus(); this.toastr?.error?.(message, 'CloudMoon · ChatGuard');
    }

    flushLifecycle(reason) {
        for (const draft of this.drafts.values()) {
            if (!draft.dirty) continue;
            this.w.clearTimeout(draft.timer); draft.full = true; draft.protect = true;
            this.enqueue(() => this.flush(draft, reason, true));
        }
    }

    stop() {
        this.generation++;
        if (this.stopPromise) return this.stopPromise;
        if (!this.started && !this.observer.started) { this.store.close(); return Promise.resolve(); }
        this.started = false;
        this.w.removeEventListener?.('pagehide', this.onPageHide);
        this.w.removeEventListener?.('beforeunload', this.onBeforeUnload);
        this.w.document?.removeEventListener?.('visibilitychange', this.onVisibilityChange);
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = []; this.observer.stop();
        for (const draft of this.drafts.values()) this.w.clearTimeout(draft.timer);
        for (const draft of this.drafts.values()) {
            if (!draft.dirty) continue;
            this.enqueue(() => {
                draft.full = true; draft.protect = true;
                return this.flush(draft, 'stop', true);
            });
        }
        // Stop must not delete data. Closing happens after already captured work.
        this.stopPromise = this.queue.finally(() => { this.drafts.clear(); this.store.close(); })
            .finally(() => { this.stopPromise = null; });
        this.listeners.clear(); this.account = null; this.activeKey = null;
        return this.stopPromise;
    }
}
