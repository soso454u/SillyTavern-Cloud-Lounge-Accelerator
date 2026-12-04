const POPUP_SELECTOR = '.TH-popup';
const MARKER = 'data-cloudmoon-choice-hidden';
const SETTLE_MS = 900;

// A transparent TH modal can still receive pointer input. Only release an
// entirely transparent container after it has settled, preserving its DOM
// and the owner's close/focus lifecycle.
export class TavernHelperChoiceGuard {
    constructor(windowRef = globalThis.window) {
        this.window = windowRef;
        this.records = new Map();
        this.started = false;
        this.onTransition = event => {
            if (event.target !== event.currentTarget) return;
            const record = this.records.get(event.currentTarget);
            if (!record) return;
            this.restore(record);
            this.check(record);
        };
    }

    start() {
        if (this.started) return true;
        const document = this.window?.document;
        if (!document?.body || !this.window.MutationObserver) return false;
        this.started = true;
        this.style = document.createElement('style');
        this.style.textContent = `.TH-popup[${MARKER}="true"], .TH-popup[${MARKER}="true"] * { pointer-events: none !important; }`;
        (document.head || document.body).append(this.style);
        for (const popup of document.querySelectorAll(POPUP_SELECTOR)) this.track(popup);
        this.bodyObserver = new this.window.MutationObserver(records => {
            for (const mutation of records) for (const node of mutation.addedNodes) {
                if (node.matches?.(POPUP_SELECTOR)) this.track(node);
                for (const popup of node.querySelectorAll?.(POPUP_SELECTOR) || []) this.track(popup);
            }
            for (const record of this.records.values()) {
                if (!record.popup.isConnected) this.release(record);
            }
        });
        this.bodyObserver.observe(document.body, { childList: true });
        return true;
    }

    track(popup) {
        if (this.records.has(popup) || popup.hasAttribute(MARKER)) return;
        const record = { popup, timer: null, marked: false };
        record.observer = new this.window.MutationObserver(() => this.check(record));
        record.observer.observe(popup, { attributes: true, attributeFilter: ['class', 'style', 'aria-hidden'] });
        for (const name of ['transitionrun', 'transitionend', 'animationstart', 'animationend']) {
            popup.addEventListener(name, this.onTransition);
        }
        this.records.set(popup, record);
        this.check(record);
    }

    isTransparent(popup) {
        if (!popup.isConnected || !popup.matches(POPUP_SELECTOR)
            || !popup.querySelector('[role="dialog"][aria-modal="true"]')) return false;
        const style = this.window.getComputedStyle(popup);
        if (style.display === 'none' || Number.parseFloat(style.opacity) !== 0) return false;
        // Pending transitions/animations can be a normal delayed opening.
        return !(popup.getAnimations?.({ subtree: true }) || []).some(animation =>
            animation.playState === 'running' || animation.playState === 'pending');
    }

    check(record) {
        if (record.timer !== null) this.window.clearTimeout(record.timer);
        record.timer = null;
        if (!this.isTransparent(record.popup)) {
            this.restore(record);
            return;
        }
        if (record.marked) return;
        record.timer = this.window.setTimeout(() => {
            record.timer = null;
            if (!this.started || !this.isTransparent(record.popup)) return;
            record.popup.setAttribute(MARKER, 'true');
            record.marked = true;
        }, SETTLE_MS);
    }

    restore(record) {
        if (record.marked && record.popup.getAttribute(MARKER) === 'true') record.popup.removeAttribute(MARKER);
        record.marked = false;
    }

    release(record) {
        record.observer.disconnect();
        if (record.timer !== null) this.window.clearTimeout(record.timer);
        for (const name of ['transitionrun', 'transitionend', 'animationstart', 'animationend']) {
            record.popup.removeEventListener(name, this.onTransition);
        }
        this.restore(record);
        this.records.delete(record.popup);
    }

    stop() {
        this.started = false;
        this.bodyObserver?.disconnect();
        this.bodyObserver = null;
        for (const record of this.records.values()) this.release(record);
        this.style?.remove();
        this.style = null;
    }

    destroy() {
        this.stop();
    }
}
