// Shared only by optional CloudMoon work. Retain a deadline, never request
// details. Native traffic and explicit user actions do not consult it.
const PAUSE_KEY = 'cloudmoon:optional-until';
export class OptionalRequests {
    until = 0;

    paused() {
        try {
            const stored = Number(globalThis.localStorage?.getItem(PAUSE_KEY));
            if (Number.isSafeInteger(stored)) this.until = Math.max(this.until, stored);
        } catch { /* Storage may be disabled. */ }
        return Date.now() < this.until;
    }

    note(response) {
        const status = response?.status;
        if (!(status >= 400)) return;
        const retry = response.headers?.get?.('Retry-After');
        if (![401, 403, 407, 429].includes(status) && !retry) return;
        const now = Date.now();
        const deadline = retry && (/^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry));
        this.paused();
        this.until = Math.max(this.until, now + 60000, Number.isSafeInteger(deadline) ? deadline : 0);
        if (status !== 429 && !retry) return;
        try { globalThis.localStorage?.setItem(PAUSE_KEY, String(this.until)); } catch { /* Memory only. */ }
    }
}

// Only used for plugin metadata and static HEAD probes. Keep the timeout
// active through JSON consumption, without wrapping native Tavern fetches.
export async function readStatus(fetchImpl, url, { head = false, signal, requests, timeout = 8000 } = {}) {
    for (let attempt = 0; ; attempt++) {
        if (signal?.aborted) throw signal.reason;
        if (requests?.paused()) throw new Error('服务端暂时拒绝请求，云月已暂停自动探测');
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const abort = () => controller?.abort();
        signal?.addEventListener('abort', abort, { once: true });
        const timer = controller && setTimeout(abort, timeout);
        try {
            const response = await fetchImpl(url, {
                method: head ? 'HEAD' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller?.signal,
            });
            requests?.note(response);
            if (head) return { response };
            if (attempt || ![502, 503, 504].includes(response.status) || response.headers?.has?.('Retry-After')) {
                const payload = response.ok ? await response.json() : {};
                return { response, payload };
            }
            void response.body?.cancel().catch(() => {});
        } catch (error) {
            if (head || attempt || signal?.aborted || globalThis.navigator?.onLine === false ||
                (!controller?.signal.aborted && error?.name !== 'TypeError')) throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
}
