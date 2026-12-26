// Serialized alongside the early settings reader. One native discovery result
// supplies the immediately following plain GETs; nothing goes into web storage.
export function manifestClient(scope, native) {
    const stats = { batches: 0, supplied: 0, used: 0, lastUsed: 0 };
    const manifests = new Map();
    let generation = 0, expiry, until, validUntil = 0;
    function clear() {
        generation++;
        manifests.clear();
        validUntil = 0;
        clearTimeout(expiry);
    }
    async function discover() {
        clear();
        const token = generation;
        const response = await native('/api/extensions/discover', { headers: { 'X-CloudMoon-Manifests': 'v1.' + scope } });
        if (response.status !== 200 || response.redirected) return response;
        let rows;
        try { rows = await response.clone().json(); } catch { return response; }
        if (!Array.isArray(rows) || !rows.some(row => typeof row?.__cloudmoonManifest === 'string')) return response;
        for (const row of rows) {
            if (typeof row?.__cloudmoonManifest !== 'string') continue;
            if (token === generation) manifests.set('/scripts/extensions/' + row.name + '/manifest.json', row.__cloudmoonManifest);
            delete row.__cloudmoonManifest;
        }
        if (token === generation && manifests.size) {
            stats.batches++;
            stats.supplied += manifests.size;
            validUntil = performance.now() + 1500;
            expiry = setTimeout(clear, 1500);
        }
        const headers = new Headers(response.headers);
        for (const name of ['Content-Length', 'Content-Encoding', 'ETag']) headers.delete(name);
        const result = new Response(JSON.stringify(rows), { headers, statusText: response.statusText });
        Object.defineProperty(result, 'url', { value: response.url });
        return result;
    }
    function handle(input, init) {
        if (typeof input !== 'string' || (until && performance.now() > until)) return;
        if (input === '/api/extensions/discover' && init === undefined) {
            until ??= performance.now() + 90000;
            return discover();
        }
        if (input.startsWith('/api/extensions/') || input.startsWith('/api/users/')) clear();
        if (!input.startsWith('/scripts/extensions/') || !input.endsWith('/manifest.json')) return;
        const text = manifests.get(input);
        manifests.delete(input);
        if (!text || init !== undefined || performance.now() > validUntil) return;
        stats.used++;
        stats.lastUsed = Math.round(performance.now());
        const response = new Response(text, { headers: { 'Content-Type': 'application/json' }, statusText: 'OK' });
        Object.defineProperty(response, 'url', { value: new URL(input, location.href).href });
        return Promise.resolve(response);
    }
    return { handle, stats };
}
