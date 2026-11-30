const BASE = '/api/plugins/cloud-lounge-accelerator/resources';
export const resourceFileUrl = (endpoint, { path, stamp }) => BASE + '/' + endpoint + '?' + new URLSearchParams({ path, stamp });
export const backupUrl = (plan, item) => BASE + '/backup?' + new URLSearchParams({ plan, item });
export const entryKey = item => JSON.stringify([item.root, item.path]);

export class ResourceClient {
    constructor({ getRequestHeaders, cacheController, isBusy }) {
        Object.assign(this, { getRequestHeaders, cacheController, isBusy });
    }

    async request(endpoint, { query, body, signal, keepalive = false } = {}) {
        const url = BASE + endpoint + (query ? '?' + new URLSearchParams(query) : '');
        const headers = new Headers(this.getRequestHeaders?.());
        if (body) {
            headers.set('Content-Type', 'application/json');
            headers.set('X-CLA-Resource', '1');
        }
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET', headers, signal, keepalive,
            body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', cache: 'no-store',
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.ok) {
            const error = new Error(data?.error || (response.status === 403 ? '当前会话无法访问此功能' : '服务端资源接口不可用'));
            error.status = response.status;
            throw error;
        }
        return data;
    }

    async access(signal) {
        if (this.accessResult) return this.accessResult;
        if (this.cacheController?.backendMissing) return this.accessResult = { available: false };
        try {
            return this.accessResult = { available: true, ...await this.request('/access', { signal }) };
        } catch (error) {
            if (error.status === 404 || error.status === 200) return this.accessResult = { available: false };
            throw error;
        }
    }

    checkIdle() {
        if (this.isBusy()) throw new Error('酒馆正在生成、更新聊天或滚动中，请稍后重试。');
    }

    async deleteItems(plan, entries, { confirmUserData, confirmVectors, confirmLinkedCache, signal, prepareNative, checkDirect }) {
        const direct = entries.filter(item => !item.native), native = entries.filter(item => item.native);
        const result = { success: 0, failed: 0, skipped: 0, size: 0, allocated: 0, issues: [] };
        const add = next => {
            for (const key of ['success', 'failed', 'skipped', 'size']) result[key] += next[key];
            result.allocated = result.allocated === null || next.allocated === null ? null : result.allocated + next.allocated;
            result.issues.push(...next.issues);
        };
        // A selected character's chats must be removed before its card.
        // If a selected chat fails, keep the card and report the skipped step.
        const characters = native.filter(item => item.native.kind === 'character');
        const ordinary = native.filter(item => item.native.kind !== 'character');
        const runNative = async item => {
            signal.throwIfAborted();
            this.checkIdle();
            const key = entryKey(item);
            try {
                const deletingCharacter = characters.some(card => card.native.name === item.native.avatar);
                const perform = await prepareNative(item.native, { deletingCharacter });
                const { receipt } = await this.request('/native/prepare', { body: { plan, key, confirmUserData }, signal });
                let nativeError;
                try {
                    signal.throwIfAborted();
                    this.checkIdle();
                    const execute = () => this.request('/native/execute', {
                        body: { plan, key, receipt, confirmLinkedCache }, signal,
                    });
                    if (await perform(execute) === false) nativeError = new Error('酒馆未确认原生删除');
                } catch (error) { nativeError = error; }
                const stat = await this.request('/native/result', { body: { plan, key, receipt }, signal });
                const success = stat.removed;
                add({ success: Number(success), failed: Number(!success), skipped: 0, size: stat.size, allocated: stat.allocated,
                    issues: !success || nativeError ? [{ path: item.path, reason: success ? '文件已删除，酒馆列表刷新未确认' : nativeError?.message ?? '文件仍存在' }] : [] });
                if (stat.cache) {
                    const { skipped, failed, size, allocated } = stat.cache;
                    add({ success: Number(!failed && !skipped), failed: Number(Boolean(failed)), skipped: Number(Boolean(skipped)), size: size ?? 0,
                        allocated: allocated === undefined ? 0 : allocated, issues: failed || skipped ? [{ path: item.cache.path, reason: failed || skipped }] : [] });
                }
            } catch (error) {
                signal.throwIfAborted();
                add({ success: 0, failed: 1, skipped: 0, size: 0, allocated: 0, issues: [{ path: item.path, reason: error.message }] });
            }
        };
        for (const item of ordinary) await runNative(item);
        if (direct.length) {
            signal.throwIfAborted();
            this.checkIdle();
            try {
                const allowed = direct.filter(item => {
                    try { checkDirect?.(item); return true; }
                    catch (error) {
                        add({ success: 0, failed: 0, skipped: 1, size: 0, allocated: 0, issues: [{ path: item.path, reason: error.message }] });
                        return false;
                    }
                });
                if (allowed.length) add(await this.request('/delete', { body: {
                    plan, entries: allowed.map(entryKey), confirmUserData, confirmVectors, keepForNative: Boolean(characters.length),
                }, signal }));
            } catch (error) {
                signal.throwIfAborted();
                add({ success: 0, failed: direct.length, skipped: 0, size: 0, allocated: 0, issues: [{ path: '其余所选项目', reason: error.message }] });
            }
        }
        for (const item of characters) {
            if (!result.failed && !result.skipped) await runNative(item);
            else add({ success: 0, failed: 0, skipped: 1, size: 0, allocated: 0, issues: [{ path: item.path, reason: '所选聊天未全部删除，已保留角色卡' }] });
        }
        if (native.length) void this.request('/preview/cancel', { body: { plan }, keepalive: true }).catch(() => {});
        return result;
    }

    async scan(options, signal, onProgress) {
        this.checkIdle();
        // Capture the ID even if the panel closes while the start reply is
        // in flight, so the newly registered job can still be cancelled.
        const startSignal = new AbortController();
        const startTimer = setTimeout(() => startSignal.abort(), 5000);
        let id;
        try { ({ id } = await this.request('/scan/start', { body: options, signal: startSignal.signal })); }
        finally { clearTimeout(startTimer); }
        let finished = false;
        try {
            for (;;) {
                signal.throwIfAborted();
                this.checkIdle();
                const step = await this.request('/scan/step', { body: { id }, signal });
                if (step.progress.done) finished = true;
                onProgress(step.progress);
                if (finished) return step;
                await new Promise(resolve => setTimeout(resolve, 125));
            }
        } finally {
            if (!finished) void this.request('/scan/cancel', { body: { id }, keepalive: true }).catch(() => {});
        }
    }
}
