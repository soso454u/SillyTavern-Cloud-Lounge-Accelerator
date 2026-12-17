import {
    CHAT_PAGE_SIZE,
    normalizeChatPageSize,
} from '../client-core.js';
import { ChatPositioning } from './chat-positioning.js';
import { installSwipeGuard } from './chat-swipe-guard.js';
import { applyPageLimit, restorePageLimit } from './chat-pagination.js';
export { hasRenderedChatTail } from './chat-positioning.js';

const CODE_SELECTOR = '.mes pre code';
const LOG_PREFIX = '[CloudMoon · 云月 · 加速]';
const MAX_HIGHLIGHT_CHARS = 20000;

function isRecentCode(element) {
    const message = element.closest('.mes');
    if (!message) return false;
    let newer = 0;
    for (let sibling = message.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        if (sibling.matches('.mes') && ++newer === 3) return false;
    }
    return true;
}

export class ChatOptimizer {
    constructor({
        eventSource,
        eventTypes,
        chat = [],
        isGenerating = () => false,
        getCurrentChatId = () => true,
        getFollow, scheduler,
        saveSettings,
        scrollToBottom = null,
        refreshSwipeButtons = null,
        onStatus = null,
        importChatApi = () => import('../../../../../script.js'),
    }) {
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.chat = chat;
        this.isGenerating = isGenerating;
        this.getCurrentChatId = getCurrentChatId;
        this.getFollow = getFollow;
        this.scheduler = scheduler;
        this.saveSettings = saveSettings;
        this.scrollToBottom = scrollToBottom;
        this.refreshSwipeButtons = refreshSwipeButtons;
        this.onStatus = onStatus;
        this.importChatApi = importChatApi;
        this.started = false;
        this.powerUser = null;
        this.originalTruncation = null;
        this.chatElement = null;
        this.domObserver = null;
        this.eventHandlers = [];
        this.highlightLibrary = null;
        this.originalHighlight = null;
        this.originalHighlights = new Map();
        this.highlightWrappers = new Map();
        this.queuedHighlights = new WeakSet();
        this.highlightJobs = null;
        this.deferredHighlights = new Map();
        this.observedHighlights = new Set();
        this.codeObservationStarted = false;
        this.highlightPointerId = null;
        this.highlightObserver = null;
        this.position = new ChatPositioning(this);
        this.chatPageSize = CHAT_PAGE_SIZE;
        this.generation = 0;
        this.activeChatKey = null;
        this.entryFirstMessage = null;
    }

    async start({ legacyTruncation = null, chatPageSize = this.chatPageSize } = {}) {
        this.setPageSize(chatPageSize);
        if (this.started) return;
        this.started = true;
        const generation = ++this.generation;
        try {
            const module = await import('../../../../power-user.js');
            if (!this.started || generation !== this.generation) return;
            this.powerUser = module.power_user;
            this.originalTruncation = applyPageLimit(this.powerUser, this.chatPageSize, legacyTruncation, this.saveSettings);
        } catch (error) {
            console.debug(LOG_PREFIX, '官方聊天截断接口不可用', error);
        }
        if (!this.started || generation !== this.generation) return;
        this.bind(this.eventTypes.CHAT_CHANGED, () => this.handleChatChanged());
        this.bind(this.eventTypes.MORE_MESSAGES_LOADED, () => this.handleMoreMessagesLoaded());
        this.bind(this.eventTypes.GENERATION_STARTED, (_type, _options, dryRun) => { if (!dryRun) this.position.cancelInitialBottom(); });
        this.refreshChatBindings();
        this.installHistoryAnchorGuard();
        this.releaseSwipe = installSwipeGuard();
        await this.installHighlighter(generation);
    }

    startCodeObservation() {
        if (!this.started || this.codeObservationStarted) return;
        this.codeObservationStarted = true;
        this.scrollActivity?.start(this.chatElement);
        this.generationCode?.start();
        this.refreshChatBindings(true);
        this.onStatus?.('chat', '自动');
    }

    bind(name, handler) {
        if (!name) return;
        this.eventSource.on(name, handler);
        this.eventHandlers.push([name, handler]);
    }

    setPageSize(value) {
        this.chatPageSize = normalizeChatPageSize(value);
        if (this.powerUser && this.started) this.powerUser.chat_truncation = this.chatPageSize;
        return this.chatPageSize;
    }

    refreshChatBindings(rescan = false) {
        const chatElement = document.querySelector('#chat');
        if (this.chatElement !== chatElement) {
            this.pauseCodeScanning();
            this.chatElement = chatElement;
            this.scrollActivity?.bind(chatElement);
            rescan = true;
        }
        if (!rescan || !this.chatElement || !this.codeObservationStarted || !this.originalHighlight) return;
        this.domObserver ??= new MutationObserver(records => this.collectAddedCode(records));
        this.resumeCodeObservation();
        this.queueCodeScan(true);
    }

    attachReadyTools({ scrollActivity, generationCode, scanner, observeEntryLayout }) {
        Object.assign(this, { scrollActivity, generationCode, scanner, observeEntryLayout });
    }

    collectAddedCode(records) {
        if (this.scanner.collect(records)) this.releaseDetachedCode();
        this.queueCodeScan();
    }

    releaseDetachedCode() {
        this.scanner.releaseDetached(this.chatElement);
        for (const element of this.observedHighlights) {
            if (this.chatElement?.contains(element)) continue;
            this.highlightObserver?.unobserve(element);
            this.observedHighlights.delete(element);
        }
        for (const element of this.deferredHighlights.keys()) {
            if (!this.chatElement?.contains(element)) this.deferredHighlights.delete(element);
        }
    }

    pauseCodeScanning() {
        this.generationCode?.reset();
        this.domObserver?.disconnect();
        this.highlightJobs?.abort();
        this.highlightJobs = null;
        this.queuedHighlights = new WeakSet();
        this.highlightObserver?.disconnect();
        this.highlightObserver = null;
        this.observedHighlights.clear();
        this.deferredHighlights.clear();
        this.scanner?.reset();
    }

    resumeCodeObservation() {
        if (this.chatElement && this.started && !this.generationCode?.paused) {
            this.domObserver?.observe(this.chatElement, { childList: true, subtree: true });
        }
    }

    deferHighlight(element, force = false) {
        this.deferredHighlights.set(element, force || this.deferredHighlights.get(element) === true);
    }

    highlightBlocked() {
        return document.hidden || this.scrollActivity?.active || this.highlightPointerId !== null || this.hasActiveChatSelection();
    }

    flushHighlights(deadline) {
        for (const [element, force] of this.deferredHighlights) {
            if (performance.now() >= deadline) return false;
            this.deferredHighlights.delete(element);
            if (this.chatElement?.contains(element)) this.queueHighlight(element, force);
        }
        return true;
    }

    queueCodeScan(scanAll = false) {
        if (this.codeObservationStarted) this.scanner.schedule(this, scanAll);
    }

    handleChatChanged() {
        if (this.powerUser) this.powerUser.chat_truncation = this.chatPageSize;
        const chatId = this.getCurrentChatId?.();
        const nextChatKey = chatId == null ? null : String(chatId);
        // Native reloads and card replacement can reuse the same chat ID.
        if (nextChatKey === null) {
            this.pauseCodeScanning();
            this.refreshChatBindings(true);
            this.activeChatKey = null;
            this.entryFirstMessage = null;
            this.scrollActivity?.reset();
            this.position.cancel();
            return;
        }
        // Distinguish an actual rebuild of the same chat from metadata-only
        // events. Pagination records its new first message separately.
        const root = globalThis.document ? document.querySelector('#chat') : this.chatElement;
        const first = root?.querySelector?.('.mes[mesid]');
        const previous = this.entryFirstMessage?.deref();
        const rebuilt = Boolean(first && this.entryFirstMessage && first !== previous
            && (!previous || previous.isConnected === false || !this.chatElement?.contains?.(previous)));
        if (nextChatKey === this.activeChatKey && root === this.chatElement && !rebuilt) return;
        if (root === this.chatElement) this.pauseCodeScanning();
        this.refreshChatBindings(true);
        this.entryFirstMessage = first && typeof WeakRef === 'function' ? new WeakRef(first) : null;

        this.position.cancelHistoryAnchor();
        this.scrollActivity?.reset();
        this.activeChatKey = nextChatKey;
        this.position.settleInitialBottom();
    }

    handleMoreMessagesLoaded() {
        const chatId = this.getCurrentChatId?.();
        this.activeChatKey = chatId == null ? null : String(chatId);
        const first = this.chatElement?.querySelector?.('.mes[mesid]');
        this.entryFirstMessage = first && typeof WeakRef === 'function' ? new WeakRef(first) : null;
        this.position.cancelInitialBottom();
        this.position.settleHistoryAnchor();
    }

    installHistoryAnchorGuard() {
        this.onHistoryPointerDown = event => {
            if (event.target?.closest?.('#chat') && event.button <= 0 && event.isPrimary !== false) {
                this.highlightPointerId = event.pointerId;
            }
            if (event.target?.closest?.('#show_more_messages')) {
                this.position.captureHistoryAnchor();
                return;
            }
            this.position.cancelHistoryAnchor();
        };
        this.onHistoryClick = event => {
            if (event.target?.closest?.('#show_more_messages')) {
                if (!this.position.historyAnchor) this.position.captureHistoryAnchor();
                return;
            }
            this.position.cancelHistoryAnchor();
        };
        this.onHistoryUserInput = () => this.position.cancelHistoryAnchor();
        this.onCodePointerEnd = event => {
            if (this.highlightPointerId === null || event.pointerId !== this.highlightPointerId) return;
            this.highlightPointerId = null;
            this.queueCodeScan();
        };
        this.onCodeSelectionChange = () => this.queueCodeScan();
        this.onCodeVisibilityChange = () => {
            this.highlightPointerId = null;
            if (!document.hidden) this.queueCodeScan();
        };
        document.addEventListener('pointerdown', this.onHistoryPointerDown, true);
        document.addEventListener('click', this.onHistoryClick, true);
        document.addEventListener('wheel', this.onHistoryUserInput, { passive: true, capture: true });
        document.addEventListener('keydown', this.onHistoryUserInput, true);
        document.addEventListener('pointerup', this.onCodePointerEnd, true);
        document.addEventListener('pointercancel', this.onCodePointerEnd, true);
        document.addEventListener('selectionchange', this.onCodeSelectionChange);
        document.addEventListener('visibilitychange', this.onCodeVisibilityChange);
    }

    async installHighlighter(generation = this.generation) {
        try {
            const library = await import('../../../../../lib.js');
            if (!this.started || generation !== this.generation) return;
            const hljs = library.hljs;
            if (!hljs || this.highlightWrappers.size > 0) return;
            const originalHighlight = typeof hljs.highlightElement === 'function'
                ? hljs.highlightElement
                : hljs.highlightBlock;
            if (typeof originalHighlight !== 'function') return;
            this.highlightLibrary = hljs;
            this.originalHighlight = originalHighlight;
            for (const name of ['highlightElement', 'highlightBlock']) {
                const original = hljs[name];
                if (typeof original !== 'function') continue;
                const wrapper = element => {
                    if (!(element instanceof Element) || !element.closest('#chat') || !this.started) {
                        return original.call(hljs, element);
                    }
                    if (!this.isGenerating?.() && !element.dataset.claHighlighted
                        && !this.queuedHighlights.has(element) && !this.observedHighlights.has(element)) {
                        this.deferHighlight(element);
                        this.queueCodeScan();
                    }
                    return undefined;
                };
                this.originalHighlights.set(name, original);
                this.highlightWrappers.set(name, wrapper);
                hljs[name] = wrapper;
            }
            if (typeof hljs.highlightAll === 'function') {
                const original = hljs.highlightAll;
                const wrapper = (...args) => {
                    if (!this.started) return original.apply(hljs, args);
                    if (this.isGenerating?.()) return undefined;
                    const temporaryMarks = [];
                    this.chatElement?.querySelectorAll(CODE_SELECTOR).forEach(element => {
                        this.queueHighlight(element);
                        if (!element.hasAttribute('data-highlighted')) {
                            element.dataset.highlighted = 'yes';
                            temporaryMarks.push(element);
                        }
                    });
                    try {
                        return original.apply(hljs, args);
                    } finally {
                        temporaryMarks.forEach(element => {
                            if (element.dataset.claHighlighted !== '1') delete element.dataset.highlighted;
                        });
                    }
                };
                this.originalHighlights.set('highlightAll', original);
                this.highlightWrappers.set('highlightAll', wrapper);
                hljs.highlightAll = wrapper;
            }
        } catch (error) {
            console.debug(LOG_PREFIX, '代码延迟高亮不可用', error);
        }
    }

    queueHighlight(element, force = false) {
        if (!this.started || element.dataset.claHighlighted === '1' || !this.originalHighlight
            || this.queuedHighlights.has(element)) return;
        // Streaming can replace these nodes on the next chunk. Rediscover
        // only the surviving markup once generation has finished.
        if (this.isGenerating?.()) return;
        if (this.highlightBlocked()) {
            this.deferHighlight(element, force);
            return;
        }
        this.deferredHighlights.delete(element);
        if (this.observedHighlights.has(element) && !force) return;
        const recent = isRecentCode(element);
        if (!force && !recent && typeof IntersectionObserver === 'function') {
            this.highlightObserver ??= new IntersectionObserver((entries, observer) => {
                if (this.highlightObserver !== observer) return;
                for (const { target, isIntersecting } of entries) {
                    if (!isIntersecting || !this.observedHighlights.delete(target)) continue;
                    observer.unobserve(target);
                    if (!this.chatElement?.contains(target)) continue;
                    if (this.generationCode?.paused || this.isGenerating?.()) this.deferHighlight(target, true);
                    else this.queueHighlight(target, true);
                }
            }, { root: this.chatElement, rootMargin: '180px 0px' });
            this.observedHighlights.add(element);
            this.highlightObserver.observe(element);
            return;
        }
        if (this.observedHighlights.delete(element)) this.highlightObserver?.unobserve(element);
        const queued = this.queuedHighlights;
        queued.add(element);
        this.highlightJobs ??= new AbortController();
        const { signal } = this.highlightJobs;
        void this.scheduler.schedule(async () => {
            if (signal.aborted) return;
            if (!element.isConnected || !this.chatElement?.contains(element) || element.dataset.claHighlighted === '1') return;
            if (this.generationCode?.paused || this.isGenerating?.()) {
                this.deferHighlight(element, force);
                return;
            }
            if (this.highlightBlocked()) {
                this.deferHighlight(element, true);
                return;
            }
            if (!element.hasAttribute('data-highlighted')) {
                const text = element.textContent || '';
                if (text.length > MAX_HIGHLIGHT_CHARS || isHeavyHtmlCodeText({ text })) {
                    element.dataset.claHighlighted = '1';
                    element.dataset.claHeavyHtml = '1';
                    element.dataset.highlighted = 'yes';
                    return;
                }
                const copyButtons = element.querySelectorAll('.code-copy');
                try {
                    this.originalHighlight.call(this.highlightLibrary, element);
                } finally {
                    // highlight.js replaces innerHTML. Restore the same native
                    // button nodes and handlers instead of recreating them.
                    for (const button of copyButtons) {
                        if (!element.contains(button)) element.appendChild(button);
                    }
                }
            }
            element.dataset.claHighlighted = '1';
            const pre = element.closest('pre');
            if (pre && !element.querySelector('.code-copy')) {
                const api = await this.importChatApi();
                if (signal.aborted || !this.chatElement?.contains(element) || this.isGenerating?.()) return;
                // The native helper highlights and adds buttons to every block
                // it receives. Scope it to this one pre; never remove or replace
                // sibling copy buttons that may currently have focus/capture.
                if (!element.querySelector('.code-copy')) api.addCopyToCodeBlocks?.(pre);
            }
        }, { priority: force || recent ? 1 : 3, signal }).catch(error => {
            if (error?.name !== 'AbortError') console.debug(LOG_PREFIX, '延迟高亮失败', error);
        }).finally(() => queued.delete(element));
    }

    hasActiveChatSelection() {
        const selection = document.getSelection?.();
        return Boolean(selection && !selection.isCollapsed && this.chatElement?.contains?.(selection.anchorNode));
    }

    async stop() {
        if (!this.started) return;
        this.started = false;
        this.scrollActivity?.stop();
        this.codeObservationStarted = false;
        this.generation += 1;
        this.position.cancel();
        this.activeChatKey = null;
        this.entryFirstMessage = null;
        const chatElement = this.chatElement;
        for (const [name, handler] of this.eventHandlers) this.eventSource.removeListener(name, handler);
        this.eventHandlers = [];
        this.chatElement = null;
        this.domObserver?.disconnect();
        this.domObserver = null;
        this.pauseCodeScanning();
        if (this.highlightLibrary) {
            for (const [name, wrapper] of this.highlightWrappers) {
                if (this.highlightLibrary[name] === wrapper) this.highlightLibrary[name] = this.originalHighlights.get(name);
            }
        }
        this.highlightLibrary = null;
        this.originalHighlight = null;
        this.originalHighlights.clear();
        this.highlightWrappers.clear();
        this.highlightPointerId = null;
        chatElement?.querySelectorAll('[data-cla-heavy-html]').forEach(element => {
            delete element.dataset.claHighlighted;
            delete element.dataset.claHeavyHtml;
            delete element.dataset.highlighted;
        });
        this.releaseSwipe?.();
        this.releaseSwipe = null;
        document.removeEventListener('pointerdown', this.onHistoryPointerDown, true);
        document.removeEventListener('click', this.onHistoryClick, true);
        document.removeEventListener('wheel', this.onHistoryUserInput, true);
        document.removeEventListener('keydown', this.onHistoryUserInput, true);
        document.removeEventListener('pointerup', this.onCodePointerEnd, true);
        document.removeEventListener('pointercancel', this.onCodePointerEnd, true);
        document.removeEventListener('selectionchange', this.onCodeSelectionChange);
        document.removeEventListener('visibilitychange', this.onCodeVisibilityChange);
        restorePageLimit(this.powerUser, this.originalTruncation, this.saveSettings);
        this.powerUser = null;
        this.originalTruncation = null;
    }

}

export function isHeavyHtmlCodeText({ text = '' } = {}) {
    if (typeof text !== 'string') return false;
    return /<(?:!doctype\s+html|html)\b/i.test(text)
        && (text.length >= 2500 || /<(?:style|script|head)\b/i.test(text));
}
