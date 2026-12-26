const STORAGE_KEY = 'cla-startup-diagnostic-v1';
const SLOW_REQUEST_MS = 1500;
const SLOW_STARTUP_MS = 30000;
const REQUEST_LIMIT = 12;
const LONG_TASK_LIMIT = 12;
const SETTINGS_GET = '/api/settings/get';
const KNOWN_ENDPOINTS = new Set([
    '/csrf-token',
    '/version',
    SETTINGS_GET,
    '/api/settings/save',
    '/api/characters/get',
    '/api/groups/all',
    '/api/worldinfo/list',
    '/api/sprites/get',
    '/api/stats/get',
    '/api/quick-replies/list',
    '/api/tokenizers/best-match',
    '/api/extensions/discover',
    '/api/avatars/get',
    '/api/characters/all',
    '/api/backgrounds/all',
    '/api/chats/recent',
    '/scripts/templates/welcomePanel.html',
    '/api/chats/get',
    '/api/chats/group/get',
    '/api/chats/save',
    '/api/chats/group/save',
    '/api/quick-replies/save',
]);

function rounded(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function timingNumber(value) {
    if (value == null) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
}

const SIZE_FIELDS = ['transferSize', 'encodedBodySize', 'decodedBodySize'];
const encodingName = value => /^(gzip|br|zstd|deflate|identity)$/i.test(value) ? value.toLowerCase() : 'other';
function transferFields(entry) {
    const fields = {};
    for (const key of ['startTime', 'fetchStart', 'requestStart', 'responseStart', 'responseEnd', ...SIZE_FIELDS]) {
        fields[key] = timingNumber(entry[key]);
    }
    return fields;
}

function readNavigationTiming(performanceRef) {
    try {
        const entry = performanceRef?.getEntriesByType?.('navigation')?.[0];
        if (!entry) return null;
        return {
            type: String(entry.type || '').slice(0, 24) || undefined,
            ...transferFields(entry),
            domContentLoadedEventEnd: timingNumber(entry.domContentLoadedEventEnd),
            loadEventEnd: timingNumber(entry.loadEventEnd),
        };
    } catch {
        return null;
    }
}

function readResourceTimings(performanceRef, input, locationRef) {
    try {
        const rawUrl = typeof input === 'string' ? input : input?.url;
        const url = new URL(rawUrl, locationRef?.origin || 'https://localhost');
        const entries = performanceRef?.getEntriesByName?.(url.href) || [];
        return [...entries].filter(entry => entry.entryType !== 'navigation' && entry.responseEnd > 0).map(transferFields);
    } catch {
        return [];
    }
}

function timingDelta(timing, from, to) {
    const start = timing?.[from], end = timing?.[to];
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? rounded(end - start) : null;
}


function settingsRequestLowerBound(report) {
    // Early completed resources and requests seen by our fetch wrapper belong
    // to disjoint periods. Later resources may overlap wrapper observations.
    const early = rounded(report?.coverage?.settingsResourcesBeforePlugin);
    const observed = rounded(report?.requestStats?.[SETTINGS_GET]?.count);
    return Math.max(early + observed, rounded(report?.coverage?.settingsResourceCount));
}

export function safeStartupEndpoint(input, locationRef = globalThis.location) {
    try {
        const pathname = new URL(
            typeof input === 'string' ? input : input?.url,
            locationRef?.origin || 'https://localhost',
        ).pathname;
        if (KNOWN_ENDPOINTS.has(pathname)) return pathname;
        const root = pathname.split('/').filter(Boolean)[0];
        return !root ? '/' : ['api','scripts','characters','thumbnail','user','backgrounds'].includes(root) ? `/${root}/…` : 'other';
    } catch {
        return 'unknown';
    }
}

function readStored(storage) {
    try {
        const value = JSON.parse(storage?.getItem?.(STORAGE_KEY) || 'null');
        return value && typeof value === 'object' ? value : null;
    } catch {
        return null;
    }
}

export class StartupDiagnostics {
    #overlayObserver;
    #longTaskObserver;
    #resourceObserver;
    #persistTimer;
    #originalEmit;
    #emitWrapper;
    #PerformanceObserver;

    constructor({
        eventSource,
        eventTypes,
        onComplete,
        documentRef = globalThis.document,
        locationRef = globalThis.location,
        storage,
        performanceRef = globalThis.performance,
        PerformanceObserverRef = globalThis.PerformanceObserver,
        MutationObserverRef = globalThis.MutationObserver,
        getComputedStyleRef = element => globalThis.getComputedStyle(element),
        now = () => Date.now(),
        setTimer = (...args) => globalThis.setTimeout(...args),
        clearTimer = (...args) => globalThis.clearTimeout(...args),
    } = {}) {
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.onComplete = onComplete;
        this.document = documentRef;
        this.location = locationRef;
        try { this.storage = storage === undefined ? globalThis.localStorage : storage; }
        catch { this.storage = null; }
        this.performance = performanceRef;
        this.#PerformanceObserver = PerformanceObserverRef;
        this.MutationObserver = MutationObserverRef;
        this.getComputedStyle = getComputedStyleRef;
        this.now = now;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.handlers = [];
        this.#persistTimer = null;
        this.overlay = null;
        this.completed = false;
        this.started = false;
        this.report = null;
    }

    elapsed() {
        return rounded(this.performance?.now?.());
    }

    start() {
        if (this.started || this.completed) return;
        this.started = true;
        this.report = {
            schema: 1,
            recordedAt: new Date(this.now()).toISOString(),
            markers: {},
            markerOrder: [],
            navigationTiming: readNavigationTiming(this.performance),
            coverage: {
                pluginActivatedMs: this.elapsed(),
                earlyUnobservedMs: this.elapsed(),
                resourceTiming: typeof this.performance?.getEntriesByName === 'function' ? 'available' : 'unsupported',
                jsonParse: 'not-observed',
                initializationBeforePlugin: 'not-observed',
                requestDuration: 'response-headers-only',
                longTaskBreakdown: 'not-observed',
                layoutAndPaint: 'not-observed',
            },
            slowRequests: [],
            requestStats: {},
            longTasks: [],
            longTaskCount: 0,
            longestLongTaskMs: 0,
            longTaskSupport: 'unsupported',
            slow: false,
        };
        this.mark('PLUGIN_ACTIVATED');
        this.bind(this.eventTypes?.SETTINGS_LOADED, () => this.mark('SETTINGS_LOADED'));
        this.bind(this.eventTypes?.APP_INITIALIZED, () => this.mark('APP_INITIALIZED'));
        this.watchStartupPhases();
        this.report.coverage.startupEventDispatch = this.#emitWrapper ? 'observed' : 'unsupported';
        this.report.coverage.individualExtensionActivation = 'not-observed';
        this.bind(this.eventTypes?.APP_READY, () => {
            this.mark('APP_READY');
            if (!this.#emitWrapper) this.finish();
        });
        this.watchStartupOverlay();
        this.watchLongTasks();
        this.watchTransfers();
    }

    bind(name, handler) {
        if (!name || !this.eventSource?.on) return;
        this.eventSource.on(name, handler);
        this.handlers.push([name, handler]);
    }

    watchStartupPhases() {
        if (typeof this.eventSource?.emit !== 'function') return;
        const phases = new Map(['EXTENSION_SETTINGS_LOADED', 'SETTINGS_LOADED', 'APP_INITIALIZED', 'APP_READY']
            .filter(name => this.eventTypes?.[name])
            .map(name => [this.eventTypes[name], name]));
        const diagnostics = this;
        const original = this.eventSource.emit;
        // Observe dispatch boundaries, including awaited subscribers. Never read
        // event arguments or replace the original return value / Promise.
        const record = (name, boundary) => {
            if (!diagnostics.started || diagnostics.completed) return;
            try {
                diagnostics.mark(`${name}_DISPATCH_${boundary}`);
                if (name === 'APP_READY' && boundary === 'END') diagnostics.finish();
            } catch {
                // Diagnostics must not interrupt native initialization.
            }
        };
        this.#originalEmit = original;
        this.#emitWrapper = function (event, ...args) {
            const phase = phases.get(event);
            if (!phase || !diagnostics.started || diagnostics.completed) return original.call(this, event, ...args);
            record(phase, 'START');
            let result;
            try {
                result = original.call(this, event, ...args);
            } catch (error) {
                record(phase, 'FAILED');
                throw error;
            }
            if (result && typeof result.then === 'function') {
                result.then(() => record(phase, 'END'), () => record(phase, 'FAILED'));
            } else {
                record(phase, 'END');
            }
            return result;
        };
        this.eventSource.emit = this.#emitWrapper;
    }

    restoreEmit() {
        if (this.#emitWrapper && this.eventSource.emit === this.#emitWrapper) this.eventSource.emit = this.#originalEmit;
        this.#emitWrapper = null;
        this.#originalEmit = null;
    }

    mark(name) {
        if (!this.report || this.report.markers[name] !== undefined) return;
        this.report.markers[name] = this.elapsed();
        this.report.markerOrder.push(name);
        this.schedulePersist();
    }

    watchStartupOverlay() {
        this.overlay = this.document?.querySelector?.('.splash-screen')?.closest?.('dialog')
            || this.document?.querySelector?.('.splash-screen')
            || null;
        if (!this.overlay || !this.document?.body || typeof this.MutationObserver !== 'function') return;
        this.#overlayObserver = new this.MutationObserver(() => this.checkOverlay());
        this.#overlayObserver.observe(this.document.body, { childList: true });
    }

    checkOverlay() {
        if (!this.overlay || this.report?.markers?.STARTUP_OVERLAY_HIDDEN !== undefined) return;
        let hidden = !this.overlay.isConnected;
        if (!hidden) {
            try {
                const style = this.getComputedStyle?.(this.overlay);
                hidden = style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) <= 0.01;
            } catch {
                hidden = false;
            }
        }
        if (!hidden) return;
        this.mark('STARTUP_OVERLAY_HIDDEN');
        this.#overlayObserver?.disconnect?.();
        this.#overlayObserver = null;
        this.overlay = null;
    }

    watchTransfers() {
        // Keep local entry paths outside every persisted/exported report.
        this.saveCallers = [];
        this.readCallers = [];
        this.report.settingsResources = [];
        this.saves = [];
        this.assets = new Map();
        this.loads = new WeakMap();
        this.onAsset = ({ target, type }) => {
            if (/-(js|css)$/.test(target?.id)) this.loads.set(target, [this.elapsed(), type === 'error']);
        };
        for (const event of ['load', 'error']) this.document?.addEventListener?.(event, this.onAsset, true);
        this.report.transfers = {};
        this.report.coverage.completedResources = 'unavailable';
        if (typeof this.performance?.getEntriesByType !== 'function') return;
        try {
            // Do not clear or enlarge the host's shared resource buffer. Observe
            // new completions and snapshot earlier entries in the same task.
            this.#resourceObserver = new this.#PerformanceObserver(list => this.recordTransfers(list.getEntries()));
            this.#resourceObserver.observe({ entryTypes: ['resource'] });
            this.recordTransfers(this.performance.getEntriesByType('resource'));
            this.report.coverage.completedResources = 'buffer-and-observer';
        } catch {
            this.#resourceObserver?.disconnect?.();
            this.#resourceObserver = null;
        }
    }

    recordTransfers(entries) {
        if (!this.started || this.completed) return;
        for (const entry of entries || []) {
            if (!entry.name || !(entry.responseEnd > 0)) continue;
            let url;
            try { url = new URL(entry.name); } catch { continue; }
            if (url.origin !== this.location?.origin) continue;
            const path = url.pathname;
            if (path.startsWith('/scripts/extensions/') && !path.endsWith('/manifest.json')
                && ['script', 'link', 'fetch'].includes(entry.initiatorType)) {
                // Keep the first transfer per path locally. Never retain query strings.
                const prior = this.assets.get(path);
                if (prior) prior.count++;
                // A fetch preload must not be mistaken for a later entry tag.
                if ((!prior && this.assets.size < 1200) || (prior?.type === 'fetch' && entry.initiatorType !== 'fetch')) {
                    this.assets.set(path, {
                        start: rounded(entry.startTime), end: rounded(entry.responseEnd),
                        type: entry.initiatorType, count: prior?.count ?? 1, query: !!url.search,
                    });
                }
            }
            if (path === '/api/settings/save') this.saves.push([rounded(entry.startTime), rounded(entry.responseEnd)]);
            if (path === SETTINGS_GET && this.report.settingsResources.length < REQUEST_LIMIT) {
                const mode = entry.serverTiming?.find?.(m => /^cloudmoon-((br|gzip)(-reuse)?|same|delta)$/.test(m.name))?.name;
                this.report.settingsResources.push({ ...transferFields(entry), mode });
            }
            const key = KNOWN_ENDPOINTS.has(path) ? path :
                path.startsWith('/scripts/extensions/') && path.endsWith('/manifest.json') ? 'extensionManifests' : null;
            if (!key) continue;
            const stats = this.report.transfers[key] ??= { count: 0, startMs: rounded(entry.startTime), endMs: 0 };
            stats.count++;
            stats.startMs = Math.min(stats.startMs, rounded(entry.startTime));
            stats.endMs = Math.max(stats.endMs, rounded(entry.responseEnd));
            for (const name of SIZE_FIELDS) {
                const bytes = timingNumber(entry[name]);
                stats[name] = bytes === null || stats[name] === null ? null : (stats[name] || 0) + bytes;
            }
            const totalMs = timingDelta(entry, 'startTime', 'responseEnd');
            if (!stats.slowest || totalMs > stats.slowest.totalMs) {
                stats.slowest = {
                    totalMs,
                    waitMs: entry.requestStart > 0 ? timingDelta(entry, 'requestStart', 'responseStart') : null,
                    downloadMs: entry.responseStart > 0 ? timingDelta(entry, 'responseStart', 'responseEnd') : null,
                    serverReportedMs: timingNumber(entry.serverTiming?.find?.(m => /^(app|server|total)$/i.test(m.name))?.duration),
                };
                if (key === SETTINGS_GET && entry.contentEncoding) {
                    stats.slowest.contentEncoding = encodingName(entry.contentEncoding);
                }
            }
            if (stats.count > 1 && key !== 'extensionManifests') stats.repeatedEndpoint = true;
        }
    }

    watchLongTasks() {
        if (typeof this.#PerformanceObserver !== 'function') return;
        const supported = this.#PerformanceObserver.supportedEntryTypes;
        if (Array.isArray(supported) && !supported.includes('longtask')) return;
        this.report.longTaskSupport = 'observing';
        try {
            this.#longTaskObserver = new this.#PerformanceObserver(list => {
                for (const entry of list.getEntries?.() || []) {
                    const durationMs = rounded(entry.duration);
                    this.report.longTaskCount += 1;
                    this.report.longestLongTaskMs = Math.max(this.report.longestLongTaskMs, durationMs);
                    this.report.longTasks.push({
                        startMs: rounded(entry.startTime),
                        durationMs,
                    });
                    if (this.report.longTasks.length > LONG_TASK_LIMIT) this.report.longTasks.shift();
                }
                this.schedulePersist();
            });
            try {
                this.#longTaskObserver.observe({ type: 'longtask', buffered: true });
            } catch {
                this.#longTaskObserver.observe({ entryTypes: ['longtask'] });
            }
            this.report.longTaskSupport = 'observed';
        } catch {
            this.#longTaskObserver = null;
            this.report.longTaskSupport = 'failed';
        }
    }

    getResourceTiming(input) {
        return readResourceTimings(this.performance, input, this.location).at(-1) || null;
    }

    noteRequest({
        input,
        method = 'GET',
        durationMs = 0,
        status = 0,
        failed = false,
        responseBytes = 0,
        contentEncoding = '',
        initiator = '',
        resourceTiming = null,
    } = {}) {
        if (!this.started || this.completed || !this.report) return;
        const endpoint = safeStartupEndpoint(input, this.location);
        const duration = rounded(durationMs);
        const bytes = rounded(responseBytes);
        const stats = this.report.requestStats[endpoint] || {
            count: 0,
            slowCount: 0,
            totalDurationMs: 0,
            maxDurationMs: 0,
            responseBytes: 0,
            sizedResponses: 0,
            timedResponses: 0,
            encodedBodyBytes: 0,
            decodedBodyBytes: 0,
            networkWaitMs: 0,
            downloadMs: 0,
            resourceDurationMs: 0,
            encodings: {},
        };
        if (!['native-script','third-party','quick-reply','welcome','assistant','restore','unknown'].includes(initiator)) initiator = '';
        if (initiator) {
            const counts = stats.sources ??= {};
            counts[initiator] = (counts[initiator] || 0) + 1;
        }
        stats.count += 1;
        stats.totalDurationMs += duration;
        stats.maxDurationMs = Math.max(stats.maxDurationMs, duration);
        if (duration >= SLOW_REQUEST_MS) stats.slowCount += 1;
        if (bytes > 0) {
            stats.responseBytes += bytes;
            stats.sizedResponses += 1;
        }
        const timing = resourceTiming && {
            networkWaitMs: timingDelta(resourceTiming, 'requestStart', 'responseStart'),
            downloadMs: timingDelta(resourceTiming, 'responseStart', 'responseEnd'),
            resourceDurationMs: timingDelta(resourceTiming, 'startTime', 'responseEnd'),
            ...Object.fromEntries(SIZE_FIELDS.map(key => [key, timingNumber(resourceTiming[key])])),
        };
        if (timing) {
            stats.timedResponses++;
            stats.encodedBodyBytes += timing.encodedBodySize || 0;
            stats.decodedBodyBytes += timing.decodedBodySize || 0;
            for (const key of ['networkWaitMs', 'downloadMs', 'resourceDurationMs']) stats[key] += timing[key] || 0;
        }
        if (contentEncoding) {
            const encoding = encodingName(contentEncoding);
            contentEncoding = encoding;
            stats.encodings[encoding] = (stats.encodings[encoding] || 0) + 1;
        }
        this.report.requestStats[endpoint] = stats;
        if (duration >= SLOW_REQUEST_MS) {
            const request = {
                endpoint,
                method: String(method || 'GET').toUpperCase().slice(0, 8),
                durationMs: duration,
                status: rounded(status),
                failed: Boolean(failed),
            };
            if (bytes > 0) request.responseBytes = bytes;
            if (contentEncoding) request.contentEncoding = contentEncoding;
            if (initiator) request.initiator = initiator;
            if (timing) request.timing = timing;
            this.report.slowRequests.push(request);
            this.report.slowRequests.sort((left, right) => right.durationMs - left.durationMs);
            if (this.report.slowRequests.length > REQUEST_LIMIT) this.report.slowRequests.splice(REQUEST_LIMIT);
        }
        this.schedulePersist();
    }

    schedulePersist() {
        if (this.#persistTimer !== null) return;
        // Coalesce partial localStorage snapshots on slow starts. finish()
        // still flushes the last state immediately.
        this.#persistTimer = this.setTimer(() => {
            this.#persistTimer = null;
            this.persist();
        }, 2000);
    }

    persist() {
        if (this.#persistTimer !== null) this.clearTimer(this.#persistTimer);
        this.#persistTimer = null;
        if (!this.report) return;
        try {
            this.storage?.setItem?.(STORAGE_KEY, JSON.stringify(this.report));
        } catch {
            // Startup instrumentation must never delay or abort initialization.
        }
    }

    finish() {
        if (!this.report || this.completed) return;
        this.mark('APP_READY');
        this.checkOverlay();
        const readyMs = this.report.markers.APP_READY || 0;
        // fetch() resolves at headers. Only now inspect completed transfers;
        // the latest entry at headers may belong to an earlier settings read.
        try {
            if (this.#resourceObserver) this.recordTransfers(this.#resourceObserver.takeRecords?.());
            else if (this.performance?.getEntriesByType) {
                this.recordTransfers(this.performance.getEntriesByType('resource'));
                this.report.coverage.completedResources = 'buffer-only';
            }
        } catch { /* Browser timing is optional. */ }
        const settingsResources = this.report.settingsResources.length ? this.report.settingsResources
            : readResourceTimings(this.performance, SETTINGS_GET, this.location);
        settingsResources.sort((a, b) => a.startTime - b.startTime);
        this.report.settingsResources = settingsResources.slice(0, REQUEST_LIMIT);
        const t = this.report.transfers;
        const settings = t[SETTINGS_GET];
        const spans = {
            settingsEnd: settings?.endMs ?? settingsResources.at(-1)?.responseEnd,
            discovery: t['/api/extensions/discover']?.startMs,
            manifestStart: t.extensionManifests?.startMs,
            manifestEnd: t.extensionManifests?.endMs,
            extensionsLoaded: this.report.markers.EXTENSION_SETTINGS_LOADED_DISPATCH_START,
        };
        const since = (from, to) => timingDelta(this.report.markers, from, to);
        const dispatch = name => since(name + '_DISPATCH_START', name + '_DISPATCH_END');
        this.report.durations = {
            settingsEndToDiscoveryMs: timingDelta(spans, 'settingsEnd', 'discovery'),
            manifestWindowMs: timingDelta(spans, 'manifestStart', 'manifestEnd'),
            manifestEndToExtensionsLoadedMs: timingDelta(spans, 'manifestEnd', 'extensionsLoaded'),
            pluginToSettingsMs: since('PLUGIN_ACTIVATED', 'SETTINGS_LOADED'),
            settingsToInitializedMs: since('SETTINGS_LOADED', 'APP_INITIALIZED'),
            initializedToReadyMs: since('APP_INITIALIZED', 'APP_READY'),
            pluginToReadyMs: since('PLUGIN_ACTIVATED', 'APP_READY'),
            pluginToExtensionSettingsMs: since('PLUGIN_ACTIVATED', 'EXTENSION_SETTINGS_LOADED_DISPATCH_START'),
            extensionSettingsListenersMs: dispatch('EXTENSION_SETTINGS_LOADED'),
            extensionSettingsToSettingsMs: since('EXTENSION_SETTINGS_LOADED_DISPATCH_END', 'SETTINGS_LOADED_DISPATCH_START'),
            settingsListenersMs: dispatch('SETTINGS_LOADED'),
            appInitializedListenersMs: dispatch('APP_INITIALIZED'),
            appReadyListenersMs: dispatch('APP_READY'),
        };
        const readyIndex = this.report.markerOrder.indexOf('APP_READY');
        const overlayIndex = this.report.markerOrder.indexOf('STARTUP_OVERLAY_HIDDEN');
        this.report.coverage = {
            ...this.report.coverage,
            overlayHiddenBeforeReady: overlayIndex >= 0 && readyIndex >= 0 && overlayIndex < readyIndex,
            observedThroughMs: this.report.markers.APP_READY_DISPATCH_END ?? readyMs,
            settingsResourceCount: Math.max(settingsResources.length, settings?.count || 0),
            settingsResourcesBeforePlugin: settingsResources.filter(entry => (
                entry.startTime < this.report.markers.PLUGIN_ACTIVATED
            )).length,
        };
        this.report.coverage.settingsRequestCountLowerBound = settingsRequestLowerBound(this.report);
        this.report.slow = readyMs >= SLOW_STARTUP_MS;
        try {
            this.previous = sessionStorage.getItem(STORAGE_KEY);
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify([readyMs, settings?.count, settings?.encodedBodySize, settingsResources[0]]));
        } catch { /* Tab storage is optional. */ }
        this.report.recordedAt = new Date(this.now()).toISOString();
        this.completed = true;
        this.stop();
        this.onComplete?.();
    }

    getReport() {
        return this.report || readStored(this.storage);
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.restoreEmit();
        for (const event of ['load', 'error']) this.document?.removeEventListener?.(event, this.onAsset, true);
        for (const [name, handler] of this.handlers) this.eventSource?.removeListener?.(name, handler);
        this.handlers = [];
        this.#overlayObserver?.disconnect?.();
        this.#overlayObserver = this.overlay = null;
        this.#resourceObserver?.disconnect?.();
        this.#resourceObserver = null;
        this.#longTaskObserver?.disconnect?.();
        this.#longTaskObserver = null;
        this.persist();
    }
}
