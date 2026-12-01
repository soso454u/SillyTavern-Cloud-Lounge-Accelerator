import { isKnownScript, scriptCategory, summarizeRejection } from './diagnostic-source.js';

const CAPTURE_MS = 30000;
const HEAP_SAMPLE_MS = 10000;
const SAMPLE_LIMIT = 32;
const GENERATION_LIMIT = 4;
const STAGE_LIMIT = 24;
const SCROLL_IDLE_MS = 180;
const WORLD_LOAD_PATH = '/api/worldinfo/get';
const DATA_OPERATIONS = new Map([
    ['/api/characters/all', 'character-list'], ['/api/characters/get', 'character-get'],
    ['/api/characters/import', 'character-import'], ['/api/characters/edit', 'character-edit'],
    ['/api/characters/create', 'character-create'], ['/api/characters/delete', 'character-delete'],
    ['/api/characters/duplicate', 'character-duplicate'], ['/api/characters/rename', 'character-rename'],
    ['/api/characters/edit-attribute', 'character-edit-attribute'],
    ['/api/groups/all', 'group-list'], ['/api/chats/get', 'chat-get'], ['/api/worldinfo/import', 'world-import'],
    ['/api/worldinfo/get', 'world-get'], ['/api/settings/get', 'settings-list'],
]);

const CHARACTER_EVENTS = {
    CHARACTER_PAGE_LOADED: 'list-dom-ready', CHARACTER_EDITOR_OPENED: 'editor-opened',
    CHARACTER_EDITED: 'edit-complete', CHARACTER_DELETED: 'delete-complete',
    CHARACTER_DUPLICATED: 'duplicate-complete', CHARACTER_RENAMED: 'rename-complete',
    CHAT_LOADED: 'chat-loaded',
};
const CHARACTER_ACTIONS = new Map([
    ['replace_update', 'replace-intent'], ['renameCharButton', 'rename-intent'],
]);
const FILE_SAMPLE_LIMIT = 128;

function fileSelection(files) {
    const count = files?.length || 0;
    if (!count) return null;
    const formats = { png: 0, json: 0, other: 0 };
    let bytes = 0;
    const inspected = Math.min(count, FILE_SAMPLE_LIMIT);
    for (let index = 0; index < inspected; index++) {
        const file = files[index];
        const extension = /\.(png|json)$/i.exec(file.name || '')?.[1]?.toLowerCase();
        formats[extension || 'other']++;
        if (Number.isFinite(file.size) && file.size >= 0) bytes += file.size;
    }
    // No File/Blob references, names, paths or contents survive this callback.
    return { files: count, inspected, capped: inspected < count, inspectedBytes: bytes, formats };
}

function interval(start, end) {
    return Number.isFinite(start) && start > 0 && Number.isFinite(end) && end >= start ? ms(end - start) : null;
}
function summarizeScripts(scripts, origin) {
    const longest = [];
    const limit = Math.min(scripts?.length || 0, 64);
    for (let index = 0; index < limit; index++) {
        const script = scripts[index];
        if (longest.length === 4 && script.duration <= longest[3].duration) continue;
        longest.push(script);
        longest.sort((a, b) => b.duration - a.duration);
        if (longest.length > 4) longest.pop();
    }
    return longest.map(script => {
        const category = scriptCategory(script.sourceURL, origin);
        const knownSource = isKnownScript(category);
        const functionName = knownSource && safeCodeName(script.sourceFunctionName);
        const invoker = knownSource && safeCodeName(script.invoker);
        return {
            category,
            ...(functionName ? { functionName } : {}),
            ...(invoker ? { invoker } : {}),
            invokerType: safeInvokerType(script.invokerType),
            ...(knownSource && Number.isSafeInteger(script.sourceCharPosition) && script.sourceCharPosition >= 0
                ? { sourceOffset: script.sourceCharPosition } : {}),
            durationMs: ms(script.duration),
            forcedStyleAndLayoutMs: ms(script.forcedStyleAndLayoutDuration),
        };
    });
}

function safeCodeName(value) {
    if (typeof value !== 'string' || value.length > 120) return null;
    return /^[A-Za-z_$][\w$]*(?:[.$][A-Za-z_$][\w$]*)*$/u.test(value) ? value : null;
}

function safeInvokerType(value) {
    const allowed = new Set([
        'user-callback', 'event-listener', 'resolve-promise', 'reject-promise',
        'classic-script', 'module-script', 'setTimeout', 'setInterval',
        'requestAnimationFrame', 'requestIdleCallback', 'unknown',
    ]);
    return allowed.has(value) ? value : 'other';
}

function summarizeLongTaskAttribution(entry, origin) {
    const attribution = [...(entry.attribution || [])].slice(0, 4).map(item => {
        let containerOrigin = 'unknown';
        try {
            if (item.containerSrc) containerOrigin = new URL(item.containerSrc, origin).origin === origin ? 'same-origin' : 'cross-origin';
        } catch { /* Exclude source strings and retain only the unknown bucket. */ }
        const type = ['window', 'iframe', 'embed', 'object'].includes(item.containerType) ? item.containerType : 'other';
        return {
            containerType: type,
            containerOrigin,
            containerIdPresent: Boolean(item.containerId),
            containerNamePresent: Boolean(item.containerName),
        };
    });
    return attribution;
}

const GENERATION_PATHS = new Set([
    '/api/backends/chat-completions/generate', '/api/backends/text-completions/generate',
    '/api/backends/kobold/generate', '/api/backends/koboldhorde/generate', '/api/novelai/generate',
]);
const GENERATION_TYPES = new Set(['normal', 'regenerate', 'continue', 'swipe', 'impersonate']);

const ms = value => Math.round(value);
function elapsedFrom(timestamp, start) {
    return Number.isFinite(timestamp) && timestamp > 0 ? ms(timestamp - start) : null;
}

function worldClick(target) {
    if (target?.closest?.('#WI-SP-button .drawer-toggle')) {
        return target.closest('.drawer')?.querySelector('#WorldInfo')?.classList.contains('openDrawer') ? null : 'world-panel-open';
    }
    const toggle = target?.closest?.('#world_popup_entries_list .world_entry .inline-drawer-toggle');
    if (toggle && !target.classList.contains('text_pole')) {
        return toggle.querySelector('.inline-drawer-icon')?.classList.contains('up') ? 'world-entry-close' : 'world-entry-open';
    }
    if (target?.closest?.('#OpenAllWIEntries')) return 'world-open-all';
    if (target?.closest?.('#CloseAllWIEntries')) return 'world-close-all';
    return null;
}

export class PerformanceDiagnostics {
    constructor(windowRef = globalThis.window, {
        eventSource = null, eventTypes = null, scheduler = null, getLifecycleDiagnostics = null,
    } = {}) {
        this.window = windowRef;
        this.document = windowRef?.document;
        this.performance = windowRef?.performance;
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.scheduler = scheduler;
        this.getLifecycleDiagnostics = getLifecycleDiagnostics;
        this.readHeap = () => {
            try {
                const memory = this.performance?.memory;
                if (memory && Number.isFinite(memory.usedJSHeapSize)) return {
                    support: 'chromium-estimate',
                    usedBytes: Math.round(memory.usedJSHeapSize),
                    allocatedBytes: Number.isFinite(memory.totalJSHeapSize) ? Math.round(memory.totalJSHeapSize) : null,
                    limitBytes: Number.isFinite(memory.jsHeapSizeLimit) ? Math.round(memory.jsHeapSizeLimit) : null,
                };
            } catch { /* Browser-specific, on-demand estimates only. */ }
            return { support: 'unavailable', usedBytes: null };
        };
        this.session = null;
        this.report = null;
    }

    get active() { return this.session !== null; }

    start(onFinish, { onSample } = {}) {
        if (this.active || !this.performance?.now) return false;
        const current = this.session = {
            start: this.performance.now(), startedAt: new Date().toISOString(), onFinish,
            onSample: onSample && (sample => {
                try { onSample(sample); } catch { /* An optional page sample must not interrupt capture. */ }
            }),
            listeners: [], observers: [], frames: new Set(), interactions: [],
            longtask: [], 'long-animation-frame': [], dropped: {}, supported: [],
            generationRequests: [], worldRequests: [], dataRequests: [], characterOperations: [], unhandledRejections: [],
            lifecycleStart: this.getLifecycleDiagnostics?.() || null,
            world: null, scroll: null, scrollTimer: null, timer: null, heapTimer: null,
            heapStages: [{ stage: 'start', atMs: 0, ...this.readHeap() }],
            generations: [], generation: null, awaitingRendered: null, regenerateClickAt: null, historyClickAt: null,
        };
        const listen = (element, name, callback) => {
            if (!element) return;
            element.addEventListener(name, callback, { capture: true, passive: true });
            current.listeners.push(() => element.removeEventListener(name, callback, true));
        };
        const listenEvent = (name, callback) => {
            const event = this.eventTypes?.[name];
            if (!event || !this.eventSource?.on) return;
            const handler = (...args) => { if (this.session === current) callback(...args); };
            this.eventSource.on(event, handler);
            current.listeners.push(() => this.eventSource.removeListener?.(event, handler));
        };
        const worldRoot = this.document.getElementById('WI-SP-button');
        const worldPanel = this.document.getElementById('WorldInfo');
        const worldList = this.document.getElementById('world_popup_entries_list');
        const worldSelect = this.document.getElementById('world_editor_select');
        const chat = this.document.getElementById('chat');

        listen(this.document, 'click', event => {
            const target = event.target;
            const operation = target?.closest?.('#rm_print_characters_block .character_select') ? 'select-intent'
                : target?.closest?.('#rm_print_characters_block .group_select') ? 'group-select-intent'
                    : target?.closest?.('#dupe_button') ? 'duplicate-intent'
                        : target?.closest?.('#delete_button') ? 'delete-intent' : null;
            if (operation) this.characterStage(current, operation, this.eventTime(event));
            if (event.target?.closest?.('#option_regenerate')) {
                current.regenerateClickAt = this.eventTime(event);
                this.record(current, 'interactions', { operation: 'regenerate-click', atMs: ms(current.regenerateClickAt - current.start) });
            } else if (target?.closest?.('#show_more_messages')) {
                current.historyClickAt = this.eventTime(event);
            } else if (event.target?.closest?.('#extensionsMenuButton, #extensions-settings-button .drawer-toggle')) {
                this.afterFrame(current, 'extensions-toggle', this.eventTime(event));
            } else if (event.target?.closest?.('#ai-config-button .drawer-toggle, #completion_prompt_manager .prompt-manager-toggle-action')) {
                this.afterFrame(current, 'preset-toggle', this.eventTime(event));
            } else if (event.target?.closest?.('#regex_container :is(.inline-drawer-toggle, .cla-regex-organizer-toggle, .cla-regex-collection-toggle)')) {
                this.afterFrame(current, 'regex-toggle', this.eventTime(event));
            }
        });
        listen(this.document, 'input', event => {
            if (event.target?.id === 'character_search_bar') this.characterStage(current, 'search-intent', this.eventTime(event));
        });
        listen(this.document, 'change', event => {
            const target = event.target;
            if (target?.id === 'character_import_file' || target?.id === 'character_replace_file') {
                const selection = fileSelection(target.files);
                if (selection) this.characterStage(current, target.id === 'character_import_file' ? 'import-files-selected' : 'replace-files-selected', this.eventTime(event), selection);
            } else if (target?.id === 'character_sort_order') {
                this.characterStage(current, 'sort-intent', this.eventTime(event));
            } else if (target?.id === 'char-management-dropdown') {
                const operation = CHARACTER_ACTIONS.get(target.selectedOptions?.[0]?.id);
                if (operation) this.characterStage(current, operation, this.eventTime(event));
            } else if (target?.matches?.('#rm_print_characters_pagination .J-paginationjs-size-select')) {
                this.characterStage(current, 'page-size-intent', this.eventTime(event));
            }
        });
        for (const [name, operation] of Object.entries(CHARACTER_EVENTS)) {
            listenEvent(name, () => {
                const now = this.performance.now();
                this.characterStage(current, operation, now);
                if (name === 'CHARACTER_PAGE_LOADED' || name === 'CHARACTER_EDITOR_OPENED') {
                    this.afterFrame(current, `character-${operation}`, now);
                } else if (name === 'CHAT_LOADED') {
                    this.afterFrame(current, 'chat-loaded', now);
                }
            });
        }
        listen(this.window, 'unhandledrejection', event => {
            this.record(current, 'unhandledRejections', {
                atMs: ms(this.eventTime(event) - current.start),
                ...summarizeRejection(event.reason, this.window.location.origin),
            });
        });
        listenEvent('GENERATION_STARTED', (type, _options, dryRun = false) => {
            this.beginGeneration(current, type, dryRun);
        });
        listenEvent('GENERATION_AFTER_COMMANDS', (type, _options, dryRun = false) => {
            if (current.generation?.dryRun === dryRun) this.generationStage(current, 'commands-complete');
        });
        listenEvent('MESSAGE_DELETED', () => {
            if (!current.generation?.dryRun) this.generationStage(current, 'old-message-removed');
        });
        listenEvent('WORLDINFO_ENTRIES_LOADED', () => this.generationStage(current, 'world-entries-loaded', true));
        listenEvent('WORLDINFO_SCAN_DONE', () => this.generationStage(current, 'first-world-scan-pass-complete', true));
        listenEvent('WORLD_INFO_ACTIVATED', () => this.generationStage(current, 'world-entries-activated', true));
        listenEvent('GENERATE_BEFORE_COMBINE_PROMPTS', () => this.generationStage(current, 'prompt-combine-start'));
        listenEvent('GENERATE_AFTER_COMBINE_PROMPTS', () => this.generationStage(current, 'prompt-combine-end'));
        listenEvent('CHAT_COMPLETION_PROMPT_READY', () => this.generationStage(current, 'prompt-ready'));
        listenEvent('CHAT_COMPLETION_SETTINGS_READY', settings => {
            if (!current.generation?.dryRun && settings?.type !== 'quiet') this.generationStage(current, 'request-settings-ready');
        });
        listenEvent('GENERATE_AFTER_DATA', (_data, dryRun = false) => {
            if (current.generation?.dryRun !== dryRun) return;
            this.generationStage(current, 'generation-data-ready');
            if (dryRun) this.endGeneration(current, 'dry-run-complete');
        });
        listenEvent('STREAM_TOKEN_RECEIVED', () => {
            const generation = current.generation;
            if (!generation || generation.dryRun || generation.firstToken) return;
            generation.firstToken = true;
            this.generationStage(current, 'first-token');
            this.generationDisplayFrame(current, generation);
        });
        listenEvent('CHARACTER_MESSAGE_RENDERED', (_messageId, type) => {
            if (current.generation && !current.generation.dryRun) {
                this.generationStage(current, 'message-rendered', true);
            } else if (current.awaitingRendered && current.awaitingRendered.type === type) {
                this.generationStage(current, 'message-rendered', true, current.awaitingRendered);
                current.awaitingRendered = null;
            }
        });
        listenEvent('GENERATION_ENDED', () => {
            const generation = current.generation;
            if (!generation || generation.dryRun) return;
            // Native streaming unlocks the UI before emitting the final render event.
            if (generation.firstToken && !generation.stages.some(item => item.stage === 'message-rendered')) {
                current.awaitingRendered = generation;
            }
            this.endGeneration(current, 'generation-ended');
        });
        listenEvent('GENERATION_STOPPED', () => {
            if (!current.generation?.dryRun) this.endGeneration(current, 'generation-stopped');
        });
        listenEvent('CHAT_CHANGED', () => {
            this.characterStage(current, 'chat-changed', this.performance.now());
            this.endGeneration(current, 'chat-changed');
            current.awaitingRendered = null;
            current.regenerateClickAt = current.historyClickAt = null;
        });
        listenEvent('MORE_MESSAGES_LOADED', () => {
            const now = this.performance.now();
            const intent = current.historyClickAt;
            current.historyClickAt = null;
            this.afterFrame(current, 'history-loaded', intent ?? now, intent === null ? undefined : now);
        });
        listenEvent('MESSAGE_SWIPED', () => this.afterFrame(current, 'message-swiped', this.performance.now()));

        listen(worldRoot, 'click', event => {
            const target = event.target;
            const operation = worldClick(target);
            const start = this.eventTime(event);
            if (operation) this.afterFrame(current, operation, start);
            else if (target?.closest?.('#world_info_pagination :is(.J-paginationjs-next, .J-paginationjs-previous)')) {
                this.worldIntent(current, 'world-page', start);
            }
        });
        listen(worldPanel, 'input', event => {
            if (event.target?.id === 'world_info_search') this.worldIntent(current, 'world-search', this.eventTime(event));
        });
        listen(worldPanel, 'change', event => {
            const target = event.target;
            if (target?.matches?.('#world_info_pagination .J-paginationjs-size-select')) {
                this.worldIntent(current, 'world-page-size', this.eventTime(event));
            } else if (target?.id === 'world_info_sort_order') {
                this.worldIntent(current, 'world-sort', this.eventTime(event));
            }
        });

        // Select2 dispatches jQuery change events as well as using native controls.
        const $ = this.window.jQuery;
        const onBookChange = () => this.worldIntent(current, 'world-switch-book', this.performance.now());
        if (worldSelect && $?.fn?.on) {
            $(worldSelect).on('change.claPerformanceDiagnostics', onBookChange);
            current.listeners.push(() => $(worldSelect).off('change.claPerformanceDiagnostics', onBookChange));
        } else listen(worldSelect, 'change', onBookChange);
        if (worldList && this.window.MutationObserver) {
            const observer = new this.window.MutationObserver(records => {
                if (!current.world || !records.some(record => record.addedNodes.length)) return;
                const { operation, start } = current.world;
                current.world = null;
                this.afterFrame(current, operation, start, this.performance.now());
            });
            observer.observe(worldList, { childList: true });
            current.listeners.push(() => observer.disconnect());
        }
        listen(chat, 'scroll', event => {
            if (event.target !== chat) return;
            const now = this.performance.now();
            if (current.scroll) {
                current.scroll.maxGap = Math.max(current.scroll.maxGap, now - current.scroll.last);
                current.scroll.last = now;
                current.scroll.events++;
                return;
            }
            const start = this.eventTime(event);
            current.scroll = { start, last: now, events: 1, maxGap: 0, firstDispatchMs: ms(now - start) };
            this.waitForScrollIdle(current);
        });
        listen(chat, 'scrollend', event => {
            if (event.target === chat) this.finishScroll(current);
        });
        for (const type of ['longtask', 'long-animation-frame', 'resource']) this.observe(current, type);
        const sampleHeap = () => {
            if (this.session !== current) return;
            const atMs = ms(this.performance.now() - current.start);
            const sample = { stage: `${Math.round(atMs / 1000)}s`, atMs, ...this.readHeap() };
            current.heapStages.push(sample);
            if (atMs + HEAP_SAMPLE_MS < CAPTURE_MS) current.heapTimer = this.window.setTimeout(sampleHeap, HEAP_SAMPLE_MS);
            current.onSample?.(sample);
        };
        current.heapTimer = this.window.setTimeout(sampleHeap, HEAP_SAMPLE_MS);
        current.timer = this.window.setTimeout(() => this.stop(), CAPTURE_MS);
        current.onSample?.(current.heapStages[0]);
        return true;
    }

    beginGeneration(current, type, dryRun) {
        this.endGeneration(current, 'another-generation-started');
        current.awaitingRendered = null;
        // Quiet requests may run alongside a foreground stream; their
        // unlabelled events cannot be attributed to that stream.
        if (type === 'quiet') return;
        if (current.generations.length >= GENERATION_LIMIT) {
            current.dropped.generations = (current.dropped.generations || 0) + 1;
            return;
        }
        const generation = {
            type: GENERATION_TYPES.has(type) ? type : 'other', dryRun,
            startAtMs: ms(this.performance.now() - current.start),
            stages: [],
            firstToken: false,
        };
        if (type === 'regenerate' && !dryRun && current.regenerateClickAt !== null) {
            generation.clickAtMs = ms(current.regenerateClickAt - current.start);
        }
        if (!dryRun) current.regenerateClickAt = null;
        current.generation = generation;
        current.generations.push(generation);
        this.generationStage(current, 'generation-started');
    }

    endGeneration(current, stage) {
        this.generationStage(current, stage);
        current.generation = null;
    }

    generationStage(current, stage, once = false, generation = current.generation) {
        if (!generation) return;
        if (once && generation.stages.some(item => item.stage === stage)) return;
        if (generation.stages.length >= STAGE_LIMIT) {
            current.dropped.generationStages = (current.dropped.generationStages || 0) + 1;
            return;
        }
        const chat = this.document.getElementById?.('chat');
        let renderedMessages = null, iframes = null;
        if (['generation-started', 'old-message-removed', 'generation-ended', 'generation-stopped'].includes(stage)) {
            try {
                renderedMessages = chat?.querySelectorAll?.('.mes[mesid]')?.length ?? null;
                iframes = chat?.querySelectorAll?.('iframe')?.length ?? null;
            } catch { /* Stage timing must not disturb generation. */ }
        }
        generation.stages.push({
            stage,
            atMs: ms(this.performance.now() - current.start),
            heap: this.readHeap(),
            renderedMessages,
            iframes,
            scheduler: this.scheduler?.getDiagnostics?.() || null,
            lifecycle: this.getLifecycleDiagnostics?.() || null,
        });
    }

    generationDisplayFrame(current, generation) {
        if (current.frames.size >= 8) {
            current.dropped.generationDisplayFrame = (current.dropped.generationDisplayFrame || 0) + 1;
            return;
        }
        const handle = this.window.requestAnimationFrame(() => {
            current.frames.delete(handle);
            if (this.session === current && current.generation === generation) this.generationStage(current, 'first-frame-after-token');
        });
        current.frames.add(handle);
    }

    eventTime(event) {
        const now = this.performance.now();
        return event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now;
    }

    characterStage(current, stage, at, numbers = {}) {
        if (this.session !== current) return;
        this.record(current, 'characterOperations', { stage, atMs: ms(at - current.start), ...numbers });
    }

    worldIntent(current, operation, start) {
        if (current.world) current.dropped.worldIntents = (current.dropped.worldIntents || 0) + 1;
        current.world = { operation, start };
    }

    afterFrame(current, operation, start, renderedAt) {
        if (current.frames.size >= 8) {
            current.dropped.interactions = (current.dropped.interactions || 0) + 1;
            return;
        }
        const request = callback => {
            const handle = this.window.requestAnimationFrame(() => {
                current.frames.delete(handle);
                if (this.session === current) callback();
            });
            current.frames.add(handle);
        };
        request(() => request(() => {
            this.record(current, 'interactions', {
                operation, atMs: ms(start - current.start),
                nextFrameMs: ms(this.performance.now() - start),
                domUpdateMs: renderedAt === undefined ? undefined : ms(renderedAt - start),
            });
        }));
    }

    waitForScrollIdle(current) {
        const remaining = SCROLL_IDLE_MS - (this.performance.now() - current.scroll.last);
        current.scrollTimer = this.window.setTimeout(() => {
            if (this.performance.now() - current.scroll.last < SCROLL_IDLE_MS) this.waitForScrollIdle(current);
            else this.finishScroll(current);
        }, Math.max(1, remaining));
    }

    finishScroll(current, interrupted = false) {
        if (!current.scroll) return;
        this.window.clearTimeout(current.scrollTimer);
        current.scrollTimer = null;
        const { start, last, events, maxGap, firstDispatchMs } = current.scroll;
        current.scroll = null;
        this.record(current, 'interactions', {
            operation: 'chat-scroll', atMs: ms(start - current.start),
            spanMs: ms(last - start), events, maxEventGapMs: events > 1 ? ms(maxGap) : null,
            firstDispatchMs, interrupted,
        });
    }

    observe(current, type) {
        const Observer = this.window.PerformanceObserver;
        if (!Observer?.supportedEntryTypes?.includes(type)) return;
        try {
            const observer = new Observer(list => {
                if (this.session === current) this.readEntries(current, type, list.getEntries());
            });
            observer.observe({ type });
            current.observers.push({ observer, type });
            current.supported.push(type);
        } catch { /* Availability depends on the browser and its policy. */ }
    }

    record(current, key, entry) {
        const items = current[key];
        if (items.length >= SAMPLE_LIMIT) {
            current.dropped[key] = (current.dropped[key] || 0) + 1;
            items.shift();
        }
        items.push(entry);
    }

    readEntries(current, type, entries) {
        const origin = this.window.location.origin;
        for (const entry of entries.slice(-SAMPLE_LIMIT)) {
            if (entry.startTime < current.start) continue;
            if (type === 'resource') {
                try {
                    const url = new URL(entry.name, origin);
                    if (url.origin !== origin) continue;
                    const operation = DATA_OPERATIONS.get(url.pathname);
                    if (operation) this.record(current, 'dataRequests', {
                        operation,
                        atMs: ms(entry.startTime - current.start),
                        totalMs: ms(entry.duration),
                        endAtMs: elapsedFrom(entry.responseEnd, current.start),
                        dnsMs: interval(entry.domainLookupStart, entry.domainLookupEnd),
                        connectMs: interval(entry.connectStart, entry.connectEnd),
                        requestToFirstByteMs: interval(entry.requestStart, entry.responseStart),
                        fetchToFirstByteMs: entry.responseStart > 0 ? ms(entry.responseStart - entry.fetchStart) : null,
                        receiveMs: entry.responseStart > 0 ? ms(entry.responseEnd - entry.responseStart) : null,
                        encodedBytes: Number.isFinite(entry.encodedBodySize) ? entry.encodedBodySize : null,
                        decodedBytes: Number.isFinite(entry.decodedBodySize) ? entry.decodedBodySize : null,
                    });
                    if (url.pathname === WORLD_LOAD_PATH) {
                        this.record(current, 'worldRequests', {
                            atMs: ms(entry.startTime - current.start),
                            totalMs: ms(entry.duration),
                            fetchToFirstByteMs: entry.responseStart > 0 ? ms(entry.responseStart - entry.fetchStart) : null,
                            receiveMs: entry.responseStart > 0 ? ms(entry.responseEnd - entry.responseStart) : null,
                        });
                    } else if (GENERATION_PATHS.has(url.pathname)) {
                        this.record(current, 'generationRequests', {
                            startAtMs: ms(entry.startTime - current.start),
                            requestAtMs: elapsedFrom(entry.requestStart, current.start),
                            firstByteAtMs: elapsedFrom(entry.responseStart, current.start),
                            endAtMs: elapsedFrom(entry.responseEnd, current.start),
                            durationMs: ms(entry.duration),
                        });
                    }
                } catch { /* Never retain or export resource URLs. */ }
                continue;
            }
            const summary = { atMs: ms(entry.startTime - current.start), durationMs: ms(entry.duration) };
            if (type === 'long-animation-frame') {
                Object.assign(summary, {
                    blockingMs: ms(entry.blockingDuration),
                    renderStartMs: elapsedFrom(entry.renderStart, entry.startTime),
                    styleAndLayoutStartMs: elapsedFrom(entry.styleAndLayoutStart, entry.startTime),
                    scripts: summarizeScripts(entry.scripts, origin),
                    scriptsInspected: Math.min(entry.scripts?.length || 0, 64),
                    scriptsCapped: (entry.scripts?.length || 0) > 64,
                });
            } else {
                const attribution = summarizeLongTaskAttribution(entry, origin);
                if (attribution.length) summary.attribution = attribution;
            }
            this.record(current, type, summary);
        }
        if (entries.length > SAMPLE_LIMIT) {
            current.dropped[type] = (current.dropped[type] || 0) + entries.length - SAMPLE_LIMIT;
        }
    }

    stop() {
        const current = this.session;
        if (!current) return this.report;
        this.endGeneration(current, 'capture-ended');
        this.session = null;
        this.window.clearTimeout(current.timer);
        this.window.clearTimeout(current.heapTimer);
        const endAtMs = ms(this.performance.now() - current.start);
        const lastHeapStage = current.heapStages.at(-1);
        if (lastHeapStage?.atMs !== endAtMs) current.heapStages.push({ stage: 'end', atMs: endAtMs, ...this.readHeap() });
        this.finishScroll(current, true);
        for (const dispose of current.listeners) dispose();
        for (const handle of current.frames) this.window.cancelAnimationFrame(handle);
        for (const { observer, type } of current.observers) {
            this.readEntries(current, type, observer.takeRecords());
            observer.disconnect();
        }
        this.report = {
            schema: 2,
            startedAt: current.startedAt,
            sampledMs: ms(this.performance.now() - current.start),
            supported: current.supported,
            interactions: current.interactions,
            pendingWorldOperation: current.world?.operation || null,
            pendingFrameSamples: current.frames.size,
            longTasks: current.longtask,
            longAnimationFrames: current['long-animation-frame'],
            heapStages: current.heapStages,
            heapCoverage: 'numeric snapshots during opt-in capture; no forced GC or retained heap objects',
            generations: current.generations.map(({ firstToken, ...generation }) => generation),
            unhandledRejections: current.unhandledRejections,
            resourceLifecycle: {
                scopedToOptInCapture: true,
                activeObservers: 0,
                pendingTimers: 0,
                queuedTasks: this.scheduler?.getDiagnostics?.() || null,
                start: current.lifecycleStart,
                end: this.getLifecycleDiagnostics?.() || null,
            },
            generationRequestTimings: current.generationRequests,
            worldBookResourceTimings: current.worldRequests,
            dataRequestTimings: current.dataRequests,
            characterOperations: current.characterOperations,
            characterTimingCoverage: {
                scope: 'independent native events, file selection metadata and Resource Timing; no automatic request/event pairing',
                fileRead: 'not-measured; selection does not read file contents',
                uploadAndServer: 'combined with latency in requestToFirstByteMs; not separable',
                pngMetadata: 'not-measured; native PNG import parses on server',
                jsonParse: 'not-measured', conversionAndMerge: 'not-measured',
                sharedArrayUpdate: 'not-measured', currentCharacterRestore: 'editor/chat event milestones only',
                groupProcessing: 'group-list request only; CPU work not isolated',
                listDom: 'native page-loaded milestone; not printCharacters duration',
                imageDecode: 'not-measured', extensionWork: 'long task/frame attribution when supported',
                frame: 'two-rAF opportunity after native event; not proof of paint or image completion',
            },
            dataTimingCoverage: 'Resource Timing only; does not separate upload, server parsing, JSON processing, DOM rendering or image decoding',
            dropped: current.dropped,
        };
        current.onSample?.(current.heapStages.at(-1));
        current.onFinish?.();
        return this.report;
    }
}
