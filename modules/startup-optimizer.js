import { avatarHints, classifyStartupRequest } from '../client-core.js';
import { StartupDiagnostics } from './startup-diagnostics.js';

function sourceGroup(path, diagnostics) {
    if (!path.endsWith('/save') && path !== '/api/chats/recent' && path !== '/api/characters/get' && path !== '/api/settings/get') return '';
    try {
        const stack = String(new Error().stack || '');
        const caller = stack.split('\n').find(line => line.includes('/extensions/third-party/') && !line.includes(import.meta.url));
        const calls = path === '/api/settings/save' ? diagnostics.saveCallers : path === '/api/settings/get' && diagnostics.readCallers;
        if (calls?.length < 12) calls.push([diagnostics.elapsed(), caller?.match(/third-party\/([^/?#]+)/)?.[1], stack.includes('/script.js:')]);
        if (stack.includes('unshallowPermanentAssistant')) return 'assistant';
        if (stack.includes('getRecentChats')) return 'welcome';
        if (stack.includes('RA_autoloadchat')) return 'restore';
        if (caller) return 'third-party';
        if (stack.includes('/extensions/quick-reply/')) return 'quick-reply';
        if (stack.includes('/script.js:')) return 'native-script';
    } catch { /* Optional stack information. */ }
    return 'unknown';
}

function describeRequest(input, init) {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = new URL(isRequest ? input.url : String(input), location.href);
    const method = String(init?.method || (isRequest ? input.method : 'GET')).toUpperCase();
    return { url, method, isRequest };
}

function describeReusableRequest(descriptor, init) {
    if (descriptor.isRequest || init?.signal || init?.cache === 'no-store' || init?.cache === 'reload'
        || descriptor.url.origin !== new URL(location.href).origin || descriptor.url.username || descriptor.url.password
        || init?.integrity || init?.redirect || init?.referrer || init?.referrerPolicy || init?.keepalive) return null;
    const body = init?.body;
    if (body != null && (typeof body !== 'string' || body.length > 8192)) return null;
    try {
        const headers = [...new Headers(init?.headers)];
        if (headers.some(([key]) => key === 'authorization' || key === 'range')) return null;
        return JSON.stringify([descriptor.method, descriptor.url.href, body, headers, init?.credentials, init?.cache, init?.mode]);
    } catch { return null; }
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
            onComplete: () => this.restoreFetchCoordinator(),
        });
        this.nativeFetch = null;
        this.fetchWrapper = null;
        this.entries = new Map();
        this.handlers = [];
        this.started = false;
        this.startupFeatures = true;
    }

    start({ startupFeatures = true, observeStartup = true } = {}) {
        const wasEnabled = this.started && this.startupFeatures;
        this.startupFeatures = Boolean(startupFeatures);
        if (!this.started && observeStartup && !this.diagnostics.completed) {
            this.diagnostics.start();
            // The host clones these templates before APP_READY. Set hints before it assigns src.
            if (this.startupFeatures) this.templates = avatarHints.hintTemplates(globalThis.document);
            this.bind(this.eventTypes?.APP_READY, () => {
                this.clearReusableRequests();
                this.clearHandlers();
            });
        }
        this.started = true;
        if (wasEnabled && !this.startupFeatures) this.clearReusableRequests();
        if (this.diagnostics.started && !this.diagnostics.completed) {
            this.installFetchCoordinator();
        } else {
            this.restoreFetchCoordinator();
        }
        if (!wasEnabled && this.startupFeatures) this.onStatus?.('页面启动优化已启用');
    }

    bind(name, handler) {
        if (!name || !this.eventSource?.on) return;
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
        const measureFetch = (input, init, initiator) => {
            const startedAt = performance.now();
            const promise = originalFetch(input, init);
            const record = response => {
                try {
                    this.diagnostics.noteRequest({
                        input, initiator, method: init?.method || input?.method,
                        durationMs: performance.now() - startedAt,
                        status: response?.status, failed: !response,
                        responseBytes: response?.headers?.get?.('content-length'),
                        contentEncoding: response?.headers?.get?.('content-encoding'),
                    });
                } catch { /* Diagnostics never replace a native result. */ }
            };
            promise.then(record, () => record());
            return promise;
        };
        this.nativeFetch = previousFetch;
        const fetchWrapper = (input, init) => {
            if (this.fetchWrapper !== fetchWrapper || !diagnosticsActive()) {
                return originalFetch(input, init);
            }
            let descriptor;
            try {
                descriptor = describeRequest(input, init);
            } catch {
                return nativeFetch(input, init);
            }
            const { pathname } = descriptor.url;
            // Preserve the exact host promise, including cancellation and errors.
            if (pathname === '/login' || pathname === '/csrf-token' || pathname.endsWith('/generate')
                || /^\/api\/(?:users|backends)\//.test(pathname)
                || (descriptor.method === 'POST' && (pathname.startsWith('/api/extensions/')
                    || pathname === '/api/chats/save' || pathname === '/api/chats/group/save'))) {
                return originalFetch(input, init);
            }
            const initiator = diagnosticsActive() && descriptor.url.origin === location.origin ? sourceGroup(pathname, this.diagnostics) : '';
            if (!this.startupFeatures) return nativeFetch(input, init, initiator);
            const policy = classifyStartupRequest({ pathname, method: descriptor.method });
            if (policy !== 'reuse') return nativeFetch(input, init, initiator);
            const key = describeReusableRequest(descriptor, init);
            if (!key) return nativeFetch(input, init, initiator);
            return this.fetchReusable(nativeFetch, input, init, initiator, key);
        };
        this.fetchWrapper = fetchWrapper;
        window.fetch = fetchWrapper;
    }

    // Join only until headers arrive. Do not retain a body, or use a previous
    // response when a later read fails. Only a concurrent consumer needs a tee.
    async fetchReusable(nativeFetch, input, init, initiator, key) {
        const pending = this.entries.get(key);
        if (pending) {
            const response = await pending;
            try { return response.clone(); }
            catch { return nativeFetch(input, init, initiator); }
        }
        if (this.entries.size >= 8) return nativeFetch(input, init, initiator);
        const promise = nativeFetch(input, init, initiator);
        this.entries.set(key, promise);
        try { return await promise; }
        finally { if (this.entries.get(key) === promise) this.entries.delete(key); }
    }

    clearHandlers() {
        for (const image of this.templates || []) avatarHints.restore(image);
        this.templates = null;
        for (const [name, handler] of this.handlers) this.eventSource.removeListener?.(name, handler);
        this.handlers = [];
    }

    clearReusableRequests() {
        this.entries.clear();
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
        this.clearReusableRequests();
        this.startupFeatures = true;
    }

    getLifecycleDiagnostics() {
        return { reusable: this.entries.size, recent: 0, pending: this.entries.size };
    }

    getDiagnosticReport() {
        return this.diagnostics.getReport();
    }
}
