// Serialized into the authenticated homepage. Keep the function self-contained.
// The host already ships js-sha256 in lib.js, including on plain HTTP.
export function earlySettings(scope, sha256, manifestClient) {
    const key = Symbol.for('cloudmoon.settings.v1');
    if (window[key] || !sha256?.create || !window.fetch) return;
    const started = performance.now();
    const native = window.fetch;
    const batch = manifestClient?.(scope, native);
    const preference = 'cloudmoon-settings-v1-' + scope;
    const limit = 128 * 1024 * 1024;
    let snapshot, pending, expiry, enabled = false, generation = 0, storage = 'off';
    const reads = [];
    function trace(mode) {
        const row = { at: Math.round(performance.now()), mode };
        if (reads.length < 12) reads.push(row);
        return row;
    }
    try {
        const saved = localStorage.getItem(preference);
        enabled = saved === null || saved === '1';
    } catch { storage = 'blocked'; }

    // A single record per account. Close the database after each operation.
    function store(action, value) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('cloudmoon-settings-v1', 1);
            let expired = false;
            let transaction;
            const timeout = setTimeout(() => {
                expired = true;
                try { transaction?.abort(); } catch {}
                reject(new DOMException('本机存储超时', 'TimeoutError'));
            }, action === 'get' ? 1500 : 15000);
            function fail() {
                clearTimeout(timeout);
                reject(new Error('本机存储不可用或空间不足'));
            }
            request.onupgradeneeded = () => request.result.createObjectStore('accounts');
            request.onerror = fail;
            request.onsuccess = () => {
                const db = request.result;
                if (expired || (action === 'put' && !enabled)) {
                    clearTimeout(timeout);
                    db.close();
                    return resolve();
                }
                try {
                    const tx = db.transaction('accounts', action === 'get' ? 'readonly' : 'readwrite');
                    transaction = tx;
                    const table = tx.objectStore('accounts');
                    const op = action === 'put' ? table.put(value, scope) : table[action](scope);
                    tx.oncomplete = () => { clearTimeout(timeout); resolve(op.result); };
                    tx.onabort = fail;
                } catch { fail(); }
                finally { db.close(); }
            };
        });
    }

    async function save(value) {
        try { await store('put', value); }
        catch (error) {
            // Some WebKit storage backends reject Blob values.
            if (!value || !enabled) throw error;
            const data = await value.data.arrayBuffer();
            if (enabled && snapshot === value) await store('put', { digest: value.digest, data });
        }
    }

    function remember(value, source = 'memory') {
        clearTimeout(expiry);
        snapshot = value;
        storage = source;
        expiry = setTimeout(() => { snapshot = null; }, 600000);
    }
    function load() {
        if (snapshot || !enabled) return snapshot;
        if (!pending) {
            pending = store('get').then(value => {
                if (value?.data instanceof ArrayBuffer) value.data = new Blob([value.data]);
                if (!snapshot && enabled && value?.data instanceof Blob && value.data.size <= limit
                    && /^[a-f0-9]{64}$/.test(value.digest)) remember(value, 'disk');
                else if (!snapshot) storage = value == null ? 'empty' : 'invalid';
            }).catch(error => {
                storage = error.name === 'TimeoutError' ? 'timeout' : 'read-error';
                api.failed = true;
            }).finally(() => { pending = null; });
        }
        return pending.then(() => snapshot);
    }

    // A delta describes byte ranges in the previous Blob and literal bytes in
    // the response. Never parse or merge the user's JSON on the transfer path.
    async function restore(payload, base, mode, digest, signal) {
        if (!base || payload.size > limit) throw new Error();
        let data = base.data;
        if (mode === 'delta') {
            const header = await payload.slice(0, 262144).text();
            const newline = header.indexOf('\n');
            if (newline < 0) throw new Error();
            const runs = JSON.parse(header.slice(0, newline));
            if (!Array.isArray(runs) || runs.length > 8192) throw new Error();
            const parts = [];
            let cursor = newline + 1, total = 0;
            for (const [offset, length] of runs) {
                if (!Number.isSafeInteger(offset) || offset < -1 || !Number.isSafeInteger(length)
                    || length <= 0 || (total += length) > limit) throw new Error();
                const from = offset < 0 ? cursor : offset;
                const src = offset < 0 ? payload : base.data;
                if (from + length > src.size) throw new Error();
                parts.push(src.slice(from, from + length));
                if (offset < 0) cursor += length;
            }
            if (cursor !== payload.size) throw new Error();
            data = new Blob(parts);
        }
        const hash = sha256.create();
        const step = 512 * 1024;
        for (let i = 0; i < data.size; i += step) {
            signal?.throwIfAborted?.();
            hash.update(new Uint8Array(await data.slice(i, i + step).arrayBuffer()));
        }
        if (hash.hex() !== digest) throw new Error();
        return data;
    }

    async function read(input, init, headers) {
        const row = trace('pending');
        const token = ++generation;
        const base = snapshot || (enabled ? await load() : null);
        row.base = !base && !enabled && storage !== 'blocked' ? 'off' : storage;
        headers.set('X-CloudMoon-Base', 'v1.' + scope + '.' + (base?.digest || 'new'));
        const response = await native(input, { ...init, headers }).catch(error => {
            row.mode = init.signal?.aborted ? 'cancelled' : 'network';
            throw error;
        });
        if (response.status !== 200 || response.redirected) {
            row.mode = 'http';
            row.status = response.status;
            return response;
        }
        const reason = response.headers.get('X-CloudMoon-Miss');
        if (/^(no-index|index-changed|large-change|busy|encoding|policy|format|size|server-off|scope)$/.test(reason)) row.reason = reason;
        const match = /^(full|delta|same)\.([a-f0-9]{64})$/.exec(response.headers.get('X-CloudMoon-Settings'));
        if (!match) {
            row.mode = 'native';
            if (response.headers.get('Content-Type')?.startsWith('application/vnd.cloudmoon.settings-delta')) {
                row.reason = 'missing-header';
                await response.body?.cancel();
                return native(input, init);
            }
            return response;
        }
        const [, mode, digest] = match;
        const payload = await response.blob().catch(error => {
            row.mode = init.signal?.aborted ? 'cancelled' : 'network';
            throw error;
        });
        let data = payload;
        if (mode !== 'full') {
            try { data = await restore(payload, base, mode, digest, init.signal); }
            catch (error) {
                if (init.signal?.aborted) { row.mode = 'cancelled'; throw init.signal.reason ?? error; }
                row.mode = 'native';
                row.reason = 'verify';
                if (generation === token) {
                    snapshot = null;
                    if (enabled) void store('delete').catch(() => {});
                }
                // Only a successful but unusable negotiated patch gets a single native read.
                return native(input, init);
            }
        }
        init.signal?.throwIfAborted?.();
        row.mode = mode;
        if (token === generation && data.size <= limit) {
            remember({ data, digest });
            if (enabled && mode !== 'same') void save(snapshot).catch(() => { api.failed = row.writeFailed = true; });
        }
        const resultHeaders = new Headers(response.headers);
        resultHeaders.delete('X-CloudMoon-Settings');
        resultHeaders.delete('X-CloudMoon-Miss');
        if (mode !== 'full') {
            resultHeaders.delete('Content-Encoding');
            resultHeaders.delete('Content-Length');
        }
        resultHeaders.set('Content-Type', 'application/json; charset=utf-8');
        const result = new Response(data, { headers: resultHeaders, statusText: response.statusText });
        Object.defineProperty(result, 'url', { value: response.url });
        return result;
    }

    const api = {
        started, failed: false, needsClear: false, manifests: batch?.stats, reads,
        get enabled() { return enabled; },
        async persist(on) {
            if (on) {
                localStorage.setItem(preference, '1');
                enabled = true;
                try { await save(snapshot || null); }
                catch (err) { enabled = false; localStorage.setItem(preference, '0'); throw err; }
            } else {
                enabled = false;
                localStorage.setItem(preference, '0');
                try { await store('delete'); }
                catch (err) { api.failed = api.needsClear = true; throw err; }
            }
            api.failed = api.needsClear = false;
        },
    };
    window[key] = api;
    window.addEventListener('storage', event => {
        if ((event.key === preference || event.key === null) && event.newValue !== '1') enabled = false;
    });
    if (enabled) void load();
    window.fetch = function fetch(input, init) {
        const manifest = batch?.handle(input, init);
        if (manifest) return manifest;
        const settings = typeof input === 'string' && (input === '/api/settings/get' || input === location.origin + '/api/settings/get');
        if (settings
            && init?.method?.toUpperCase() === 'POST' && (init.body == null || init.body === '{}' || init.body === '')
            && init.cache !== 'no-store' && init.cache !== 'reload' && init.credentials !== 'omit'
            && !init.integrity && !init.keepalive && init.mode !== 'no-cors') {
            const headers = new Headers(init.headers);
            if (!headers.has('Authorization') && !headers.has('Range') && !headers.has('X-CloudMoon-Base')) {
                return read(input, init, headers);
            }
        }
        if (settings || (typeof input === 'string' && input.startsWith('/api/settings/get?'))
            || (typeof Request !== 'undefined' && input instanceof Request && input.url === location.origin + '/api/settings/get')
            || (typeof URL !== 'undefined' && input instanceof URL && input.origin === location.origin && input.pathname === '/api/settings/get')) {
            trace('bypass');
        }
        return native.apply(this, arguments);
    };
}
