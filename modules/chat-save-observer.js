import { CHAT_GUARD_STATES, chatRequest, readChatResponse, snapshotHash } from './chat-guard-core.js';

export class ChatSaveObserver {
    // Only an explicit comparison reads the server. Never wrap the host's save API.
    constructor({ getRequestHeaders, fetchImpl = globalThis.fetch, onStatus = () => {},
        protectSnapshot = async () => {}, timeoutMs = 20000, windowRef = globalThis }) {
        Object.assign(this, { getRequestHeaders, fetchImpl, onStatus, protectSnapshot, timeoutMs, w: windowRef });
        this.generations = new Map();
    }

    invalidate(key) {
        this.generations.delete(key);
    }

    async verify(captured) {
        const { identity } = captured;
        const controller = new AbortController();
        const timer = this.w.setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const request = chatRequest(identity, this.getRequestHeaders());
            const response = await this.fetchImpl(request.url, { ...request.init, signal: controller.signal });
            const remote = await readChatResponse(response, identity);
            const [localHash, remoteHash] = await Promise.all([snapshotHash(captured), snapshotHash(remote)]);
            return localHash === remoteHash ? { state: CHAT_GUARD_STATES.SAVED, remote, localHash, remoteHash }
                : { state: CHAT_GUARD_STATES.CONFLICT, detail: '本地与服务器内容不一致，已保留两个版本', remote, localHash, remoteHash };
        } catch (error) {
            return { state: CHAT_GUARD_STATES.UNKNOWN, detail: `无法确认服务器保存结果：${error.message}` };
        } finally { this.w.clearTimeout(timer); }
    }

    async check(captured) {
        if (!captured?.key) return { state: CHAT_GUARD_STATES.UNKNOWN, detail: '当前聊天身份不可用' };
        const generation = Symbol();
        this.generations.set(captured.key, generation);
        const result = await this.verify(captured);
        if (this.generations.get(captured.key) !== generation) return { stale: true };
        this.generations.delete(captured.key);
        this.onStatus({ key: captured.key, state: result.state, detail: result.detail,
            confirmedAt: result.state === CHAT_GUARD_STATES.SAVED ? Date.now() : null });
        if (result.state !== CHAT_GUARD_STATES.SAVED) await this.protectSnapshot(captured, 'manual-check-conflict', result.remote);
        return result;
    }

    stop() {
        this.generations.clear();
    }
}
