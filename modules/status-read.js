// Only used for plugin metadata and static HEAD probes. Keep the timeout
// active through JSON consumption, without wrapping native Tavern fetches.
export async function readStatus(fetchImpl, url, { head = false, signal, timeout = 8000 } = {}) {
    for (let attempt = 0; ; attempt++) {
        if (signal?.aborted) throw signal.reason;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const abort = () => controller?.abort();
        signal?.addEventListener('abort', abort, { once: true });
        const timer = controller && setTimeout(abort, timeout);
        try {
            const response = await fetchImpl(url, {
                method: head ? 'HEAD' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller?.signal,
            });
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
