import { classifyStartupRequest } from '../client-core.js';
import { StartupDiagnostics } from './startup-diagnostics.js';

const FETCH_TTL_MS = 20000;

function cloneResponse(response) {
    try {
        return response.clone();
    } catch {
        return response;
    }
}

async function snapshotRecent(response, signal) {
    if (!response.body || signal.aborted) return null;
    let reader;
    try { reader = response.clone().body.getReader(); } catch { return null; }
    const bytes = new Uint8Array(512 * 1024);
    const cancel = () => { void reader.cancel().catch(() => {}); };
    let expired = false;
    const timer = setTimeout(() => { expired = true; cancel(); }, 1500);
    signal.addEventListener('abort', cancel, { once: true });
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return signal.aborted || expired ? null : {
                bytes: bytes.slice(0, length), status: response.status, statusText: response.statusText, headers: response.headers,
            };
            if (length + value.length > bytes.length) return null;
            bytes.set(value, length);
            length += value.length;
        }
    } catch { return null; }
    finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        cancel();
        reader.releaseLock();
    }
}

function serializeHeaders(headers) {
    try {
        return [...new Headers(headers || {}).entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([name, value]) => `${name}:${value}`)
            .join('|');
    } catch {
        return '';
    }
}

function captureSensitiveInitiator(pathname) {
    if (pathname !== '/api/settings/get' && pathname !== '/api/quick-replies/save') return '';
    try {
        return String(new Error().stack || '')
            .split('\n')
            .slice(2, 6)
            .map(line => line
                .replace(/https?:\/\/[^/]+/g, '')
                .replace(/[?#][^\s)]*/g, '')
                .replace(/\s+/g, ' ')
                .trim())
            .filter(Boolean)
            .join(' <- ')
            .slice(0, 240);
    } catch {
        return '';
    }
}

function describeRequest(input, init) {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = new URL(isRequest ? input.url : String(input), location.href);
    const method = String(init?.method || (isRequest ? input.method : 'GET')).toUpperCase();
    return { url, method, isRequest };
}

function describeReusableRequest(descriptor, init) {
    if (descriptor.isRequest || init?.signal) return null;
    const body = init?.body;
    if (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams)) return null;
    return {
        ...descriptor,
        body: body == null ? '' : String(body),
        headers: init?.headers,
        credentials: init?.credentials || '',
        cache: init?.cache || '',
        mode: init?.mode || '',
    };
}

function fingerprint(descriptor) {
    return [
        descriptor.method,
        descriptor.url.href,
        descriptor.body,
        serializeHeaders(descriptor.headers),
        descriptor.credentials,
        descriptor.cache,
        descriptor.mode,
    ].join('\n');
}

export class StartupOptimizer {
    constructor({
        eventSource,
        eventTypes,
        onStatus = null,
        diagnostics = null,
    }) {
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.onStatus = onStatus;
        this.diagnostics = diagnostics || new StartupDiagnostics({
            eventSource, eventTypes,
            onComplete: () => { if (!this.startupFeatures) this.restoreFetchCoordinator(); },
        });
        this.nativeFetch = null;
        this.fetchWrapper = null;
        this.entries = new Map();
        this.recentSnapshots = new Map();
        this.recentPending = new Map();
        this.recentGeneration = 0;
        this.timers = new Set();
        this.handlers = [];
        this.started = false;
        this.startupFeatures = true;
    }

    start({ startupFeatures = true, observeStartup = true } = {}) {
        const wasEnabled = this.started && this.startupFeatures;
        this.startupFeatures = Boolean(startupFeatures);
        if (!this.started && observeStartup && !this.diagnostics.completed) {
            this.diagnostics.start();
            this.bind(this.eventTypes?.APP_READY, () => {
                this.clearReusableRequests();
                this.clearHandlers();
            });
        }
        this.started = true;
        if (wasEnabled && !this.startupFeatures) this.clearRequests();
        if (this.startupFeatures || (this.diagnostics.started && !this.diagnostics.completed)) {
            this.installFetchCoordinator();
        } else {
            this.restoreFetchCoordinator();
        }
        if (!wasEnabled && this.startupFeatures) this.onStatus?.('页面启动优化已启用');
    }

    bind(name, handler) {
        if (!name) return;
        this.eventSource.on(name, handler);
        this.handlers.push([name, handler]);
    }

    installFetchCoordinator() {
        if (this.fetchWrapper) return;
        const previousFetch = window.fetch;
        const originalFetch = previousFetch.bind(window);
        const diagnosticsActive = () => this.diagnostics.started && !this.diagnostics.completed;
        const nativeFetch = (input, init, initiator = '') =>
            diagnosticsActive() ? measureFetch(input, init, initiator) : originalFetch(input, init);
        const measureFetch = async (input, init, initiator) => {
            const startedAt = performance.now();
            const method = init?.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
            try {
                const response = await originalFetch(input, init);
                const durationMs = performance.now() - startedAt;
                this.diagnostics.noteRequest({
                    input,
                    method,
                    durationMs,
                    status: response.status,
                    responseBytes: Number(response.headers?.get?.('content-length') || 0),
                    contentEncoding: response.headers?.get?.('content-encoding') || '',
                    initiator,
                });
                return response;
            } catch (error) {
                this.diagnostics.noteRequest({
                    input,
                    method,
                    durationMs: performance.now() - startedAt,
                    failed: true,
                    initiator,
                });
                throw error;
            }
        };
        this.nativeFetch = previousFetch;
        const fetchWrapper = (input, init) => {
            if (this.fetchWrapper !== fetchWrapper || (!this.startupFeatures && !diagnosticsActive())) {
                return originalFetch(input, init);
            }
            let descriptor;
            try {
                descriptor = describeRequest(input, init);
            } catch {
                return nativeFetch(input, init);
            }
            const initiator = diagnosticsActive() ? captureSensitiveInitiator(descriptor.url.pathname) : '';
            if (!this.startupFeatures) return nativeFetch(input, init, initiator);
            const policy = classifyStartupRequest({ pathname: descriptor.url.pathname, method: descriptor.method });
            if (policy === 'invalidate') {
                return nativeFetch(input, init, initiator).then(response => {
                    if (response.ok && this.fetchWrapper === fetchWrapper && this.startupFeatures) {
                        this.clearReusableRequests();
                        this.recentGeneration += 1;
                        this.recentSnapshots.clear();
                        this.recentRefreshController?.abort();
                        this.recentRefreshController = null;
                        this.recentPending.clear();
                    }
                    return response;
                });
            }
            if (policy !== 'reuse' && policy !== 'stale-recent') return nativeFetch(input, init, initiator);
            const reusable = describeReusableRequest(descriptor, init);
            if (!reusable) return nativeFetch(input, init, initiator);
            if (policy === 'stale-recent') return this.fetchRecentChats(nativeFetch, input, init, reusable);
            return this.fetchReusable(nativeFetch, input, init, initiator, reusable);
        };
        this.fetchWrapper = fetchWrapper;
        window.fetch = fetchWrapper;
    }

    async fetchReusable(nativeFetch, input, init, initiator, descriptor) {
        const key = fingerprint(descriptor);
        const now = performance.now();
        const existing = this.entries.get(key);
        if (existing?.expiresAt > now) return cloneResponse(await existing.promise);
        if (this.entries.size >= 8) return nativeFetch(input, init, initiator);
        const promise = nativeFetch(input, init, initiator);
        this.entries.set(key, { promise, expiresAt: now + FETCH_TTL_MS });
        const forget = () => {
            if (this.entries.get(key)?.promise === promise) this.entries.delete(key);
            clearTimeout(timer);
            this.timers.delete(timer);
        };
        const timer = setTimeout(forget, FETCH_TTL_MS + 100);
        this.timers.add(timer);
        try {
            const response = await promise;
            if (!response.ok) forget();
            return cloneResponse(response);
        } catch (error) {
            forget();
            throw error;
        }
    }

    async fetchRecentChats(nativeFetch, input, init, descriptor) {
        const key = fingerprint(descriptor);
        const cached = this.recentSnapshots.get(key);
        let pending = this.recentPending.get(key);
        const first = !pending;
        if (first && this.recentPending.size < 3) {
            const generation = this.recentGeneration;
            this.recentRefreshController ??= new AbortController();
            const signal = this.recentRefreshController.signal;
            pending = nativeFetch(input, { ...init, signal }).then(async response => {
                const snapshot = generation === this.recentGeneration && response.ok ? await snapshotRecent(response, signal) : null;
                if (snapshot && this.started && generation === this.recentGeneration) {
                    this.recentSnapshots.delete(key);
                    this.recentSnapshots.set(key, snapshot);
                    if (this.recentSnapshots.size > 4) this.recentSnapshots.delete(this.recentSnapshots.keys().next().value);
                }
                if (cached || snapshot) void response.body?.cancel().catch(() => {});
                return { response, snapshot };
            }).catch(error => {
                if (!cached) throw error;
            }).finally(() => {
                if (this.recentPending.get(key) === pending) this.recentPending.delete(key);
            });
            this.recentPending.set(key, pending);
        }
        if (cached) return new Response(cached.bytes, cached);
        if (!pending) return nativeFetch(input, init);
        const { response, snapshot } = await pending;
        return snapshot ? new Response(snapshot.bytes, snapshot) : first ? response : nativeFetch(input, init);
    }

    clearHandlers() {
        for (const [name, handler] of this.handlers) this.eventSource.removeListener(name, handler);
        this.handlers = [];
    }

    clearReusableRequests() {
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        this.entries.clear();
    }

    clearRequests() {
        this.recentRefreshController?.abort();
        this.recentRefreshController = null;
        this.clearReusableRequests();
        this.recentGeneration += 1;
        this.recentSnapshots.clear();
        this.recentPending.clear();
    }

    restoreFetchCoordinator() {
        if (this.fetchWrapper && window.fetch === this.fetchWrapper) window.fetch = this.nativeFetch;
        this.fetchWrapper = null;
        this.nativeFetch = null;
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.diagnostics.stop();
        this.restoreFetchCoordinator();
        this.clearHandlers();
        this.clearRequests();
        this.startupFeatures = true;
    }

    getLifecycleDiagnostics() {
        return { reusable: this.entries.size, recent: this.recentSnapshots.size, pending: this.recentPending.size };
    }

    getDiagnosticSummary() {
        return this.diagnostics.getSummary();
    }

    getDiagnosticReport() {
        return this.diagnostics.getReport();
    }
}
