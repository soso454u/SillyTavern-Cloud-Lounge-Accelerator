import { CLIENT_VERSION } from '../client-core.js';
import { summarizeRejection } from './diagnostic-source.js';

const STORAGE_KEY = 'cla-interaction-diagnostic-v1';
const EVENT_LIMIT = 48;
const PERSISTED_EVENT_LIMIT = 16;
const CLICK_WAIT_MS = 850;
const ERROR_WINDOW_MS = 2000;
const CHAT_ACTION_SELECTOR = '#option_regenerate, .mes_edit_done';
const CHAT_ACTION_WINDOW_MS = 30000;
const CHAT_ACTION_LIMIT = 16;
const CHAT_ACTION_EVENTS = {
    CHAT_CHANGED: 'chat-changed',
    MESSAGE_EDITED: 'message-edited',
    MESSAGE_UPDATED: 'message-updated',
    ITEMIZED_PROMPTS_SAVED: 'prompt-cache-saved',
    GENERATION_STARTED: 'generation-started',
    GENERATION_AFTER_COMMANDS: 'generation-after-commands',
    MESSAGE_DELETED: 'message-deleted',
    GENERATE_AFTER_DATA: 'generation-data-ready',
    GENERATION_STOPPED: 'generation-stopped',
    GENERATION_ENDED: 'generation-ended',
    CHARACTER_MESSAGE_RENDERED: 'message-rendered',
};
const CHAT_REQUESTS = {
    '/api/chats/save': 'chat-save',
    '/api/chats/group/save': 'group-chat-save',
    '/api/ping': 'server-ping',
};
const CHAT_GENERATION_TYPES = new Set(['regenerate', 'normal', 'continue', 'swipe', 'impersonate']);
const CLIPBOARD_CORRELATION_MS = 15000;
const BUSY_THRESHOLD_MS = 250;
const MAX_REPORT_BYTES = 12000;
const CONTROL_SELECTOR = [
    'button',
    'a[href]',
    'input',
    'textarea',
    'select',
    '[role="button"]',
    '.menu_button',
    '.drawer-toggle',
    '.inline-drawer-toggle',
    '.interactable',
].join(',');
const BLOCKER_SELECTOR = [
    '#loader',
    '#preloader',
    '#shadow_popup',
    '#shadow_character_popup',
    '#shadow_select_chat_popup',
].join(',');
const RESOURCE_ERROR_TAGS = new Set(['img', 'script', 'link', 'audio', 'video', 'source', 'iframe', 'object']);
const ANOMALY_PRIORITY = Object.freeze({
    'pointer-capture-residual': 6,
    'hit-blocker': 6,
    'propagation-stopped': 5,
    'click-missing': 5,
    'business-exception': 5,
    'main-thread-busy': 4,
    'control-disabled': 3,
    'control-not-hittable': 2,
    'drawer-unchanged': 2,
    unconfirmed: 1,
});

function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function safeToken(value, limit = 48) {
    const token = String(value || '');
    return /^[\w-]+$/u.test(token) ? token.slice(0, limit) : '';
}

function safeFileName(value, limit = 64) {
    const token = String(value || '');
    return /^[\w.-]+$/u.test(token) ? token.slice(0, limit) : '';
}

export function describeSafeElement(element) {
    if (!element || element === globalThis.window) return 'window';
    if (element === globalThis.document) return 'document';
    const tag = safeToken(element.localName || element.tagName || '', 24).toLowerCase();
    if (!tag) return 'unknown';
    const id = safeToken(element.id);
    let classes = [];
    try {
        classes = [...(element.classList || [])].map(value => safeToken(value, 32)).filter(Boolean).slice(0, 2);
    } catch {
        classes = [];
    }
    return `${tag}${id ? `#${id}` : ''}${classes.map(value => `.${value}`).join('')}`.slice(0, 120);
}

function safePath(event) {
    try {
        return (event.composedPath?.() || []).slice(0, 7).map(describeSafeElement);
    } catch {
        return [describeSafeElement(event.target)];
    }
}

function safeHitStack(documentRef, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
    try {
        const stack = documentRef?.elementsFromPoint?.(x, y);
        if (Array.isArray(stack) || stack?.length >= 0) {
            return [...stack].slice(0, 7).map(describeSafeElement);
        }
        const hit = documentRef?.elementFromPoint?.(x, y);
        return hit ? [describeSafeElement(hit)] : [];
    } catch {
        return [];
    }
}

function inspectElementChain(element, windowRef) {
    const chain = [];
    const issues = new Set();
    for (let current = element; current && chain.length < 6; current = current.parentElement) {
        let style = null;
        try {
            style = windowRef?.getComputedStyle?.(current) || null;
        } catch {
            style = null;
        }
        const state = {
            element: describeSafeElement(current),
            disabled: Boolean(current.disabled || current.getAttribute?.('aria-disabled') === 'true'),
            inert: Boolean(current.inert || current.hasAttribute?.('inert')),
            pointerEvents: String(style?.pointerEvents || ''),
            visibility: String(style?.visibility || ''),
            display: String(style?.display || ''),
            opacity: String(style?.opacity || ''),
            zIndex: String(style?.zIndex || ''),
        };
        if (state.disabled) issues.add('disabled');
        if (state.inert) issues.add('inert');
        if (state.pointerEvents === 'none') issues.add('pointer-events-none');
        if (state.visibility === 'hidden' || state.visibility === 'collapse') issues.add('hidden');
        if (state.display === 'none') issues.add('display-none');
        chain.push(state);
    }
    return { chain, issues: [...issues] };
}

function inspectPopups(documentRef, windowRef) {
    const dialogs = documentRef?.querySelectorAll?.('dialog[open]') || [];
    const helperPopups = documentRef?.querySelectorAll?.('.TH-popup') || [];
    return [...[...dialogs].slice(-4), ...[...helperPopups].slice(-4)].map(dialog => {
        let style = null;
        try {
            style = windowRef?.getComputedStyle?.(dialog) || null;
        } catch {
            style = null;
        }
        return {
            element: describeSafeElement(dialog),
            closing: Boolean(dialog.hasAttribute?.('closing')),
            ariaHidden: dialog.getAttribute?.('aria-hidden') === 'true',
            guarded: dialog.getAttribute?.('data-cloudmoon-choice-hidden') === 'true',
            containsFocus: Boolean(documentRef?.activeElement && dialog.contains?.(documentRef.activeElement)),
            loader: Boolean(dialog.querySelector?.('#loader')),
            display: String(style?.display || ''),
            visibility: String(style?.visibility || ''),
            pointerEvents: String(style?.pointerEvents || ''),
            opacity: String(style?.opacity || ''),
            zIndex: String(style?.zIndex || ''),
        };
    });
}

// Native top drawers have an explicit open/closed class. Capture only that
// state, without layout reads or watching the rest of the page.
function nativeDrawerState(target) {
    const toggle = target?.closest?.('.drawer-toggle');
    const drawer = toggle?.parentElement;
    if (drawer?.parentElement?.id !== 'top-settings-holder') return null;
    const panel = drawer.querySelector?.(':scope > .drawer-content');
    if (!panel || panel.classList?.contains('pinnedOpen')) return null;
    const before = readDrawerState(panel);
    if (!before || typeof WeakRef !== 'function') return null;
    return { ref: new WeakRef(panel), panel: describeSafeElement(panel), before };
}

function readDrawerState(panel) {
    if (panel?.classList?.contains('openDrawer')) return 'open';
    if (panel?.classList?.contains('closedDrawer')) return 'closed';
    return null;
}

function isLikelyControl(target) {
    try {
        return Boolean(target?.closest?.(CONTROL_SELECTOR));
    } catch {
        return false;
    }
}

function detectBlocker(documentRef, event) {
    const hit = event?.target || null;
    const dialog = hit?.matches?.('dialog[open]') ? hit : null;
    if (dialog) return `dialog-backdrop:${describeSafeElement(dialog)}`;
    const explicit = hit?.closest?.(BLOCKER_SELECTOR);
    if (explicit) return describeSafeElement(explicit);
    return null;
}

function errorDescriptor(event, origin) {
    const reason = event?.reason;
    const error = event?.error;
    const rejection = event?.type === 'unhandledrejection' ? summarizeRejection(reason, origin) : null;
    const name = rejection?.name ?? (safeToken(error?.name || event?.type || 'Error', 48) || 'Error');
    let source = '';
    try {
        const pathname = new URL(event?.filename || '', globalThis.location?.origin || 'https://localhost').pathname;
        source = safeFileName(pathname.split('/').pop(), 64);
    } catch {
        source = '';
    }
    const resourceTag = safeToken(event?.target?.localName || event?.target?.tagName || '', 16).toLowerCase();
    const sourceType = RESOURCE_ERROR_TAGS.has(resourceTag)
        ? 'resource'
        : (event?.filename || error || reason ? 'javascript' : 'unknown');
    return {
        type: event?.type === 'unhandledrejection' ? 'unhandledrejection' : 'error',
        sourceType,
        resourceTag: sourceType === 'resource' ? resourceTag : undefined,
        name,
        source: source || undefined,
        ...(rejection ? { frames: rejection.frames } : {}),
        line: Number.isFinite(event?.lineno) ? event.lineno : undefined,
        column: Number.isFinite(event?.colno) ? event.colno : undefined,
    };
}

function storageRead(storage) {
    try {
        const value = JSON.parse(storage?.getItem?.(STORAGE_KEY) || 'null');
        return value && typeof value === 'object' ? value : null;
    } catch {
        return null;
    }
}

function storageWrite(storage, value) {
    try {
        let serialized = JSON.stringify(value);
        if (serialized.length > MAX_REPORT_BYTES) {
            const compact = {
                ...value,
                pointer: value.pointer ? {
                    ...value.pointer,
                    elementState: undefined,
                    popups: undefined,
                } : null,
                events: (value.events || []).slice(-6),
            };
            serialized = JSON.stringify(compact);
        }
        if (serialized.length > MAX_REPORT_BYTES) return;
        storage?.setItem?.(STORAGE_KEY, serialized);
    } catch {
        // Diagnostics must never affect the interaction being observed.
    }
}

export function classifyInteractionAnomaly(state = {}) {
    if (state.pointerCaptureStuck) return 'pointer-capture-residual';
    if (state.blocker) return 'hit-blocker';
    // A pointer-events rule on an ancestor can remain in computed style while
    // a captured pointer still completes its normal click path.  Treat that
    // as evidence only when the click was actually lost; otherwise this would
    // report successful taps (for example a prompt-manager minimize button)
    // as broken controls after copy/selection activity.
    const phases = state.phases || {};
    // Custom clickable divs may intentionally stop pointerdown propagation.
    // A completed click still rules out this diagnostic's missing-click path.
    if (phases.clickBubble) return null;
    if (state.issues?.includes('disabled') || state.issues?.includes('inert')) return 'control-disabled';
    if (state.issues?.some(issue => ['pointer-events-none', 'hidden', 'display-none'].includes(issue))) {
        return 'control-not-hittable';
    }
    // Native code-copy runs on pointerup and deliberately stops click bubbling.
    // Its async failures are still collected through error/unhandledrejection.
    if (state.pointerUpAction && phases.upBubble) return null;
    if ((phases.downCapture && !phases.downBubble)
        || (phases.upCapture && !phases.upBubble)
        || (phases.clickCapture && !phases.clickBubble)) return 'propagation-stopped';
    if (state.actionable && phases.upCapture && !phases.clickCapture) return 'click-missing';
    return null;
}

export { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';

function chatRequestTimings(windowRef, since) {
    const entries = [];
    const { performance, location } = windowRef ?? {};
    if (!performance?.getEntriesByName || !location?.origin) return entries;
    for (const [path, operation] of Object.entries(CHAT_REQUESTS)) {
        const resource = performance.getEntriesByName(new URL(path, location.origin).href, 'resource');
        for (let index = Math.max(0, resource.length - 4); index < resource.length; index++) {
            const entry = resource[index];
            if (!Number.isFinite(entry.startTime) || entry.startTime < since || !Number.isFinite(entry.duration)) continue;
            entries.push({
                operation,
                atMs: Math.round(entry.startTime - since),
                durationMs: Math.round(entry.duration),
                ...(Number.isInteger(entry.responseStatus) && entry.responseStatus > 0 ? { status: entry.responseStatus } : {}),
            });
        }
    }
    return entries.sort((a, b) => a.atMs - b.atMs);
}

export class InteractionDiagnostics {
    constructor({
        documentRef = globalThis.document,
        windowRef = globalThis.window,
        navigatorRef = globalThis.navigator,
        storage = globalThis.localStorage,
        eventSource = null, eventTypes = null,
        now = () => Date.now(),
        monotonicNow = () => globalThis.performance?.now?.() ?? Date.now(),
        setTimer = (...args) => globalThis.setTimeout(...args),
        clearTimer = (...args) => globalThis.clearTimeout(...args),
    } = {}) {
        this.document = documentRef;
        this.window = windowRef;
        this.navigator = navigatorRef;
        this.storage = storage;
        // Keep the last page's bounded evidence even if opening the settings
        // after a reload produces another diagnostic. No extra storage writes.
        this.previousPageReport = storageRead(storage);
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.now = now;
        this.monotonicNow = monotonicNow;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.events = [];
        this.clickStates = new WeakMap();
        this.listeners = [];
        this.chatListeners = [];
        this.chatAction = null;
        this.activePointer = null;
        this.lastUserState = null;
        this.lastSelectionAt = -Infinity;
        this.lastClipboardActivityAt = -Infinity;
        this.lastUnconfirmedActivityAt = -Infinity;
        this.analysisTimer = null;
        this.delayTimers = new Map();
        this.started = false;
    }

    start() {
        if (this.started) return true;
        if (!this.document?.addEventListener || !this.window?.addEventListener) return false;
        this.started = true;
        for (const type of ['copy', 'cut', 'paste', 'contextmenu']) {
            this.listen(this.document, type, event => this.onClipboardEvent(event), true);
        }
        this.listen(this.document, 'selectionchange', event => this.onSelectionChange(event), true);
        for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
            this.listen(this.document, type, event => this.onPointerEvent(event, 'capture'), true);
            this.listen(this.document, type, event => this.onPointerEvent(event, 'bubble'), false);
        }
        for (const type of ['gotpointercapture', 'lostpointercapture']) {
            this.listen(this.document, type, event => this.record(type, {
                pointerId: finite(event.pointerId),
                target: describeSafeElement(event.target),
            }), true);
        }
        this.listen(this.window, 'error', event => this.onError(event), true);
        this.listen(this.window, 'unhandledrejection', event => this.onError(event), true);
        for (const [key, stage] of Object.entries(CHAT_ACTION_EVENTS)) {
            const type = this.eventTypes?.[key];
            if (!type || !this.eventSource?.on) continue;
            const handler = (value, _options, dryRun) => {
                if (key === 'CHAT_CHANGED') { this.chatAction = null; return; }
                if (!this.currentChatAction()) return;
                const generationEvent = key === 'GENERATION_STARTED' || key === 'GENERATION_AFTER_COMMANDS';
                if (generationEvent && (dryRun || !CHAT_GENERATION_TYPES.has(value))) return;
                if (key === 'GENERATE_AFTER_DATA' && _options === true) return;
                this.recordChatStage(stage, generationEvent ? value : undefined);
            };
            this.eventSource.on(type, handler);
            this.chatListeners.push([type, handler]);
        }
        return true;
    }

    listen(target, type, handler, capture) {
        target.addEventListener(type, handler, capture);
        this.listeners.push([target, type, handler, capture]);
    }

    record(type, details = {}) {
        this.events.push({ at: this.now(), type, ...details });
        if (this.events.length > EVENT_LIMIT) this.events.splice(0, this.events.length - EVENT_LIMIT);
    }

    onClipboardEvent(event) {
        this.lastClipboardActivityAt = this.monotonicNow();
        this.record(event.type, { target: describeSafeElement(event.target) });
    }

    onSelectionChange() {
        const now = this.monotonicNow();
        if (now - this.lastSelectionAt < 180) return;
        this.lastSelectionAt = now;
        this.lastClipboardActivityAt = now;
        this.record('selectionchange');
    }

    createPointerState(event) {
        const x = finite(event.clientX, Number.NaN);
        const y = finite(event.clientY, Number.NaN);
        return {
            pointerId: finite(event.pointerId),
            pointerType: safeToken(event.pointerType, 16) || 'unknown',
            startedAt: this.monotonicNow(),
            target: describeSafeElement(event.target),
            path: safePath(event),
            hitStack: [],
            point: Number.isFinite(x) && Number.isFinite(y) ? [Math.round(x), Math.round(y)] : undefined,
            actionable: isLikelyControl(event.target),
            pointerUpAction: Boolean(event.target?.closest?.('.code-copy')),
            blocker: detectBlocker(this.document, event),
            issues: [],
            elementState: [],
            popups: [],
            phases: {},
            drawer: nativeDrawerState(event.target),
            // A pointer can disappear without an up/cancel event.
            targetElement: event.target && typeof WeakRef === 'function' ? new WeakRef(event.target) : null,
        };
    }

    inspectPointerState(state) {
        const target = state?.targetElement?.deref();
        if (!state || state.inspected) return;
        state.inspected = true;
        if (target && target.isConnected !== false) {
            const inspected = inspectElementChain(target, this.window);
            state.issues = inspected.issues;
            state.elementState = inspected.chain;
        }
        state.focus = this.document?.activeElement ? describeSafeElement(this.document.activeElement) : null;
        state.hitStack = safeHitStack(this.document, state.point?.[0], state.point?.[1]);
        state.popups = inspectPopups(this.document, this.window);
    }

    matchingState(event, phase) {
        if (!this.activePointer) return null;
        const age = this.monotonicNow() - this.activePointer.startedAt;
        if (age > ERROR_WINDOW_MS) return null;
        if (event.type === 'click') {
            if (phase === 'bubble' && this.clickStates.get(event) === this.activePointer) return this.activePointer;
            if (phase === 'capture' && this.activePointer.phases.clickCapture) return null;
            const target = this.activePointer.targetElement?.deref();
            const clickTarget = event.target;
            // A later click can belong to a different control.
            // A time window alone cannot establish that it is the same tap.
            if (!target || !clickTarget) return null;
            const control = target.closest?.(CONTROL_SELECTOR);
            if (target !== clickTarget && (!control || clickTarget.closest?.(CONTROL_SELECTOR) !== control)) return null;
            if (Number.isFinite(event.pointerId) && event.pointerId > 0 && this.activePointer.pointerId > 0
                && event.pointerId !== this.activePointer.pointerId) return null;
            return this.activePointer;
        }
        const pointerId = finite(event.pointerId);
        return pointerId === this.activePointer.pointerId ? this.activePointer : null;
    }

    currentChatAction() {
        if (this.chatAction && this.monotonicNow() - this.chatAction.lastClickAt > CHAT_ACTION_WINDOW_MS) {
            this.chatAction = null;
        }
        return this.chatAction;
    }

    recordChatClick(target) {
        const control = target?.closest?.(CHAT_ACTION_SELECTOR);
        if (!control) return;
        const stage = control.id === 'option_regenerate' ? 'regenerate-click' : 'edit-confirm-click';
        const now = this.monotonicNow();
        const action = this.currentChatAction();
        if (!action || stage === 'edit-confirm-click') this.chatAction = { startAt: now, lastClickAt: now, stages: [] };
        this.chatAction.lastClickAt = now;
        this.recordChatStage(stage);
    }

    recordChatStage(stage, generationType) {
        const { startAt, stages } = this.chatAction;
        stages.push({ stage, atMs: Math.round(this.monotonicNow() - startAt), ...(generationType ? { generationType } : {}) });
        if (stages.length > CHAT_ACTION_LIMIT) stages.splice(1, 1);
    }

    onPointerEvent(event, phase) {
        if (!this.started) return;
        if (event.type !== 'pointercancel' && Number.isFinite(event.button) && event.button > 0) return;
        if (event.type === 'click' && phase === 'capture') this.recordChatClick(event.target);
        // Programmatic clicks can drive chat actions, but are not user taps.
        if (event.type === 'click' && event.isTrusted === false) return;
        if (event.type === 'pointerdown' && phase === 'capture') {
            if (this.activePointer) this.activePointer.targetElement = null;
            this.activePointer = this.createPointerState(event);
        }
        let state = this.matchingState(event, phase);
        if (!state && event.type === 'click' && phase === 'capture' && event.isTrusted === true
            && (event.detail > 0 || event.pointerType === 'touch' || event.pointerType === 'mouse')) {
            // Capture a standalone click without borrowing another gesture's
            // pointer phases. Ignore synthetic and keyboard-only activations.
            if (this.activePointer) this.activePointer.targetElement = null;
            state = this.activePointer = this.createPointerState(event);
            state.clickOnly = true;
        }
        if (!state) return;
        if (event.type === 'click' && phase === 'capture') this.clickStates.set(event, state);
        const phaseName = event.type === 'pointerdown' ? 'down'
            : event.type === 'pointerup' ? 'up'
                : event.type === 'pointercancel' ? 'cancel' : 'click';
        state.phases[`${phaseName}${phase === 'capture' ? 'Capture' : 'Bubble'}`] = true;
        if (phase === 'bubble' && event.defaultPrevented) state.phases[`${phaseName}DefaultPrevented`] = true;
        this.record(`${event.type}:${phase}`, {
            target: describeSafeElement(event.target),
            defaultPrevented: Boolean(event.defaultPrevented),
        });

        if (event.type === 'pointercancel') {
            state.targetElement = null;
            if (phase === 'bubble') this.activePointer = null;
            return;
        }
        if (event.type === 'pointerup' && phase === 'capture') {
            this.scheduleAnalysis(state);
            this.measureMainThreadDelay(state);
        }
        if (event.type === 'click') {
            this.lastUserState = state;
            if (phase === 'capture') this.scheduleAnalysis(state);
            if (phase === 'bubble') this.measureMainThreadDelay(state);
        }
    }

    measureMainThreadDelay(state) {
        if (state.delayMeasured) return;
        state.delayMeasured = true;
        const scheduledAt = this.monotonicNow();
        const timer = this.setTimer(() => {
            this.delayTimers.delete(state);
            if (!this.started) return;
            const delayMs = Math.round(this.monotonicNow() - scheduledAt);
            if (delayMs >= BUSY_THRESHOLD_MS) {
                this.persistAnomaly('main-thread-busy', state, { delayMs });
            }
        }, 0);
        this.delayTimers.set(state, timer);
    }

    scheduleAnalysis(state) {
        if (this.analysisTimer !== null) this.clearTimer(this.analysisTimer);
        this.analysisTimer = this.setTimer(() => {
            this.analysisTimer = null;
            if (!this.started || this.activePointer !== state) return;
            // Rich DOM inspection is needed only for a suspected failed click,
            // after the input handlers have finished, never on pointerdown.
            if (!state.phases.clickBubble && !(state.pointerUpAction && state.phases.upBubble)
                && (state.actionable || state.blocker
                || (state.phases.downCapture && !state.phases.downBubble)
                || (state.phases.upCapture && !state.phases.upBubble)
                || state.phases.clickCapture)) this.inspectPointerState(state);
            try {
                const target = state.targetElement?.deref();
                if (target?.hasPointerCapture?.(state.pointerId)) state.pointerCaptureStuck = true;
            } catch {
                // Pointer capture support differs across WebKit versions.
            }
            const drawer = state.drawer;
            const panel = drawer?.ref?.deref();
            if (drawer) {
                drawer.ref = null;
                drawer.after = panel?.isConnected !== false ? readDrawerState(panel) : null;
            }
            const kind = classifyInteractionAnomaly(state);
            // Keep only plain metadata for later error correlation. Holding a
            // detached message element can retain an entire previous chat DOM.
            state.targetElement = null;
            if (kind) {
                this.persistAnomaly(kind, state);
                return;
            }
            if (state.phases.clickBubble && drawer?.after && drawer.before === drawer.after) {
                this.persistAnomaly('drawer-unchanged', state);
                return;
            }
            const sinceClipboard = this.monotonicNow() - this.lastClipboardActivityAt;
            if (state.actionable && state.phases.clickBubble
                && sinceClipboard >= 0 && sinceClipboard <= CLIPBOARD_CORRELATION_MS) {
                this.persistAnomaly('unconfirmed', state, { sinceClipboardMs: Math.round(sinceClipboard) });
            }
        }, CLICK_WAIT_MS);
    }

    onError(event) {
        const error = errorDescriptor(event, this.window?.location?.origin);
        this.record(error.type, error);
        if (error.sourceType === 'resource') return;
        const state = this.activePointer && (!this.lastUserState
            || this.activePointer.startedAt >= this.lastUserState.startedAt)
            ? this.activePointer : this.lastUserState;
        const recentPointer = state && this.monotonicNow() - state.startedAt <= ERROR_WINDOW_MS ? state : null;
        const action = error.type === 'unhandledrejection' ? this.currentChatAction() : null;
        if (!recentPointer && !action) return;
        let chatAction;
        if (action) {
            this.recordChatStage('unhandled-rejection');
            chatAction = {
                stages: action.stages.slice(),
                requests: chatRequestTimings(this.window, action.startAt),
            };
        }
        this.persistAnomaly('business-exception', recentPointer, { error, ...(chatAction ? { chatAction } : {}) });
    }

    persistAnomaly(kind, state, extra = {}) {
        const previous = storageRead(this.storage);
        const previousAt = Date.parse(previous?.recordedAt || '');
        if (kind === 'unconfirmed') {
            if (this.lastClipboardActivityAt <= this.lastUnconfirmedActivityAt) return;
            // Normal taps must not erase failure evidence, even after a restart.
            if (previous?.kind && previous.kind !== 'unconfirmed') return;
            this.lastUnconfirmedActivityAt = this.lastClipboardActivityAt;
        }
        if (!extra.chatAction && previous?.kind && previous.kind !== kind
            && Number.isFinite(previousAt) && this.now() - previousAt < 30000
            && (ANOMALY_PRIORITY[previous.kind] || 0) > (ANOMALY_PRIORITY[kind] || 0)) return;
        this.inspectPointerState(state);
        const report = {
            schema: 1,
            pluginVersion: CLIENT_VERSION,
            recordedAt: new Date(this.now()).toISOString(),
            kind,
            environment: Number(this.navigator?.maxTouchPoints || 0) > 0 ? 'touch' : 'desktop',
            pointer: state ? {
                pointerType: state.pointerType,
                clickOnly: Boolean(state.clickOnly),
                target: state.target,
                path: state.path,
                hitStack: state.hitStack,
                point: state.point,
                actionable: state.actionable,
                pointerUpAction: state.pointerUpAction,
                blocker: state.blocker,
                issues: state.issues,
                phases: state.phases,
                pointerCaptureStuck: Boolean(state.pointerCaptureStuck),
                elementState: state.elementState,
                popups: state.popups,
                focus: state.focus,
                ...(state.drawer ? { drawer: { panel: state.drawer.panel, before: state.drawer.before, after: state.drawer.after } } : {}),
            } : null,
            ...extra,
            events: this.events.slice(-PERSISTED_EVENT_LIMIT),
        };
        storageWrite(this.storage, report);
        console.info('[CloudMoon · 云月 · 加速] 交互诊断已保存', {
            kind: report.kind,
            target: report.pointer?.target,
        });
    }

    getReport() {
        return storageRead(this.storage);
    }

    getPreviousReport() {
        const current = this.getReport();
        return this.previousPageReport && this.previousPageReport.recordedAt !== current?.recordedAt
            ? this.previousPageReport : null;
    }

    getSummary() {
        const report = this.getReport();
        if (!report) return '等待异常证据';
        const labels = {
            'hit-blocker': '点击命中遮罩',
            'propagation-stopped': '事件传播中断',
            'click-missing': '未生成 click',
            'control-disabled': '控件被禁用',
            'control-not-hittable': '控件不可命中',
            'drawer-unchanged': '顶栏状态未变化（待确认）',
            'pointer-capture-residual': '指针捕获残留',
            'business-exception': '业务处理异常',
            'main-thread-busy': '主线程繁忙',
            unconfirmed: 'click 已到达，无法确认',
        };
        return `${labels[report.kind] || '无法确认'} · ${report.recordedAt || '已保存'}`;
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        for (const [target, type, handler, capture] of this.listeners) {
            target.removeEventListener?.(type, handler, capture);
        }
        this.listeners = [];
        for (const [type, handler] of this.chatListeners) this.eventSource?.removeListener?.(type, handler);
        this.chatListeners.length = 0;
        this.chatAction = null;
        if (this.analysisTimer !== null) this.clearTimer(this.analysisTimer);
        this.analysisTimer = null;
        for (const timer of this.delayTimers.values()) this.clearTimer(timer);
        this.delayTimers.clear();
        this.activePointer = null;
        this.lastUserState = null;
        this.clickStates = new WeakMap();
    }
}
import { isIosWebKitTouch } from '../utils/device-profile.js';

const REVEAL_DELAYS_MS = Object.freeze([80, 220, 420, 700]);
const KEYBOARD_SHRINK_THRESHOLD = 80;

export function isBelowVisualViewport(element, windowRef = globalThis.window, tolerance = 4) {
    const viewport = windowRef?.visualViewport;
    const rect = element?.getBoundingClientRect?.();
    const viewportTop = Number(viewport?.offsetTop || 0);
    const viewportHeight = Number(viewport?.height || 0);
    const bottom = Number(rect?.bottom);
    if (!Number.isFinite(bottom) || !Number.isFinite(viewportTop)
        || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return false;
    return bottom > viewportTop + viewportHeight - tolerance;
}

export class InputRevealGuard {
    constructor({ documentRef = globalThis.document, windowRef = globalThis.window,
        navigatorRef = globalThis.navigator, matchMediaRef = globalThis.matchMedia, restoreLayout = () => {},
        setTimer = (...args) => globalThis.setTimeout(...args), clearTimer = (...args) => globalThis.clearTimeout(...args) } = {}) {
        Object.assign(this, { document: documentRef, window: windowRef, navigator: navigatorRef,
            matchMedia: matchMediaRef, setTimer, clearTimer, restoreLayout });
        this.timers = new Set();
        this.started = false;
        this.focusGeneration = 0;
        this.focusViewportHeight = null;
        this.keyboardViewport = false;
        this.onFocusIn = this.onFocusIn.bind(this);
        this.onFocusOut = this.onFocusOut.bind(this);
        this.onViewportChange = this.onViewportChange.bind(this);
    }

    start() {
        if (this.started) return true;
        if (!this.document?.body || !this.window?.visualViewport || !isIosWebKitTouch({
            navigatorRef: this.navigator, matchMediaRef: this.matchMedia,
        })) return false;
        this.started = true;
        this.document.body.classList?.add('cla-ios-composer');
        this.document.addEventListener('focusin', this.onFocusIn, true);
        this.document.addEventListener('focusout', this.onFocusOut, true);
        this.window.visualViewport.addEventListener('resize', this.onViewportChange);
        return true;
    }

    getTextarea() { return this.document.querySelector?.('#send_textarea'); }
    hasChatFocus(textarea = this.getTextarea()) { return Boolean(this.started && textarea && this.document.activeElement === textarea); }

    // The reader fits #sheld to visualViewport on the next frame. Scrolling
    // its ancestors before that update makes Safari pan the whole page.
    readerFitsViewport() {
        return this.document.body?.matches?.('[data-fq-enabled][data-fq-mode="immersive"][data-fq-composing]');
    }

    onFocusIn(event) {
        const textarea = this.getTextarea();
        if (event?.target !== textarea) return;
        this.cancelChecks();
        const generation = ++this.focusGeneration;
        this.revealed = false;
        if (this.readerFitsViewport()) return;
        this.focusViewportHeight = this.window.visualViewport.height;
        this.keyboardViewport = isBelowVisualViewport(textarea, this.window);
        for (const delay of REVEAL_DELAYS_MS) {
            const timer = this.setTimer(() => {
                this.timers.delete(timer);
                if (generation === this.focusGeneration) this.revealIfNeeded();
            }, delay);
            this.timers.add(timer);
        }
    }

    onFocusOut(event) {
        if (event?.target !== this.getTextarea()) return;
        this.focusGeneration += 1;
        this.cancelChecks();
        this.focusViewportHeight = null;
        this.keyboardViewport = false;
    }

    onViewportChange() {
        const height = this.window.visualViewport.height;
        // Only a substantial reduction from the focused viewport can indicate
        // keyboard cover. Address-bar changes and viewport panning do not qualify.
        if (Number.isFinite(this.focusViewportHeight) && height > this.focusViewportHeight - KEYBOARD_SHRINK_THRESHOLD) return;
        this.keyboardViewport = true;
        this.revealIfNeeded();
    }

    revealIfNeeded() {
        const textarea = this.getTextarea();
        if (!this.hasChatFocus(textarea) || this.revealed || this.readerFitsViewport()) return false;
        const height = this.window.visualViewport.height;
        if (Number.isFinite(this.focusViewportHeight) && height <= this.focusViewportHeight - KEYBOARD_SHRINK_THRESHOLD) this.keyboardViewport = true;
        if (!this.keyboardViewport || !isBelowVisualViewport(textarea, this.window) || typeof textarea.scrollIntoView !== 'function') return false;
        try {
            textarea.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
            this.revealed = true;
            this.cancelChecks();
            return true;
        } catch { return false; }
    }

    cancelChecks() {
        for (const timer of this.timers) this.clearTimer(timer);
        this.timers.clear();
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.focusGeneration += 1;
        this.cancelChecks();
        this.document.body?.classList?.remove('cla-ios-composer');
        this.document.removeEventListener('focusin', this.onFocusIn, true);
        this.document.removeEventListener('focusout', this.onFocusOut, true);
        this.window.visualViewport?.removeEventListener?.('resize', this.onViewportChange);
        this.focusViewportHeight = null;
        this.keyboardViewport = false;
        this.restoreLayout(this.document);
    }
}
