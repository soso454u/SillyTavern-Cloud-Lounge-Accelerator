import { readStatus } from './status-read.js';
import { isCloudMoonWorker } from './worker-ownership.js';
import { CLIENT_VERSION, connectionAllowsWarmup } from '../client-core.js';
import { isIosFamily } from '../utils/device-profile.js';
import { cancelIdle, requestIdle } from '../utils/feature-detection.js';
import { isSafeStaticPath, MAX_STATIC_CACHE_ENTRIES, STATIC_EXACT_PATHS } from '../utils/static-cache-policy.js';

const PLUGIN_ID = 'cloud-lounge-accelerator';
const API_BASE = `/api/plugins/${PLUGIN_ID}`;
const CACHE_PREFIX = 'cloud-lounge-static-';
const WARM_KEY = 'cloud-lounge-accelerator:last-warm-signature';
const HTTP_CACHE_PROBE_URLS = Object.freeze(['/style.css', '/script.js']);
const MIN_NATIVE_CACHE_SECONDS = 300;

export function serverVersionMatchesClient(version) {
    return typeof version === 'string' && version === CLIENT_VERSION;
}

function readHeader(headers, name) {
    if (typeof headers?.get === 'function') return headers.get(name) || '';
    if (!headers || typeof headers !== 'object') return '';
    const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
    return entry ? String(entry[1]) : '';
}

export function hasReliableNativeHttpCache(headers, {
    minimumFreshSeconds = MIN_NATIVE_CACHE_SECONDS,
    now = Date.now(),
} = {}) {
    const cacheControl = readHeader(headers, 'cache-control');
    if (/(?:^|,)\s*(?:no-store|no-cache)(?:\s*(?:,|$|=))/i.test(cacheControl)) return false;

    const age = Math.max(0, Number.parseInt(readHeader(headers, 'age'), 10) || 0);
    const maxAgeMatch = cacheControl.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i);
    if (maxAgeMatch) return Number.parseInt(maxAgeMatch[1], 10) - age >= minimumFreshSeconds;

    const expiresAt = Date.parse(readHeader(headers, 'expires'));
    if (!Number.isFinite(expiresAt)) return false;
    const serverDate = Date.parse(readHeader(headers, 'date'));
    const baseline = Number.isFinite(serverDate) ? serverDate : now;
    return (expiresAt - baseline) / 1000 - age >= minimumFreshSeconds;
}

export function isIOSStandaloneEnvironment({
    userAgent = '',
    platform = '',
    maxTouchPoints = 0,
    standalone = false,
    displayModeStandalone = false,
} = {}) {
    return isIosFamily({ userAgent, platform, maxTouchPoints })
        && (standalone === true || displayModeStandalone === true);
}

export function isIOSStandalone() {
    return isIOSStandaloneEnvironment({
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        maxTouchPoints: navigator.maxTouchPoints,
        standalone: navigator.standalone,
        displayModeStandalone: window.matchMedia?.('(display-mode: standalone)')?.matches,
    });
}

export class CacheController {
    #generation = 0;
    #canWarm = false;
    #workerChange;
    #pendingHealth;
    #readController;

    constructor({
        onStatus = null,
        startup = null,
        detectIOSStandalone = isIOSStandalone,
        fetchImpl = (...args) => fetch(...args),
    } = {}) {
        this.onStatus = onStatus;
        this.startup = startup;
        this.detectIOSStandalone = detectIOSStandalone;
        this.fetchImpl = fetchImpl;
        this.registration = undefined;
        this.health = null;
        this.backendMissing = false;
        this.state = 'unknown';
        this.stats = null;
        this.idleHandle = null;
        this.pendingMessages = new Set();
        this.#readController = typeof AbortController === 'function' ? new AbortController() : null;
    }

    isSupported() {
        return window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window;
    }

    async probe({ force = false } = {}) {
        if (!this.isSupported()) {
            this.state = 'unsupported';
            return null;
        }
        if (this.#pendingHealth) return this.#pendingHealth;
        if (!force && this.health) return this.health;
        // A newer start can share this read. Only stop or replacement invalidates it.
        const pending = this.readHealth(() => this.#pendingHealth === pending).finally(() => {
            if (this.#pendingHealth === pending) this.#pendingHealth = null;
        });
        return this.#pendingHealth = pending;
    }

    async readHealth(isCurrent) {
        this.health = null;
        try {
            const { response, payload } = await readStatus(this.fetchImpl, `${API_BASE}/health`, { signal: this.#readController?.signal });
            if (!isCurrent()) return null;
            if (!response.ok) {
                this.backendMissing = response.status === 404;
                this.state = response.status === 404 ? 'missing' : 'error';
                return null;
            }
            if (!payload?.ok) throw new Error('服务端健康检查返回无效');
            this.backendMissing = false;
            this.health = payload;
            this.state = serverVersionMatchesClient(payload.version) ? 'available' : 'version-mismatch';
            return payload;
        } catch {
            if (!isCurrent()) return null;
            this.backendMissing = false;
            this.state = 'error';
            return null;
        }
    }

    async findRegistration({ refresh = false } = {}) {
        if (!('serviceWorker' in navigator)) return null;
        if (!refresh && this.registration !== undefined) return this.registration;
        const scope = new URL('/', location.href).href;
        const registrations = await navigator.serviceWorker.getRegistrations();
        this.registration = registrations.find(item => item.scope === scope) || null;
        return this.registration;
    }

    isOurs(registration) {
        return isCloudMoonWorker(registration, location.href);
    }

    async register() {
        if (!await this.probe()) return null;
        const existing = await this.findRegistration({ refresh: true });
        if (existing && !this.isOurs(existing)) throw new Error('站点根路径已有其他 Service Worker，未覆盖');
        this.registration = await navigator.serviceWorker.register(`${API_BASE}/service-worker.js?v=${CLIENT_VERSION}`, {
            scope: '/',
            updateViaCache: 'none',
        });
        // register() already performs the script update check.
        return this.registration;
    }

    async probeNativeHttpCache() {
        try {
            const responses = await Promise.all(HTTP_CACHE_PROBE_URLS.map(url =>
                readStatus(this.fetchImpl, url, { head: true, signal: this.#readController?.signal })));
            if (responses.some(({ response }) => [401, 403, 429].includes(response.status) || response.headers?.has?.('retry-after'))) return null;
            return responses.every(({ response }) => response.ok && hasReliableNativeHttpCache(response.headers));
        } catch {
            return false;
        }
    }

    workerFor(registration) {
        return registration?.active || registration?.waiting || registration?.installing || navigator.serviceWorker.controller;
    }

    async message(type, payload = {}, timeout = 20000) {
        const generation = this.#generation;
        const registration = await this.findRegistration();
        if (generation !== this.#generation) throw new DOMException('页面缓存操作已取消', 'AbortError');
        if (!registration || !this.isOurs(registration)) throw new Error('页面缓存尚未启用');
        const worker = this.workerFor(registration);
        if (!worker) throw new Error('页面缓存尚未激活');
        return new Promise((resolve, reject) => {
            const channel = new MessageChannel();
            const finish = (error, result) => {
                clearTimeout(timer);
                channel.port1.close();
                this.pendingMessages.delete(cancel);
                if (error) reject(error);
                else resolve(result);
            };
            const cancel = () => finish(new DOMException('页面缓存操作已取消', 'AbortError'));
            const timer = setTimeout(() => finish(new Error('页面缓存响应超时')), timeout);
            this.pendingMessages.add(cancel);
            channel.port1.onmessage = event => {
                if (event.data?.ok) finish(null, event.data);
                else finish(new Error(event.data?.error || '页面缓存操作失败'));
            };
            try {
                worker.postMessage({ type, ...payload }, [channel.port2]);
            } catch (error) {
                channel.port2.close();
                finish(error);
            }
        });
    }

    collectWarmUrls() {
        const welcome = '/scripts/templates/welcomePanel.html';
        const groups = [new Set(), new Set(), new Set(), new Set()];
        const origin = new URL(location.href).origin;
        const include = url => {
            if (url.origin !== origin || !isSafeStaticPath(url.pathname)) return;
            const critical = url.pathname === welcome
                || url.pathname.startsWith('/scripts/extensions/') && /\.(?:m?js|css)$/i.test(url.pathname);
            const priority = STATIC_EXACT_PATHS.includes(url.pathname) ? 0 : critical ? 1
                : /\.(?:js|mjs|css|woff2?)$/i.test(url.pathname) ? 2 : 3;
            const group = groups[priority];
            if (group.size < MAX_STATIC_CACHE_ENTRIES) group.add(url.href);
        };
        for (const entry of performance.getEntriesByType?.('resource') || []) {
            try { include(new URL(entry.name, location.href)); }
            catch { /* Ignore malformed performance entries. */ }
        }
        // On long startups the shared Resource Timing buffer fills before the
        // built-in extensions. Only recover exact, query-free script/style paths.
        for (const [path, asset] of this.startup?.assets || []) {
            if (!asset.query && ['script', 'link'].includes(asset.type)) include(new URL(path, origin));
        }
        if (this.startup?.report?.transfers?.[welcome]) include(new URL(welcome, origin));
        return groups.flatMap(group => [...group]).slice(0, MAX_STATIC_CACHE_ENTRIES);
    }

    readVersionSignature() {
        return typeof this.health?.appSignature === 'string' && this.health.appSignature
            ? this.health.appSignature
            : CLIENT_VERSION;
    }

    // Browser worker mutations are not abortable. Serialize only registration
    // and retirement so a stale cleanup cannot unregister a newer worker.
    changeWorker(operation) {
        const pending = this.#workerChange
            ? this.#workerChange.then(operation, operation)
            : Promise.resolve().then(operation);
        this.#workerChange = pending;
        return pending.finally(() => {
            if (this.#workerChange === pending) this.#workerChange = null;
        });
    }

    async startAfterLogin({ force = false, warmup = true } = {}) {
        const generation = ++this.#generation;
        this.cancelWarmup();
        this.#canWarm = false;
        if (this.#workerChange) await this.#workerChange;
        if (generation !== this.#generation) return null;
        const health = await this.probe({ force });
        if (generation !== this.#generation) return null;
        if (!health) {
            this.onStatus?.('cache', this.state === 'unsupported' ? '需要 HTTPS' : '仅 UI 模式');
            return null;
        }
        if (this.state === 'version-mismatch') {
            await this.changeWorker(() => generation === this.#generation && this.retireIncompatibleWorker());
            if (generation !== this.#generation) return null;
            this.onStatus?.('cache', '已停用（服务端需更新）');
            return null;
        }
        if (this.detectIOSStandalone() && health.basicAuthMode === true) {
            await this.changeWorker(() => generation === this.#generation && this.retireIncompatibleWorker());
            if (generation !== this.#generation) return null;
            this.state = 'ios-basic-auth';
            this.onStatus?.('cache', '已停用（iOS 主屏幕 + Basic Auth）');
            return null;
        }
        const nativeCache = await this.probeNativeHttpCache();
        if (generation !== this.#generation) return null;
        if (nativeCache) {
            await this.changeWorker(() => generation === this.#generation && this.retireIncompatibleWorker());
            if (generation !== this.#generation) return null;
            this.state = 'native-http-cache';
            this.onStatus?.('cache', '原生缓存');
            return null;
        }
        await this.changeWorker(() => generation === this.#generation ? this.register() : null);
        if (generation !== this.#generation) return null;
        const signature = this.readVersionSignature();
        try {
            // register() can still return an older active worker during upgrade.
            const reply = await this.message('VERSION_SIGNATURE', { signature });
            if (generation === this.#generation) this.#canWarm = nativeCache !== null && reply?.version === CLIENT_VERSION;
        } catch (error) {
            if (generation === this.#generation) throw error;
        }
        if (generation !== this.#generation) return null;
        if (this.#canWarm && !health.basicAuthMode && (typeof warmup === 'function' ? warmup() : warmup)) this.scheduleWarmup(signature);
        this.onStatus?.('cache', '正常');
        return this.registration;
    }

    scheduleWarmup(signature) {
        this.cancelWarmup();
        // Safari may not expose navigator.connection. On a slow page avoid
        // competing with the first chat for bandwidth. Explicit repair still works.
        const download = this.startup?.report?.transfers?.['/api/settings/get']?.slowest?.downloadMs;
        if (download >= 10000 || localStorage.getItem(WARM_KEY) === signature) return;
        if (document.hidden || !connectionAllowsWarmup(navigator.connection)) return;
        const generation = this.#generation;
        this.idleHandle = requestIdle(async () => {
            this.idleHandle = null;
            // The page or connection can change while the idle job waits.
            if (generation !== this.#generation || document.hidden || !connectionAllowsWarmup(navigator.connection)) return;
            try {
                await this.warm();
            } catch (error) {
                if (generation === this.#generation) console.debug('[CloudMoon · 云月 · 加速] 自动预热未完成', error);
            }
        }, 2500);
    }

    async warm() {
        const generation = this.#generation;
        const result = await this.message('WARM', { urls: this.collectWarmUrls() }, 30000);
        if (!result.skipped && generation === this.#generation) localStorage.setItem(WARM_KEY, this.readVersionSignature());
        return result;
    }

    cancelWarmup() {
        if (this.idleHandle !== null) cancelIdle(this.idleHandle);
        this.idleHandle = null;
    }

    async refreshStats() {
        try {
            this.stats = await this.message('STATS');
        } catch {
            this.stats = null;
        }
        return this.stats;
    }

    async clearOwnCaches(keepMetadata = false) {
        if (!('caches' in window)) return 0;
        const names = await caches.keys();
        const ownNames = names.filter(name => name.startsWith(CACHE_PREFIX)
            && !(keepMetadata && name === CACHE_PREFIX + 'v2-metadata'));
        const results = await Promise.all(ownNames.map(name => caches.delete(name)));
        return results.filter(Boolean).length;
    }

    async retireIncompatibleWorker() {
        this.cancelWarmup();
        const registration = await this.findRegistration({ refresh: true });
        if (registration && this.isOurs(registration)) await registration.unregister();
        this.registration = undefined;
        localStorage.removeItem(WARM_KEY);
        return this.clearOwnCaches();
    }

    async stop({ clear = true, keepMetadata = false } = {}) {
        this.#generation += 1;
        this.#readController?.abort();
        this.#readController = typeof AbortController === 'function' ? new AbortController() : null;
        this.#pendingHealth = this.health = this.stats = null;
        this.cancelWarmup();
        for (const cancel of this.pendingMessages) cancel();
        return this.changeWorker(async () => {
            const registration = await this.findRegistration({ refresh: true });
            if (registration && this.isOurs(registration)) await registration.unregister();
            this.registration = undefined;
            if (clear) await this.clearOwnCaches(keepMetadata);
        });
    }

    async repair() {
        this.cancelWarmup();
        // An explicit repair must not reset a server's Retry-After deadline.
        const stopping = this.stop({ keepMetadata: true });
        const ticket = this.#generation;
        await stopping;
        if (ticket !== this.#generation) throw new DOMException('修复已取消', 'AbortError');
        localStorage.removeItem(WARM_KEY);
        const registration = await this.startAfterLogin({ force: true, warmup: false });
        if (!registration || !this.#canWarm) return { warmed: 0, skipped: true, state: this.state };
        const generation = this.#generation;
        const result = await this.warm();
        if (generation === this.#generation) await this.refreshStats();
        return result;
    }

    getStatus() {
        if (this.state === 'native-http-cache') {
            return {
                state: this.state,
                cache: '原生缓存',
                server: '正常',
                entries: null,
                warning: false,
                overall: '浏览器原生缓存',
            };
        }
        if (this.state === 'ios-basic-auth') {
            return {
                state: this.state,
                cache: '已停用',
                server: '正常',
                entries: null,
                compatibility: 'iOS 主屏幕 + Basic Auth',
                warning: false,
                overall: 'iOS 兼容模式',
            };
        }
        if (this.state === 'version-mismatch') {
            return {
                state: this.state,
                cache: '已停用（服务端需更新）',
                server: `需更新（${this.health?.version || '未知版本'}）`,
                entries: null,
                warning: true,
                overall: '服务端插件需更新',
            };
        }
        return {
            state: this.state,
            cache: this.state === 'available' ? '正常' : (this.state === 'unsupported' ? '需要 HTTPS' : '仅 UI 模式'),
            server: this.state === 'available' ? '正常' : '未连接',
            entries: this.stats?.entries ?? null,
        };
    }
}
