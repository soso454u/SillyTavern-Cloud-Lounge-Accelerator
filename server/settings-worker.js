// Serialized into the root worker only after a matching post-login handshake.
// Navigation is observed, never answered. Only the new document can use its slot.
export function createSettingsReader(version, cancelBody, metadataCache) {
    const origin = self.location.origin;
    const starts = new Set();
    const header = 'X-CloudMoon-Settings';
    const retryKey = new Request(origin + '/.cloud-lounge-settings-retry');
    let resumeAt = 0;
    let restored;

    // Workers can be recycled between an HTTP error and the host's reload.
    // Persist only the deadline, never the response, account or request headers.
    async function restorePause() {
        try {
            const cache = await caches.open(metadataCache);
            const stored = await cache.match(retryKey);
            const until = stored && Number(await stored.text());
            if (Number.isSafeInteger(until)) resumeAt = Math.max(resumeAt, until);
            return cache;
        } catch {
            return null;
        }
    }

    async function read(request) {
        const cache = await (restored ??= restorePause());
        if (!cache || Date.now() < resumeAt) return fetch(request);
        let response;
        try {
            // Preserve the untouched request for one native fallback. Never
            // replay a custom payload, or store a settings body in CacheStorage.
            if (await request.clone().text() !== '{}' || Date.now() < resumeAt) return fetch(request);
            const headers = new Headers(request.headers);
            headers.set(header, version);
            response = await fetch(new Request(origin + '/api/plugins/cloud-lounge-accelerator/settings/get', {
                method: 'POST', headers, body: '{}', cache: 'no-store', mode: 'same-origin',
                redirect: 'manual', signal: request.signal,
            }));
            if (response.status === 200 && response.headers.get(header) === version
                && response.headers.get('content-type')?.startsWith('application/json') && response.body) {
                // Fetch has already decoded the stream. A fresh Response keeps
                // the caller's original response URL without copying the body.
                const output = new Headers(response.headers);
                output.delete(header);
                output.delete('content-length');
                output.delete('content-encoding');
                return new Response(response.body, { headers: output });
            }
        } catch (error) {
            if (request.signal.aborted || error.name === 'AbortError') throw error;
        }
        // Only pause the optional route. Authentication, rate limits and
        // explicit retry instructions must never trigger a second request.
        const retry = response?.headers.get('retry-after');
        const now = Date.now();
        const until = retry && (/^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry));
        resumeAt = Math.max(resumeAt, now + 60000, until || 0);
        try {
            await cache.put(retryKey, new Response(String(resumeAt)));
        } catch { /* Retain the in-memory pause if storage is full. */ }
        if (response && (retry || [401, 403, 407, 429].includes(response.status))) return response;
        if (response) cancelBody(response);
        return fetch(request);
    }

    function onFetch(event) {
        const request = event.request;
        if (request.mode === 'navigate') {
            if (event.resultingClientId && request.method === 'GET' && request.destination === 'document'
                && request.url.startsWith(origin + '/') && new URL(request.url).pathname === '/' && Date.now() >= resumeAt) {
                if (starts.size >= 32) starts.delete(starts.values().next().value);
                starts.add(event.resultingClientId);
            }
            return;
        }
        if (request.method !== 'POST' || request.url !== origin + '/api/settings/get'
            || !starts.delete(event.clientId) || Date.now() < resumeAt) return;
        if (request.cache !== 'no-cache' || request.credentials !== 'same-origin' || request.integrity || request.keepalive
            || request.headers.has('authorization') || request.headers.has('content-encoding')
            || !request.headers.has('x-csrf-token') || request.headers.get('content-type') !== 'application/json') return;
        event.respondWith(read(request));
    }
    return { onFetch, ready: clientId => starts.delete(clientId) };
}
