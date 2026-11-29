const BASE = '/api/plugins/cloud-lounge-accelerator/resources';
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
