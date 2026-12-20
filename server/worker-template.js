import { handleNotificationClick } from '../modules/notification-click.js';
import { createSettingsReader } from './settings-worker.js';
import { STATIC_EXACT_PATHS, STATIC_PATH_PREFIXES, PRIVATE_PATH_PREFIXES, MAX_STATIC_CACHE_ENTRIES, isSafeStaticPath } from '../utils/static-cache-policy.js';
export { STATIC_EXACT_PATHS, STATIC_PATH_PREFIXES, PRIVATE_PATH_PREFIXES, isSafeStaticPath };

export const ACCELERATOR_VERSION = '2.8.12';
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

export function createServiceWorkerSource({ settings = false, staticCache = true } = {}) {
    return `/* CloudMoon · 云月 · 加速 ${ACCELERATOR_VERSION} */
'use strict';

const VERSION = ${JSON.stringify(ACCELERATOR_VERSION)};
const STATIC_CACHE_ENABLED = ${Boolean(staticCache)};
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const LEGACY_CACHE_PREFIX = ${JSON.stringify(LEGACY_CACHE_PREFIX)};
const CACHE_NAME = CACHE_PREFIX + VERSION;
const METADATA_CACHE = CACHE_PREFIX + 'metadata';
const VERSION_SIGNATURE_KEY = '/.cloud-lounge-version-signature';
const MAX_ENTRIES = ${MAX_STATIC_CACHE_ENTRIES};
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_BYTES = 200 * 1024 * 1024;
const SIZE_HEADER = 'x-cloudmoon-cache-bytes';
// Keep the previous two full-size bodies' budget. Small assets can share it.
const MAX_PENDING_BYTES = 2 * MAX_RESOURCE_BYTES;
const MIN_RESERVATION = Math.min(1024 * 1024, MAX_RESOURCE_BYTES);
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
let pendingBytes = 0;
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

async function readBoundedBody(response, reservation) {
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
            // Account for decoded bytes even if Content-Length is compressed or absent.
            if (size > reservation.bytes) {
                const extra = size - reservation.bytes;
                if (pendingBytes + extra > MAX_PENDING_BYTES) return null;
                pendingBytes += extra;
                reservation.bytes = size;
            }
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

async function storeResponse(state, request, response) {
    let source;
    if (state.invalidated || pendingBytes + MIN_RESERVATION > MAX_PENDING_BYTES || !isCacheableResponse(response)
        || Number(response.headers.get('content-length')) > MAX_RESOURCE_BYTES) return false;
    const reservation = { bytes: MIN_RESERVATION };
    pendingBytes += reservation.bytes;
    try {
        source = response.clone();
        const measured = await readBoundedBody(source, reservation);
        if (!measured) return false;
        return await mutateCache(async () => {
            if (state.invalidated) return false;
            await loadIndex(state);
            const previous = state.entries.get(request.url);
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
        pendingBytes -= reservation.bytes;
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
    const response = await fetch(request);
    return { response, writing: state && storeResponse(state, request, response) };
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

async function acceptVersionSignature(signature) {
    if (typeof signature !== 'string' || !signature.trim()) return false;
    const metadata = await caches.open(METADATA_CACHE);
    const key = new Request(new URL(VERSION_SIGNATURE_KEY, self.location.origin));
    const stored = await metadata.match(key);
    const previous = stored ? await stored.text() : '';
    // Activation already evicts the old version's bucket. Keep this version's
    // newly fetched assets only if the complete host file signature matches.
    const sameHost = signature.startsWith(VERSION + ':') && /^[0-9]+[.][0-9]+[.][0-9]+:/.test(previous)
        && previous.slice(previous.indexOf(':')) === signature.slice(VERSION.length);
    if (previous && previous !== signature && !sameHost) await clearResourceCaches();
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
            settings: settingsRead?.status(clientId) ?? null,
            compression: Boolean(settingsRead),
            staticCache: STATIC_CACHE_ENABLED,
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

const settingsRead = ${settings ? '(' + createSettingsReader.toString() + ')(VERSION, cancelBody, METADATA_CACHE)' : 'null'};

self.addEventListener('fetch', event => {
    settingsRead?.onFetch(event);
    if (event.request.mode === 'navigate') return;
    if (!STATIC_CACHE_ENABLED || !isEligibleRequest(event.request)) return;
    const pending = cacheFirst(event.request, event.clientId);
    event.respondWith(pending.then(({ response }) => response));
    event.waitUntil(pending.then(({ writing }) => writing, () => {}));
});

self.addEventListener('message', event => {
    const data = event.data || {};
    const reply = payload => event.ports?.[0]?.postMessage(payload);
    const run = promise => event.waitUntil(promise.then(payload => reply({ ok: true, ...payload })).catch(error => reply({ ok: false, error: String(error) })));
    if (data.type === 'CLOUDMOON_NOTIFICATION_CAPABILITY') reply({ cloudmoonNotifications: true });
    // A still-open older client may be waiting on its message port.
    else if (data.type === 'WARM') reply({ ok: true, skipped: true, warmed: 0 });
    else if (data.type === 'STATS') run(getStats(event.source?.id));
    else if (data.type === 'CLEAR') run(clearResourceCaches().then(cleared => ({ cleared })));
    else if (data.type === 'VERSION_SIGNATURE') {
        settingsRead?.ready(event.source?.id);
        run(acceptVersionSignature(data.signature).then(changed => ({ changed, version: VERSION })));
    }
});
`;
}
