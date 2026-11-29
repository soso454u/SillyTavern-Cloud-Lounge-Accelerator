import { CLIENT_VERSION } from '../client-core.js';

const NAME = /^cloud-lounge-static-(?:v2-)?(\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?)$/i;
const MAX_ENTRIES = 2000;

function resourceType(path) {
    if (/\.(?:js|mjs)$/i.test(path)) return '脚本';
    if (/\.css$/i.test(path)) return '样式';
    if (/\.html?$/i.test(path)) return '模板';
    if (/\.(?:png|jpe?g|gif|svg|ico|avif|webp)$/i.test(path)) return '图片';
    if (/\.(?:woff2?|ttf|otf)$/i.test(path)) return '字体';
    return '其他静态资源';
}

async function registrationVersions(controller) {
    const registration = await controller.findRegistration({ refresh: true }).catch(() => undefined);
    const protectedVersions = new Set([CLIENT_VERSION]);
    let undetermined = registration === undefined;
    for (const worker of [registration?.active, registration?.waiting, registration?.installing, navigator.serviceWorker?.controller]) {
        if (!worker || !controller.isOurs({ active: worker })) continue;
        const version = new URL(worker.scriptURL).searchParams.get('v');
        if (version) protectedVersions.add(version);
        else undetermined = true;
    }
    return { protectedVersions, undetermined };
}

export async function inspectResourceCaches(controller, signal) {
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    signal.throwIfAborted();
    if (!globalThis.caches) return { supported: false, estimate, groups: [], partial: false };
    const { protectedVersions, undetermined } = await registrationVersions(controller);
    const groups = [];
    let remaining = MAX_ENTRIES, partial = false;
    for (const name of await caches.keys()) {
        const version = NAME.exec(name)?.[1];
        if (!version) continue;
        signal.throwIfAborted();
        const cache = await caches.open(name);
        const keys = await cache.keys();
        const byType = new Map();
        for (const request of keys) {
            if (remaining <= 0) { partial = true; break; }
            remaining--;
            signal.throwIfAborted();
            const url = new URL(request.url);
            if (url.origin !== location.origin) continue;
            const type = resourceType(url.pathname);
            const group = byType.get(type) ?? {
                name, version, type, count: 0, size: 0, sized: 0,
                obsolete: !undetermined && !protectedVersions.has(version), current: version === CLIENT_VERSION,
            };
            group.count++;
            const response = await cache.match(request);
            const contentLength = response?.headers.get('content-length');
            const length = contentLength === null || contentLength === undefined ? NaN : Number(contentLength);
            if (Number.isSafeInteger(length) && length >= 0) { group.size += length; group.sized++; }
            // Only headers are inspected. Release unread response streams.
            void response?.body?.cancel().catch(() => {});
            byType.set(type, group);
        }
        groups.push(...byType.values());
        if (remaining <= 0) {
            partial = true;
            break;
        }
    }
    return { supported: true, estimate, groups, partial };
}

export async function clearResourceCacheSelection(controller, groups, signal, { obsoleteOnly = false } = {}) {
    const runtime = await registrationVersions(controller);
    const names = new Set(await caches.keys());
    controller.cancelWarmup();
    const results = { success: 0, failed: 0, skipped: 0, size: 0, sized: 0, issues: [] };
    const selected = new Map();
    for (const group of groups) {
        const version = NAME.exec(group.name)?.[1];
        if (!version) continue;
        const types = selected.get(group.name) ?? new Set();
        types.add(group.type);
        selected.set(group.name, types);
    }
    let remaining = MAX_ENTRIES;
    for (const [name, types] of selected) {
        signal.throwIfAborted();
        const version = NAME.exec(name)[1];
        if (!names.has(name) || (obsoleteOnly && (runtime.undetermined || runtime.protectedVersions.has(version)))) {
            results.skipped++;
            continue;
        }
        try {
            const cache = await caches.open(name);
            // Delete entries in place so the active worker's cached Cache object
            // stays attached to Cache Storage. Do not touch version metadata.
            for (const request of await cache.keys()) {
                if (remaining <= 0) break;
                remaining--;
                signal.throwIfAborted();
                const url = new URL(request.url);
                if (url.origin !== location.origin || !types.has(resourceType(url.pathname))) continue;
                try {
                    const response = await cache.match(request);
                    const header = response?.headers.get('content-length');
                    const size = header == null ? NaN : Number(header);
                    void response?.body?.cancel().catch(() => {});
                    if (await cache.delete(request)) {
                        results.success++;
                        if (Number.isSafeInteger(size) && size >= 0) { results.size += size; results.sized++; }
                    } else results.skipped++;
                } catch {
                    results.failed++;
                    if (results.issues.length < 10) results.issues.push({ path: resourceType(url.pathname), reason: '浏览器拒绝移除缓存项' });
                }
            }
        } catch (error) {
            if (error?.name === 'AbortError') throw error;
            results.failed++;
            results.issues.push({ path: name, reason: '浏览器缓存不可用' });
        }
    }
    return results;
}
