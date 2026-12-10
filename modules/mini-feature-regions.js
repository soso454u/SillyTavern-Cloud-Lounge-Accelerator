// One lightweight entrance for native history, secret and regex regions. Heavy tools
// and their native API imports exist only after their region is first opened.
// No subtree observer on body, polling, scroll listener or duplicate scheduler.
export class MiniFeatureRegions {
    constructor({ documentRef = globalThis.document } = {}) {
        this.document = documentRef;
        this.active = { chatHistoryBatch: false, secretKeyBatch: false, regexUiAdapter: false };
        this.onVisibility = () => this.refresh(true);
        this.onMutations = records => {
            if (records.some(record => record.type === 'attributes'
                || [...record.removedNodes].some(node => node === this.history || node === this.secret || node.contains?.(this.history) || node.contains?.(this.secret) || node === this.regex || node.contains?.(this.regex))
                || this.regexParents?.includes(record.target)
                || [...record.addedNodes].some(node => node.matches?.('.popup, .secretKeyManager, #shadow_select_chat_popup, #regex_container, #extensions_settings, #extensions_settings2')))) this.refresh(true, records.some(record => record.type === 'childList'));
        };
    }

    configure(settings) {
        const unchanged = this.settings && ['chatHistoryBatch', 'secretKeyBatch', 'regexCollections', 'chatOptimization'].every(key => this.settings[key] === settings[key]);
        this.settings = settings;
        if (settings.chatHistoryBatch === false && settings.secretKeyBatch === false && !this.wantsRegex()) { this.stop(); return; }
        const starting = !this.started;
        if (starting) {
            this.started = true;
            this.document.addEventListener('visibilitychange', this.onVisibility);
        }
        if (!unchanged || starting) this.refresh(false);
    }

    wantsRegex() {
        return this.settings && Boolean(this.settings.chatOptimization || this.settings.regexCollections !== false);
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

    refresh(notify, rescan = true) {
        if (!this.started) return;
        const previousHistory = this.history, previousSecret = this.secret, previousRegex = this.regex;
        const previousRegexParents = this.regexParents;
        const next = { chatHistoryBatch: false, secretKeyBatch: false, regexUiAdapter: this.active.regexUiAdapter && Boolean(this.wantsRegex()) };
        if (this.settings.chatHistoryBatch === false) this.history = null;
        if (this.settings.secretKeyBatch === false) this.secret = null;
        if (!this.document.hidden) {
            if (this.settings.chatHistoryBatch !== false) {
                if (rescan) this.history = this.document.getElementById('shadow_select_chat_popup') || this.document.getElementById('select_chat_popup');
                next.chatHistoryBatch = this.visible(this.history);
            }
            if (this.settings.secretKeyBatch !== false) {
                if (rescan) this.secret = this.document.querySelector('.secretKeyManager');
                next.secretKeyBatch = this.visible(this.secret);
            }
        }
        // Keep the adapter after first use so closing the drawer cannot interrupt an editor save.
        const waitingForRegex = this.wantsRegex() && !next.regexUiAdapter;
        if (!this.document.hidden && waitingForRegex) {
            if (rescan) {
                const container = this.document.getElementById('regex_container');
                this.regex = container?.querySelector('.inline-drawer-content') ?? container;
            }
            next.regexUiAdapter = this.visible(this.regex);
        }
        if (next.regexUiAdapter || !waitingForRegex) this.regex = null;
        const regexParents = !this.document.hidden && waitingForRegex && !next.regexUiAdapter && !this.regex
            ? rescan ? ['extensions_settings', 'extensions_settings2'].map(id => this.document.getElementById(id)).filter(Boolean) : previousRegexParents
            : [];
        this.regexParents = regexParents;
        const regexParentsChanged = regexParents.length !== (previousRegexParents?.length ?? 0)
            || regexParents.some((parent, index) => parent !== previousRegexParents?.[index]);
        if (this.document.hidden) {
            this.observer?.disconnect(); this.observing = false;
            this.history = this.secret = this.regex = null;
        } else if (!this.observing || previousHistory !== this.history || previousSecret !== this.secret || previousRegex !== this.regex || regexParentsChanged) {
            this.observer?.disconnect();
            const Observer = this.document.defaultView.MutationObserver;
            this.observer ??= new Observer(this.onMutations);
            this.observer.observe(this.document.body, { childList: true });
            for (const parent of regexParents) this.observer.observe(parent, { childList: true });
            const ancestors = new Set();
            for (const root of [this.history, this.secret, this.regex]) {
                for (let node = root; node && node !== this.document.body; node = node.parentElement) {
                    if (ancestors.has(node)) break;
                    ancestors.add(node);
                    this.observer.observe(node, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open'], childList: node !== root });
                }
            }
            this.observing = true;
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
        this.started = false; this.observing = false;
        this.settings = null;
        this.observer?.disconnect();
        this.observer = this.history = this.secret = this.regex = this.regexParents = null;
        this.document.removeEventListener('visibilitychange', this.onVisibility);
        this.active = { chatHistoryBatch: false, secretKeyBatch: false, regexUiAdapter: false };
    }
}
