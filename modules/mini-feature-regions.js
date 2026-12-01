// One lightweight entrance for native history and secret popups. Heavy tools
// and their native API imports exist only after their region is first opened.
// No subtree observer on body, polling, scroll listener or duplicate scheduler.
export class MiniFeatureRegions {
    constructor({ documentRef = globalThis.document } = {}) {
        this.document = documentRef;
        this.active = { chatHistoryBatch: false, secretKeyBatch: false };
        this.onVisibility = () => this.refresh(true);
        this.onMutations = records => {
            if (records.some(record => record.type === 'attributes'
                || [...record.removedNodes].some(node => node === this.history || node.contains?.(this.history) || node.contains?.(this.secret))
                || [...record.addedNodes].some(node => node.matches?.('.popup, .secretKeyManager, #shadow_select_chat_popup')))) this.refresh(true);
        };
    }

    configure(settings) {
        this.settings = settings;
        if (settings.chatHistoryBatch === false && settings.secretKeyBatch === false) { this.stop(); return; }
        if (!this.started) {
            this.started = true;
            this.document.addEventListener('visibilitychange', this.onVisibility);
        }
        this.refresh(false);
    }

    visible(root) {
        if (!root?.isConnected || this.document.hidden) return false;
        for (let node = root; node && node !== this.document.documentElement; node = node.parentElement) {
            if (node.hidden || node.style?.display === 'none' || node.classList?.contains('closedDrawer')) return false;
            const style = this.document.defaultView.getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
    }

    refresh(notify) {
        if (!this.started) return;
        this.observer?.disconnect();
        this.history = this.secret = null;
        const next = { chatHistoryBatch: false, secretKeyBatch: false };
        if (!this.document.hidden) {
            if (this.settings.chatHistoryBatch !== false) {
                this.history = this.document.getElementById('shadow_select_chat_popup') || this.document.getElementById('select_chat_popup');
                next.chatHistoryBatch = this.visible(this.history);
            }
            if (this.settings.secretKeyBatch !== false) {
                this.secret = this.document.querySelector('.secretKeyManager');
                next.secretKeyBatch = this.visible(this.secret);
            }
            const Observer = this.document.defaultView.MutationObserver;
            this.observer ??= new Observer(this.onMutations);
            this.observer.observe(this.document.body, { childList: true });
            for (const root of [this.history, this.secret]) {
                for (let node = root; node && node !== this.document.body; node = node.parentElement) {
                    this.observer.observe(node, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open'], childList: true });
                }
            }
        }
        const changed = Object.keys(next).some(key => next[key] !== this.active[key]);
        this.active = next;
        if (changed && notify) this.onChange?.();
    }

    allows(key) { return this.active[key] ?? true; }

    getDiagnostics() {
        return { ...this.active, visibilityListener: Boolean(this.started), observer: Boolean(this.started && !this.document.hidden) };
    }

    stop() {
        this.started = false;
        this.observer?.disconnect();
        this.observer = this.history = this.secret = null;
        this.document.removeEventListener('visibilitychange', this.onVisibility);
        this.active = { chatHistoryBatch: false, secretKeyBatch: false };
    }
}
