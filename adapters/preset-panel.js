import { hookPresetMethod } from '../modules/preset-method-hooks.js';

// Check only the known panel's ancestor chain, never the page's descendants.
export function presetPanelHidden(manager, documentRef, checkStyle = false) {
    const container = manager?.containerElement;
    if (documentRef?.hidden) return true;
    if (!container?.closest?.('.drawer-content')) return false;
    if (!container.isConnected) return true;
    for (let node = container; node; node = node.parentElement) {
        if (node.hidden || node.style?.display === 'none' || node.classList?.contains('closedDrawer')) return true;
        if (node.localName === 'details' && !node.open) return true;
        const style = checkStyle ? documentRef?.defaultView?.getComputedStyle?.(node) : null;
        if (style?.display === 'none' || style?.visibility === 'hidden') return true;
    }
    return false;
}

export class PresetPanelAdapter {
    constructor({ manager, documentRef = globalThis.document, onHidden = () => {}, onVisible = () => {}, onObserve = () => {} } = {}) {
        Object.assign(this, { manager, document: documentRef, onHidden, onVisible, onObserve });
        this.wrappers = [];
        this.dirty = false;
        this.queued = false;
        this.started = false;
        this.generation = 0;
        this.wake = source => {
            if (!this.started) return;
            this.onObserve(Array.isArray(source) ? 'visibilityObserverCallbacks' : 'visibilityEvents');
            this.reconcile();
            this.queue();
        };
    }

    isHidden() { return this.started && (this.visible === false || presetPanelHidden(this.manager, this.document)); }
    isGenerating() { return this.document.body?.dataset?.generating === 'true'; }

    reconcile() {
        const visible = !presetPanelHidden(this.manager, this.document, true);
        if (visible === this.visible) return;
        this.visible = visible;
        if (visible) this.onVisible({ dirty: this.dirty });
        else {
            this.queueToken = null; this.queued = false;
            this.onHidden();
        }
    }

    defer() {
        // Only skipped native work makes the view dirty. A tab/drawer switch
        // alone must never request a native full-list rebuild.
        this.dirty = true;
        this.reconcile();
    }

    start() {
        if (this.started) return;
        const manager = this.manager, container = manager?.containerElement;
        const Observer = this.document?.defaultView?.MutationObserver;
        if (!container?.closest?.('.drawer-content') || !Observer
            || !['render', 'renderPromptManager', 'renderPromptManagerListItems', 'makeDraggable']
                .every(key => typeof manager[key] === 'function')) return;
        this.started = true;
        this.visible = undefined;
        ++this.generation;
        this.wrap('render', (original, args) => {
            if (args[0] === false && (this.isHidden() || this.isGenerating())) { this.defer(); return; }
            return original(...args);
        });
        for (const key of ['renderPromptManager', 'renderPromptManagerListItems', 'makeDraggable']) {
            this.wrap(key, (original, args) => {
                if (this.isHidden()) { this.defer(); return key === 'makeDraggable' ? undefined : Promise.resolve(); }
                return original(...args);
            });
        }
        this.observer = new Observer(this.wake);
        // Attribute-only wake sentinel; no body/document subtree observation.
        for (let node = container; node && node !== this.document.body && node !== this.document.documentElement; node = node.parentElement) {
            this.observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
        }
        if (this.document.body) this.observer.observe(this.document.body, { attributes: true, attributeFilter: ['data-generating'] });
        this.document.addEventListener('visibilitychange', this.wake);
        this.reconcile();
    }

    wrap(key, handler) {
        const generation = this.generation;
        this.wrappers.push(hookPresetMethod(this.manager, key, (original, args) => {
            if (!this.started || generation !== this.generation) return original(...args);
            return handler(original, args);
        }));
    }

    queue() {
        if (!this.started || !this.dirty || this.queued || this.isHidden() || this.isGenerating()) return;
        this.queued = true;
        const generation = this.generation, token = this.queueToken = {};
        queueMicrotask(() => {
            if (generation !== this.generation || token !== this.queueToken) return;
            this.queueToken = null; this.queued = false;
            if (!this.started || !this.dirty || this.isHidden() || this.isGenerating()) return;
            this.dirty = false;
            this.manager.render(false);
        });
    }

    stop() {
        if (!this.started) return;
        const dirty = this.dirty;
        this.started = false;
        ++this.generation;
        this.queueToken = null;
        this.queued = this.dirty = false;
        this.observer?.disconnect(); this.observer = null;
        this.document?.removeEventListener('visibilitychange', this.wake);
        for (const release of this.wrappers.reverse()) release();
        this.wrappers = [];
        if (dirty) this.manager.render(false);
    }
}
