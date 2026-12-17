import { blocked, canFollow } from '../client-core.js';

function getRenderedChatTail(chatElement, expectedLastId) {
    if (!chatElement || !Number.isInteger(expectedLastId) || expectedLastId < 0) return null;
    let lastMessage = chatElement.lastElementChild;
    while (lastMessage && !lastMessage.matches('.mes[mesid]')) lastMessage = lastMessage.previousElementSibling;
    return Number(lastMessage?.getAttribute?.('mesid')) === expectedLastId ? lastMessage : null;
}

export function hasRenderedChatTail(chatElement, expectedLastId) {
    return Boolean(getRenderedChatTail(chatElement, expectedLastId));
}

// One owner for both settling windows. The host supplies live chat identity
// and native callbacks. User input and teardown invalidate both paths.
export class ChatPositioning {
    constructor(host) {
        this.host = host;
        this.bottomSettleTimers = new Set();
        this.bottomSettleCleanup = null;
        this.historyAnchor = null;
        this.historyAnchorFrame = null;
        this.historyAnchorTimers = new Set();
    }

    cancel() {
        this.cancelInitialBottom();
        this.cancelHistoryAnchor();
    }

    captureHistoryAnchor() {
        if (blocked(this.host.scrollActivity)) { this.cancelHistoryAnchor(); return; }
        this.cancelInitialBottom();
        this.cancelHistoryAnchor();
        const chatElement = this.host.chatElement;
        const anchor = chatElement?.querySelector?.('.mes[mesid]');
        const top = Number(anchor?.getBoundingClientRect?.().top);
        const chatId = this.host.getCurrentChatId?.();
        if (!chatElement || !Number.isFinite(top) || chatId == null) return;
        this.historyAnchor = {
            anchor,
            chatElement,
            chatKey: String(chatId),
            top,
        };
    }

    restoreHistoryAnchor() {
        const state = this.historyAnchor;
        if (!state || !this.host.started || blocked(this.host.scrollActivity)
            || this.host.chatElement !== state.chatElement || state.anchor?.isConnected === false) {
            this.cancelHistoryAnchor();
            return;
        }
        const chatId = this.host.getCurrentChatId?.();
        if (chatId == null || String(chatId) !== state.chatKey) {
            this.cancelHistoryAnchor();
            return;
        }
        const currentTop = Number(state.anchor?.getBoundingClientRect?.().top);
        if (!Number.isFinite(currentTop)) {
            this.cancelHistoryAnchor();
            return;
        }
        const delta = currentTop - state.top;
        if (Math.abs(delta) <= 0.5) return;
        const currentScrollTop = Number(state.chatElement.scrollTop || 0);
        state.chatElement.scrollTop = Math.max(0, currentScrollTop + delta);
    }

    settleHistoryAnchor() {
        if (!this.historyAnchor || blocked(this.host.scrollActivity) || this.historyAnchorTimers.size) return;
        this.restoreHistoryAnchor();
        if (!this.historyAnchor) return;
        this.historyAnchorFrame = requestAnimationFrame(() => {
            this.historyAnchorFrame = null;
            this.restoreHistoryAnchor();
        });
        const schedule = (callback, delay) => {
            const timer = setTimeout(() => {
                this.historyAnchorTimers.delete(timer);
                callback();
            }, delay);
            this.historyAnchorTimers.add(timer);
        };
        // SillyTavern starts its media watcher after debounce_timeout.short
        // (200ms), then accepts loads for another 1000ms. Keep the DOM message
        // anchor stable across that exact upstream window, then release it.
        for (const delay of [80, 240, 600, 1100, 1280]) schedule(() => this.restoreHistoryAnchor(), delay);
        schedule(() => this.cancelHistoryAnchor(), 1400);
    }

    cancelHistoryAnchor() {
        if (this.historyAnchorFrame !== null) cancelAnimationFrame(this.historyAnchorFrame);
        this.historyAnchorFrame = null;
        for (const timer of this.historyAnchorTimers) clearTimeout(timer);
        this.historyAnchorTimers.clear();
        this.historyAnchor = null;
    }

    cancelInitialBottom() {
        for (const timer of this.bottomSettleTimers) clearTimeout(timer);
        this.bottomSettleTimers.clear();
        const cleanup = this.bottomSettleCleanup;
        this.bottomSettleCleanup = null;
        cleanup?.();
    }

    settleInitialBottom() {
        this.cancelInitialBottom();
        const chatElement = this.host.chatElement;
        if (!chatElement || !this.host.started || this.host.getCurrentChatId?.() == null || !canFollow(this.host)) return;

        const expectedLastId = this.host.chat.length - 1;
        const cancelByUser = () => this.cancelInitialBottom();
        const cancelEvents = ['touchstart', 'pointerdown', 'wheel', 'click', 'keydown'];
        let cleanupLayout;
        let active = true;
        for (const type of cancelEvents) chatElement.addEventListener(type, cancelByUser, { passive: true, once: true });
        this.bottomSettleCleanup = () => {
            active = false;
            for (const type of cancelEvents) chatElement.removeEventListener(type, cancelByUser);
            cleanupLayout?.();
        };

        const schedule = (callback, delay) => {
            const timer = setTimeout(() => {
                this.bottomSettleTimers.delete(timer);
                callback();
            }, delay);
            this.bottomSettleTimers.add(timer);
        };
        let swipeTail = null;
        const snapToBottom = () => {
            if (!active || !this.host.started || this.host.chatElement !== chatElement) return;
            if (this.host.chat.length - 1 !== expectedLastId || !canFollow(this.host)) { this.cancelInitialBottom(); return; }
            const tail = getRenderedChatTail(chatElement, expectedLastId);
            if (!tail) return;
            if (swipeTail !== tail) {
                this.host.refreshSwipeButtons?.(true, false);
                swipeTail = tail;
            }
            // Keep the settling frame fully owned here so a queued native rAF cannot
            // fire after MORE_MESSAGES_LOADED has cancelled the initial auto-scroll.
            if (this.host.scrollToBottom) this.host.scrollToBottom({ waitForFrame: false });
            else chatElement.scrollTo?.(0, chatElement.scrollHeight);
            cleanupLayout ??= this.host.observeEntryLayout?.(chatElement, expectedLastId, this.host);
        };

        for (const delay of [0, 80, 220, 500, 900]) schedule(snapToBottom, delay);
        schedule(() => this.cancelInitialBottom(), this.host.observeEntryLayout ? 3000 : 1100);
    }
}
