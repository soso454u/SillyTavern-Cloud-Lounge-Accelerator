import { CHAT_GUARD_STATES, chatKey, chatRequest, readChatResponse, snapshotHash } from './chat-guard-core.js';

export class ChatSaveObserver {
    constructor({ getContext, getRequestHeaders, fetchImpl = globalThis.fetch, onStatus = () => {},
        captureForSave = () => null, protectSnapshot = async () => {}, confirmSnapshot = async () => {}, timeoutMs = 20000, windowRef = globalThis }) {
        Object.assign(this, { getContext, getRequestHeaders, fetchImpl, onStatus, captureForSave, protectSnapshot, confirmSnapshot, timeoutMs, w: windowRef });
        this.states = new Map(); this.generations = new Map(); this.started = false;
    }

    start(host = globalThis.SillyTavern) {
        if (this.started) return true;
        if (typeof host?.getContext !== 'function' || !this.fetchImpl) return false;
        this.started = true; this.host = host; this.originalGetContext = host.getContext;
        const observer = this;
        this.wrappedGetContext = function (...args) {
            const context = observer.originalGetContext.apply(this, args);
            if (context?.saveChat && observer.started) {
                const original = context.saveChat;
                context.saveChat = function (...saveArgs) { return observer.observe(context, this, original, saveArgs); };
            }
            return context;
        };
        host.getContext = this.wrappedGetContext;
        return true;
    }

    state(key) { return this.states.get(key) ?? { state: CHAT_GUARD_STATES.UNLOADED, at: null, confirmedAt: null }; }
    setState(key, state, detail = '') {
        if (!key) return;
        const previous = this.state(key);
        const next = { state, detail, at: Date.now(), confirmedAt: previous.confirmedAt ?? null };
        if (state === CHAT_GUARD_STATES.SAVED) next.confirmedAt = next.at;
        this.states.set(key, next); this.onStatus({ key, ...next });
    }
    noteLoaded(identity) { if (identity) this.setState(chatKey(identity), CHAT_GUARD_STATES.LOADED); }

    async observe(context, thisArg, original, args) {
        if (!this.started) return original.apply(thisArg, args);
        const captured = await this.captureForSave(context, 'save-start');
        const key = captured?.key;
        const generation = key ? (this.generations.get(key) ?? 0) + 1 : 0;
        if (key) { this.generations.set(key, generation); this.setState(key, CHAT_GUARD_STATES.SAVING); }
        let result;
        try { result = await original.apply(thisArg, args); }
        catch (error) {
            if (captured) {
                const verification = await this.verify(captured, generation);
                if (!verification.stale) {
                    this.setState(key, verification.state, verification.detail ?? error.message);
                    if (verification.state === CHAT_GUARD_STATES.SAVED) await this.confirmSnapshot(captured);
                    else await this.protectSnapshot(captured, verification.state === CHAT_GUARD_STATES.CONFLICT ? 'save-conflict' : 'save-unknown', verification.remote);
                }
            } else if (key) this.setState(key, CHAT_GUARD_STATES.SAVE_FAILED, error.message);
            throw error;
        }
        // Native 1.19.1 can resolve after catching a failed request. Verify the
        // exact target instead of treating this resolution as confirmation.
        if (!captured) return result;
        const verification = await this.verify(captured, generation);
        if (verification.stale) return result;
        if (verification.state === CHAT_GUARD_STATES.SAVED) {
            this.setState(key, CHAT_GUARD_STATES.SAVED);
            await this.confirmSnapshot(captured);
        } else {
            this.setState(key, verification.state, verification.detail);
            await this.protectSnapshot(captured, verification.state === CHAT_GUARD_STATES.CONFLICT ? 'save-conflict' : 'save-unknown', verification.remote);
        }
        return result;
    }

    async verify(captured, generation = null) {
        const { identity, key } = captured;
        const controller = new AbortController();
        const timer = this.w.setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const request = chatRequest(identity, this.getRequestHeaders());
            const response = await this.fetchImpl(request.url, { ...request.init, signal: controller.signal });
            const remote = await readChatResponse(response, identity);
            const [localHash, remoteHash] = await Promise.all([snapshotHash(captured), snapshotHash(remote)]);
            if (generation !== null && this.generations.get(key) !== generation) return { stale: true };
            return localHash === remoteHash ? { state: CHAT_GUARD_STATES.SAVED, remote, localHash, remoteHash }
                : { state: CHAT_GUARD_STATES.CONFLICT, detail: '本地与服务器内容不一致，已保留两个版本', remote, localHash, remoteHash };
        } catch (error) {
            if (generation !== null && this.generations.get(key) !== generation) return { stale: true };
            return { state: CHAT_GUARD_STATES.UNKNOWN, detail: `无法确认服务器保存结果：${error.message}` };
        } finally { this.w.clearTimeout(timer); }
    }

    async check(captured) {
        if (!captured?.key) return { state: CHAT_GUARD_STATES.UNKNOWN, detail: '当前聊天身份不可用' };
        const generation = (this.generations.get(captured.key) ?? 0) + 1;
        this.generations.set(captured.key, generation);
        const result = await this.verify(captured, generation);
        if (!result.stale) {
            this.setState(captured.key, result.state, result.detail);
            if (result.state !== CHAT_GUARD_STATES.SAVED) await this.protectSnapshot(captured, 'manual-check-conflict', result.remote);
        }
        return result;
    }

    stop() {
        this.started = false;
        if (this.host?.getContext === this.wrappedGetContext) this.host.getContext = this.originalGetContext;
        this.host = null; this.originalGetContext = null; this.wrappedGetContext = null;
        this.states.clear(); this.generations.clear();
    }
}
