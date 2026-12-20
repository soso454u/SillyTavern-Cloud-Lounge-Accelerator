import { readStatus } from './status-read.js';
import { isCloudMoonWorker } from './worker-ownership.js';
import { CLIENT_VERSION } from '../client-core.js';
import { isIosFamily } from '../utils/device-profile.js';

const PLUGIN_ID = 'cloud-lounge-accelerator';
const API_BASE = `/api/plugins/${PLUGIN_ID}`;
const CACHE_PREFIX = 'cloud-lounge-static-';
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
    #workerChange;
    #pendingHealth;
    #readController;

    constructor({
        onStatus = null,
        detectIOSStandalone = isIOSStandalone,
        fetchImpl = (...args) => fetch(...args),
    } = {}) {
        this.onStatus = onStatus;
        this.detectIOSStandalone = detectIOSStandalone;
        this.fetchImpl = fetchImpl;
        this.registration = undefined;
        this.health = null;
        this.backendMissing = false;
        this.state = 'unknown';
        this.stats = null;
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

    async register({ nativeCache = false } = {}) {
        const generation = this.#generation;
        if (!await this.probe()) return null;
        const existing = await this.findRegistration({ refresh: true });
        if (generation !== this.#generation) return null;
        if (existing && !this.isOurs(existing)) {
            this.state = 'occupied';
            throw new Error('站点根路径已有其他 Service Worker，未覆盖');
        }
        const settings = this.health?.settingsCompression === true && serverVersionMatchesClient(this.health.version);
        const mode = settings ? '&settings=1' + (nativeCache ? '&static=0' : '') : '';
        const url = `${API_BASE}/service-worker.js?v=${CLIENT_VERSION}${mode}`;
        this.registration = await navigator.serviceWorker.register(url, {
            scope: '/',
            updateViaCache: 'none',
        });
        if (generation !== this.#generation) return null;
        // During an upgrade active can still point at the previous script.
        const { installing, waiting, active } = this.registration;
        const worker = installing || waiting || active;
        if (worker?.state && worker.state !== 'activated') await new Promise((resolve, reject) => {
            const finish = error => {
                clearTimeout(timer);
                this.pendingMessages.delete(cancel);
                worker.removeEventListener('statechange', changed);
                if (error) reject(error);
                else resolve();
            };
            const cancel = () => finish(new DOMException('页面缓存操作已取消', 'AbortError'));
            const changed = () => {
                if (worker.state === 'activated') finish();
                else if (worker.state === 'redundant') finish(new Error('缓存注册失败'));
            };
            const timer = setTimeout(() => finish(new Error('缓存激活超时')), 10000);
            this.pendingMessages.add(cancel);
            worker.addEventListener('statechange', changed);
            changed();
        });
        if (worker?.state && this.registration.active?.scriptURL !== new URL(url, location.href).href) {
            throw new Error('缓存版本尚未切换');
        }
        return this.registration;
    }

    async probeNativeHttpCache() {
        const results = await Promise.all(HTTP_CACHE_PROBE_URLS.map(url =>
            readStatus(this.fetchImpl, url, { head: true, signal: this.#readController?.signal }).catch(() => null)));
        const responses = results.filter(Boolean).map(item => item.response);
        // Always honor an explicit refusal, even if the other probe failed.
        if (responses.some(r => [401, 403, 407, 429].includes(r.status)
            || (!r.ok && r.headers?.has?.('Retry-After')))) return null;
        if (responses.some(r => r.ok && !hasReliableNativeHttpCache(r.headers))) return false;
        return responses.length === results.length ? responses.every(r => r.ok) : null;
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

    async startAfterLogin({ force = false } = {}) {
        const generation = ++this.#generation;
        if (this.#workerChange) await this.#workerChange;
        if (generation !== this.#generation) return null;
        const health = await this.probe({ force });
        if (generation !== this.#generation) return null;
        if (!health) {
            if (this.backendMissing && this.state === 'missing') {
                await this.changeWorker(() => generation === this.#generation && this.retireIncompatibleWorker());
                if (generation !== this.#generation) return null;
            }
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
        this.stats = null;
        this.state = 'starting';
        const nativeCache = await this.probeNativeHttpCache();
        if (generation !== this.#generation) return null;
        if (nativeCache === null) {
            this.state = 'skipped';
            this.onStatus?.('cache', '本次跳过缓存更新');
            return null;
        }
        try {
            const needsWorker = !nativeCache || health.settingsCompression === true;
            await this.changeWorker(() => generation === this.#generation && (needsWorker
                ? this.register({ nativeCache }) : this.retireIncompatibleWorker()));
            if (generation !== this.#generation) return null;
            if (needsWorker) await this.message('VERSION_SIGNATURE', { signature: this.readVersionSignature() });
        } catch (error) {
            if (generation !== this.#generation) return null;
            if (this.state !== 'occupied') this.state = 'failed';
            this.onStatus?.('cache', this.getStatus().cache);
            throw error;
        }
        if (generation !== this.#generation) return null;
        this.state = nativeCache ? 'native-http-cache' : 'available';
        this.onStatus?.('cache', nativeCache ? '原生缓存' : '正常');
        return nativeCache ? null : this.registration;
    }

    async refreshStats() {
        if (!this.registration || !['available', 'native-http-cache'].includes(this.state)) return null;
        const generation = this.#generation;
        try {
            const stats = await this.message('STATS', {}, 1500);
            if (generation === this.#generation) this.stats = stats;
        } catch {
            if (generation === this.#generation) this.stats = null;
        }
        return this.stats;
    }

    async clearOwnCaches() {
        if (!('caches' in window)) return 0;
        const names = await caches.keys();
        const ownNames = names.filter(name => name.startsWith(CACHE_PREFIX));
        const results = await Promise.all(ownNames.map(name => caches.delete(name)));
        return results.filter(Boolean).length;
    }

    async retireIncompatibleWorker() {
        const registration = await this.findRegistration({ refresh: true });
        if (registration && this.isOurs(registration)) await registration.unregister();
        this.registration = undefined;
        return this.clearOwnCaches();
    }

    async stop({ clear = true } = {}) {
        this.#generation += 1;
        this.#readController?.abort();
        this.#readController = typeof AbortController === 'function' ? new AbortController() : null;
        this.#pendingHealth = this.health = this.stats = null;
        this.state = 'unknown';
        for (const cancel of this.pendingMessages) cancel();
        return this.changeWorker(async () => {
            const registration = await this.findRegistration({ refresh: true });
            if (registration && this.isOurs(registration)) await registration.unregister();
            this.registration = undefined;
            if (clear) await this.clearOwnCaches();
        });
    }

    async repair() {
        const stopping = this.stop();
        const ticket = this.#generation;
        await stopping;
        if (ticket !== this.#generation) throw new DOMException('修复已取消', 'AbortError');
        await this.startAfterLogin({ force: true });
        return { state: this.state };
    }

    getStatus() {
        const cache = { starting: '正在启用', skipped: '探测失败，本次跳过更新', occupied: '根路径已占用', failed: '启用失败' }[this.state];
        if (cache) return { state: this.state, cache, server: '正常', entries: null, warning: this.state !== 'starting' };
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
