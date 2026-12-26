// Serialized into the authenticated homepage. Keep the function self-contained.
// The host already ships js-sha256 in lib.js, including on plain HTTP.
export function earlySettings(scope, sha256, manifestClient, known = [], splitBytes, gear) {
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

    // Compare a small version record and replace the Blob atomically. An older
    // tab finishing late must not roll back or invalidate a newer snapshot.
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
                    return resolve('skipped');
                }
                try {
                    const tx = db.transaction('accounts', action === 'get' ? 'readonly' : 'readwrite');
                    transaction = tx;
                    const table = tx.objectStore('accounts');
                    const version = scope + ':version';
                    const op = table.get(action === 'get' ? scope : version);
                    let result = 'skipped';
                    if (action !== 'get') op.onsuccess = () => {
                        try {
                            if (action === 'put') {
                                if (!enabled || localStorage.getItem(preference) === '0' || op.result?.stamp > value.stamp) return;
                                table.put(value, scope);
                                table.put({ stamp: value.stamp, digest: value.digest }, version);
                                result = 'written';
                            } else if (!value || !op.result || (op.result.digest === value.digest && op.result.stamp === value.stamp)) {
                                table.delete(scope);
                                table.delete(version);
                            }
                        } catch { tx.abort(); }
                    };
                    tx.oncomplete = () => { clearTimeout(timeout); resolve(action === 'get' ? op.result : result); };
                    tx.onabort = fail;
                } catch { fail(); }
                finally { db.close(); }
            };
        });
    }

    async function save(value) {
        try { return await store('put', value); }
        catch (error) {
            // Some WebKit storage backends reject Blob values.
            if (!value || !enabled) throw error;
            const data = await value.data.arrayBuffer();
            if (enabled && snapshot === value) return store('put', { ...value, data });
            return 'skipped';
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

    // Only scan when the authenticated page did not list this base. Prioritize
    // large chunks and keep the entire hint under 4 KiB, even for 128 MiB bases.
    async function recovery(base, signal) {
        const chunks = new Map();
        const data = base.data;
        for (let offset = 0; offset < data.size;) {
            signal?.throwIfAborted?.();
            const bytes = new Uint8Array(await data.slice(offset, offset + 1048576).arrayBuffer());
            offset += splitBytes(bytes, gear, offset + bytes.length === data.size, (chunk, start) => {
                const hash = sha256.create();
                hash.update(chunk);
                const key = hash.hex().slice(0, 8);
                chunks.set(key, { key, offset: offset + start, length: chunk.length });
            });
        }
        const ranges = Array.from(chunks.values()).sort((a, b) => b.length - a.length).slice(0, 720);
        const bytes = new Uint8Array(ranges.length * 4);
        const view = new DataView(bytes.buffer);
        ranges.forEach((chunk, i) => view.setUint32(i * 4, parseInt(chunk.key, 16)));
        const header = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
        return { ranges, header };
    }

    // A delta describes byte ranges in the previous Blob and literal bytes in
    // the response. Never parse or merge the user's JSON on the transfer path.
    async function restore(payload, base, mode, digest, signal, ranges, row) {
        if (!base || payload.size > limit) throw new Error();
        let data = base.data;
        let reused = 0;
        if (mode === 'delta') {
            const header = await payload.slice(0, 262144).text();
            const newline = header.indexOf('\n');
            if (newline < 0) throw new Error();
            const runs = JSON.parse(header.slice(0, newline));
            if (!Array.isArray(runs) || runs.length > 8192) throw new Error();
            const parts = [];
            let cursor = newline + 1, total = 0;
            for (const [offset, length] of runs) {
                if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
                    || length <= 0 || (total += length) > limit) throw new Error();
                const range = offset < -1 ? ranges?.[-2 - offset] : null;
                if (offset < -1 && range?.length !== length) throw new Error();
                const from = offset === -1 ? cursor : range?.offset ?? offset;
                const src = offset === -1 ? payload : base.data;
                if (from + length > src.size) throw new Error();
                parts.push(src.slice(from, from + length));
                if (offset === -1) cursor += length;
                else reused += length;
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
        row.reusedBytes = mode === 'same' ? data.size : reused;
        return data;
    }

    function measuredBytes(url, sent) {
        try {
            const entries = performance.getEntriesByName(url, 'resource')
                .filter(e => Math.abs(e.startTime - sent) <= 5 && e.transferSize > 0 && e.encodedBodySize > 0);
            if (entries.length === 1) return entries[0].encodedBodySize;
        } catch { /* Timing may be unavailable. */ }
    }

    async function read(input, init, headers) {
        const row = trace('pending');
        const stamp = performance.timeOrigin + performance.now();
        const token = ++generation;
        const base = snapshot || (enabled ? await load() : null);
        row.base = !base && !enabled && storage !== 'blocked' ? 'off' : storage;
        headers.set('X-CloudMoon-Base', 'v1.' + scope + '.' + (base?.digest || 'new'));
        let hints;
        if (base && splitBytes && !known.includes(base.digest.slice(0, 16))) {
            try {
                hints = await recovery(base, init.signal);
                headers.set('X-CloudMoon-Chunks', hints.header);
                row.hintBytes = hints.header.length;
            } catch (error) {
                if (init.signal?.aborted) { row.mode = 'cancelled'; throw error; }
                row.match = 'unavailable';
            }
        }
        const sent = performance.now();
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
        const version = response.headers.get('X-CloudMoon-Match');
        if (/^(latest|history|recovered|attempted)$/.test(version)) row.match = version;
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
            try { data = await restore(payload, base, mode, digest, init.signal, hints?.ranges, row); }
            catch (error) {
                if (init.signal?.aborted) { row.mode = 'cancelled'; throw init.signal.reason ?? error; }
                row.mode = 'native';
                row.reason = 'verify';
                if (row.match === 'recovered') row.match = 'attempted';
                if (generation === token) {
                    snapshot = null;
                    if (enabled && base) void store('delete', base).catch(() => {});
                }
                // Only a successful but unusable negotiated patch gets a single native read.
                return native(input, init);
            }
        }
        init.signal?.throwIfAborted?.();
        row.mode = mode;
        const wire = measuredBytes(response.url, sent);
        if (wire) row.wireBytes = wire;
        if (mode !== 'full' && base.fullBytes) row.referenceBytes = base.fullBytes;
        if (token === generation && data.size <= limit) {
            const prefix = digest.slice(0, 16);
            known = [prefix, ...known.filter(value => value !== prefix)].slice(0, 4);
            remember(mode === 'same' ? base : { data, digest, stamp, fullBytes: mode === 'full' ? wire : base.fullBytes });
            if (!enabled) row.write = 'off';
            else if (mode === 'same') row.write = 'unchanged';
            else {
                row.write = 'writing';
                void save(snapshot).then(state => { row.write = state; }, () => {
                    row.write = 'failed';
                    api.failed = row.writeFailed = true;
                });
            }
        } else row.write = 'skipped';
        const resultHeaders = new Headers(response.headers);
        resultHeaders.delete('X-CloudMoon-Settings');
        resultHeaders.delete('X-CloudMoon-Miss');
        resultHeaders.delete('X-CloudMoon-Match');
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
                try { if (snapshot) await save(snapshot); else await store('get'); }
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
            if (!headers.has('Authorization') && !headers.has('Range') && !headers.has('X-CloudMoon-Base') && !headers.has('X-CloudMoon-Chunks')) {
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
