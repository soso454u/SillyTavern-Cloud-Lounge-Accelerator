import { handleNotificationClick } from '../modules/notification-click.js';
import { STATIC_EXACT_PATHS, STATIC_PATH_PREFIXES, PRIVATE_PATH_PREFIXES, MAX_STATIC_CACHE_ENTRIES, isSafeStaticPath } from '../utils/static-cache-policy.js';
export { STATIC_EXACT_PATHS, STATIC_PATH_PREFIXES, PRIVATE_PATH_PREFIXES, isSafeStaticPath };

export const ACCELERATOR_VERSION = '2.8.9';
export const CACHE_PREFIX = 'cloud-lounge-static-v2-';
export const LEGACY_CACHE_PREFIX = 'cloud-lounge-static-';

export function isCacheableResponseMetadata({ status, type = 'basic', headers = {}, redirected = false } = {}) {
    const normalized = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    return status === 200
        && ['basic', 'default'].includes(type)
        && redirected !== true
        && !normalized.has('www-authenticate')
        && !normalized.has('proxy-authenticate');
}

export function createServiceWorkerSource() {
    return `/* CloudMoon · 云月 · 加速 ${ACCELERATOR_VERSION} */
'use strict';

const VERSION = ${JSON.stringify(ACCELERATOR_VERSION)};
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const LEGACY_CACHE_PREFIX = ${JSON.stringify(LEGACY_CACHE_PREFIX)};
const CACHE_NAME = CACHE_PREFIX + VERSION;
const METADATA_CACHE = CACHE_PREFIX + 'metadata';
const VERSION_SIGNATURE_KEY = '/.cloud-lounge-version-signature';
const MAX_ENTRIES = ${MAX_STATIC_CACHE_ENTRIES};
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 200 * 1024 * 1024;
const SIZE_HEADER = 'x-cloudmoon-cache-bytes';
const MAX_CONCURRENT_STORES = 2;
const WARM_LIMIT = 12;
const WARM_GAP_MS = 1000;
const PAUSE_KEY = new URL('/.cloud-lounge-warm-until', self.location.origin).href;
let warming = false;
let warmUntil = 0;
let nextWarmAt = 0;
const STATIC_EXACT_PATHS = ${JSON.stringify(STATIC_EXACT_PATHS)};
const STATIC_PATH_PREFIXES = ${JSON.stringify(STATIC_PATH_PREFIXES)};
const PRIVATE_PATH_PREFIXES = ${JSON.stringify(PRIVATE_PATH_PREFIXES)};
let runtimeHits = 0;
let runtimeMisses = 0;
let runtimeWrites = 0;
// Bounded per-client counters, reset when the worker restarts. No URL log.
const pages = new Map();
function notePage(clientId, hit) {
    if (!clientId) return;
    if (!pages.has(clientId)) {
        if (pages.size >= 24) pages.delete(pages.keys().next().value);
        pages.set(clientId, { hits: 0, misses: 0 });
    }
    pages.get(clientId)[hit ? 'hits' : 'misses']++;
}
let runtimeCachePromise = null;
let mutations = Promise.resolve();
let activeStores = 0;
let clearing = false;

${isSafeStaticPath.toString()}

function isEligibleRequest(request) {
    if (!request || request.method !== 'GET') return false;
    if (request.cache === 'no-store' || request.headers.has('range')) return false;
    const url = new URL(request.url);
    return url.origin === self.location.origin && isSafeStaticPath(url.pathname);
}

function isCacheableResponse(response) {
    return response.status === 200
        && response.type === 'basic'
        && !response.redirected
        && !response.headers.has('www-authenticate')
        && !response.headers.has('proxy-authenticate');
}

function openRuntimeCache() {
    if (clearing) return Promise.reject(new Error('Static cache is being cleared'));
    if (!runtimeCachePromise) {
        runtimeCachePromise = caches.open(CACHE_NAME).then(cache => ({
            cache, entries: null, bytes: 0, invalidated: false, recentHits: new Set(),
        })).catch(error => {
            runtimeCachePromise = null;
            throw error;
        });
    }
    return runtimeCachePromise;
}

function mutateCache(change) {
    const pending = mutations.then(change);
    mutations = pending.catch(() => {});
    return pending;
}

function cancelBody(response) {
    if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {});
}

function noteHit(state, url) {
    if (state.entries) {
        const bytes = state.entries.get(url);
        if (bytes === undefined) return;
        state.entries.delete(url);
        state.entries.set(url, bytes);
    } else {
        state.recentHits.delete(url);
        state.recentHits.add(url);
        if (state.recentHits.size > MAX_ENTRIES) state.recentHits.delete(state.recentHits.values().next().value);
    }
}

async function loadIndex(state) {
    if (state.entries) return;
    const entries = new Map();
    let bytes = 0;
    for (const request of await state.cache.keys()) {
        const response = await state.cache.match(request, { ignoreVary: true });
        const storedSize = response?.headers.get(SIZE_HEADER);
        const size = Number(storedSize);
        cancelBody(response);
        if (storedSize == null || !Number.isSafeInteger(size) || size < 0 || size > MAX_RESOURCE_BYTES) {
            await state.cache.delete(request, { ignoreVary: true });
            continue;
        }
        entries.set(request.url, size);
        bytes += size;
    }
    state.bytes = bytes;
    state.entries = entries;
    // Cache.keys() restores insertion order after a worker restart. Hits in
    // this worker then move resources to the end without disk writes on hits.
    for (const url of state.recentHits) noteHit(state, url);
    state.recentHits.clear();
}

async function readBoundedBody(response) {
    if (!response.body) return { body: null, size: 0 };
    const reader = response.body.getReader();
    const parts = [];
    let size = 0, complete = false;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                complete = true;
                return { body: new Blob(parts), size };
            }
            size += value.byteLength;
            if (size > MAX_RESOURCE_BYTES) return null;
            parts.push(value);
        }
    } finally {
        // With a cloned response, cancellation can wait for the original
        // branch to finish. Never wait for it in the cache write path.
        if (!complete) void reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

async function removeEntry(state, url) {
    await state.cache.delete(url, { ignoreVary: true });
    state.bytes -= state.entries.get(url);
    state.entries.delete(url);
}

async function storeResponse(state, request, response, { warm = false } = {}) {
    let source = warm ? response : null;
    let reserved = false;
    try {
        if (state.invalidated || activeStores >= MAX_CONCURRENT_STORES || !isCacheableResponse(response)
            || Number(response.headers.get('content-length')) > MAX_RESOURCE_BYTES) return false;
        activeStores++;
        reserved = true;
        source ??= response.clone();
        const measured = await readBoundedBody(source);
        if (!measured) return false;
        return await mutateCache(async () => {
            if (state.invalidated) return false;
            await loadIndex(state);
            const previous = state.entries.get(request.url);
            if (warm && (previous !== undefined || state.entries.size >= MAX_ENTRIES
                || state.bytes + measured.size > MAX_CACHE_BYTES)) return false;
            if (previous !== undefined) await removeEntry(state, request.url);
            while (state.entries.size >= MAX_ENTRIES || state.bytes + measured.size > MAX_CACHE_BYTES) {
                await removeEntry(state, state.entries.keys().next().value);
            }
            const headers = new Headers(response.headers);
            headers.set(SIZE_HEADER, String(measured.size));
            await state.cache.put(request, new Response(measured.body, { status: response.status, statusText: response.statusText, headers }));
            state.entries.set(request.url, measured.size);
            state.bytes += measured.size;
            runtimeWrites++;
            return true;
        });
    } catch {
        // Storage, body read or quota failures never replace the network response.
        return false;
    } finally {
        cancelBody(source);
        if (reserved) activeStores--;
    }
}

async function cacheFirst(request, clientId) {
    let state;
    try {
        state = await openRuntimeCache();
        const refresh = request.cache === 'reload' || request.cache === 'no-cache';
        const cached = !refresh && !state.invalidated && await state.cache.match(request);
        if (cached && !state.invalidated) {
            notePage(clientId, true);
            runtimeHits += 1;
            noteHit(state, request.url);
            return { response: cached };
        }
        cancelBody(cached);
    } catch {
        // Storage can be disabled or unavailable as a worker starts.
        state = null;
    }
    notePage(clientId, false);
    runtimeMisses += 1;
    const response = await fetch(new Request(request, { cache: 'no-cache', credentials: 'same-origin' }));
    // Never delay or retry a foreground request on behalf of warmup.
    const writing = shouldPause(response) ? pauseWarmup(response) : state && storeResponse(state, request, response);
    return { response, writing };
}

function isExtensionMutation(request) {
    if (!request || request.method === 'GET') return false;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return false;
    return ['/api/extensions/install', '/api/extensions/update', '/api/extensions/delete', '/api/extensions/move', '/api/extensions/switch'].includes(url.pathname);
}

function clearResourceCaches() {
    return mutateCache(async () => {
        clearing = true;
        try {
            const state = await runtimeCachePromise?.catch(() => null);
            if (state) state.invalidated = true;
            const names = await caches.keys();
            const ownNames = names.filter(name => (
                name.startsWith(CACHE_PREFIX) || name.startsWith(LEGACY_CACHE_PREFIX)
            ) && name !== METADATA_CACHE);
            const results = await Promise.all(ownNames.map(name => caches.delete(name)));
            return results.filter(Boolean).length;
        } finally {
            runtimeCachePromise = null;
            clearing = false;
        }
    });
}

function shouldPause(response) {
    return [401, 403, 429].includes(response.status) || response.headers.has('retry-after');
}

async function readWarmDeadline() {
    const metadata = await caches.open(METADATA_CACHE);
    const stored = await metadata.match(PAUSE_KEY);
    if (stored) {
        const until = Number(await stored.text());
        if (Number.isFinite(until)) warmUntil = Math.max(warmUntil, until);
    }
    return metadata;
}

async function pauseWarmup(response) {
    const now = Date.now();
    const retry = response?.headers.get('retry-after')?.trim();
    const until = retry && (/^[0-9]+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry));
    const deadline = Math.max(now + 60000, Number.isFinite(until) ? until : 0);
    if (deadline <= warmUntil) return;
    warmUntil = deadline;
    // Keep backoff across reloads and worker restarts, outside the asset cache.
    try {
        await mutateCache(async () => {
            const metadata = await readWarmDeadline();
            await metadata.put(PAUSE_KEY, new Response(String(warmUntil)));
        });
    } catch { /* The in-memory deadline still applies without storage. */ }
}

async function forwardMutation(request) {
    const response = await fetch(new Request(request, { credentials: 'same-origin' }));
    if (shouldPause(response)) await pauseWarmup(response);
    else if (response.status === 200 && !response.headers.has('www-authenticate') && !response.headers.has('proxy-authenticate')) {
        // /update changes third-party files, already excluded from this cache.
        // Do not force a cold reload of every unrelated built-in asset.
        if (new URL(request.url).pathname === '/api/extensions/update') await pauseWarmup();
        else await clearResourceCaches();
    }
    return response;
}

async function warmUrls(urls, clientId) {
    let warmed = 0;
    const skipped = () => ({ warmed, skipped: true });
    if (warming || Date.now() < warmUntil) return skipped();
    warming = true;
    try {
        await readWarmDeadline();
        if (Date.now() < warmUntil) return skipped();
        const state = await openRuntimeCache();
        const deadline = Date.now() + 24000;
        const stopped = () => state.invalidated || clearing || Date.now() < warmUntil || Date.now() >= deadline;
        let attempts = 0;
        const seen = new Set();
        for (const rawUrl of Array.isArray(urls) ? urls.slice(0, MAX_ENTRIES) : []) {
            if (stopped()) return skipped();
            if (attempts >= WARM_LIMIT || state.entries?.size >= MAX_ENTRIES || state.bytes >= MAX_CACHE_BYTES) break;
            let request;
            try { request = new Request(new URL(rawUrl, self.location.origin), { credentials: 'same-origin' }); }
            catch { continue; }
            if (!isEligibleRequest(request) || seen.has(request.url)) continue;
            seen.add(request.url);
            const cached = await state.cache.match(request);
            if (cached) { cancelBody(cached); continue; }
            const delay = nextWarmAt - Date.now();
            if (delay > 0) {
                await new Promise(resolve => setTimeout(resolve, delay));
                // The page may have fetched the resource while we waited.
                const hit = await state.cache.match(request);
                if (hit) { cancelBody(hit); continue; }
            }
            if (clientId && self.clients?.get) {
                const client = await self.clients.get(clientId);
                if (!client || client.visibilityState === 'hidden') return skipped();
            }
            if (stopped()) return skipped();
            nextWarmAt = Date.now() + WARM_GAP_MS;
            attempts++;
            let response;
            try { response = await fetch(request); }
            catch { return skipped(); }
            if (shouldPause(response)) {
                cancelBody(response);
                await pauseWarmup(response);
                return skipped();
            }
            if (await storeResponse(state, request, response, { warm: true })) warmed++;
        }
        return { warmed };
    } finally {
        warming = false;
    }
}

async function acceptVersionSignature(signature) {
    if (typeof signature !== 'string' || !signature.trim()) return false;
    const metadata = await caches.open(METADATA_CACHE);
    const key = new Request(new URL(VERSION_SIGNATURE_KEY, self.location.origin));
    const stored = await metadata.match(key);
    const previous = stored ? await stored.text() : '';
    if (previous && previous !== signature) {
        await pauseWarmup();
        await clearResourceCaches();
    }
    if (previous !== signature) await metadata.put(key, new Response(signature));
    return previous !== signature;
}

async function getStats(clientId) {
    const state = await openRuntimeCache();
    return mutateCache(async () => {
        if (!state.invalidated) await loadIndex(state);
        return {
            version: VERSION,
            entries: state.invalidated ? 0 : state.entries.size,
            bytes: state.invalidated ? 0 : state.bytes,
            maxBytes: MAX_CACHE_BYTES,
            page: pages.get(clientId) ?? null,
            hits: runtimeHits,
            misses: runtimeMisses,
            writes: runtimeWrites,
        };
    });
}

${handleNotificationClick.toString()}
self.addEventListener('notificationclick', handleNotificationClick);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter(name => (
            name.startsWith(LEGACY_CACHE_PREFIX) || name.startsWith(CACHE_PREFIX)
        ) && name !== CACHE_NAME && name !== METADATA_CACHE).map(name => caches.delete(name)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    if (event.request.mode === 'navigate') return;
    if (isExtensionMutation(event.request)) {
        event.respondWith(forwardMutation(event.request));
        return;
    }
    if (!isEligibleRequest(event.request)) return;
    const pending = cacheFirst(event.request, event.clientId);
    event.respondWith(pending.then(({ response }) => response));
    event.waitUntil(pending.then(({ writing }) => writing, () => {}));
});

self.addEventListener('message', event => {
    const data = event.data || {};
    const reply = payload => event.ports?.[0]?.postMessage(payload);
    const run = promise => event.waitUntil(promise.then(payload => reply({ ok: true, ...payload })).catch(error => reply({ ok: false, error: String(error) })));
    if (data.type === 'CLOUDMOON_NOTIFICATION_CAPABILITY') reply({ cloudmoonNotifications: true });
    else if (data.type === 'WARM') run(warmUrls(data.urls, event.source?.id));
    else if (data.type === 'STATS') run(getStats(event.source?.id));
    else if (data.type === 'CLEAR') run(clearResourceCaches().then(cleared => ({ cleared })));
    else if (data.type === 'VERSION_SIGNATURE') run(acceptVersionSignature(data.signature).then(changed => ({ changed, version: VERSION })));
});
`;
}
