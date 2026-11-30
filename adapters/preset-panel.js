// Only known native drawers are deferred. No layout reads, global DOM scan or
// polling: their existing attributes tell us when the current view can render.
export function presetPanelHidden(manager, documentRef) {
    const container = manager?.containerElement;
    if (!container?.closest?.('.drawer-content')) return false;
    if (documentRef?.hidden || !container.isConnected) return true;
    for (let node = container; node; node = node.parentElement) {
        if (node.hidden || node.style?.display === 'none' || node.classList?.contains('closedDrawer')) return true;
        if (node.localName === 'details' && !node.open) return true;
    }
    return false;
}

export class PresetPanelAdapter {
    constructor({ manager, documentRef = globalThis.document, onHidden = () => {} } = {}) {
        this.manager = manager;
        this.document = documentRef;
        this.onHidden = onHidden;
        this.wrappers = [];
        this.dirty = false;
        this.hiddenReleased = false;
        this.queued = false;
        this.started = false;
        this.generation = 0;
        this.wake = () => {
            if (this.isHidden()) this.defer();
            else this.queue();
        };
    }

    isHidden() { return this.started && presetPanelHidden(this.manager, this.document); }
    isGenerating() { return this.document.body?.dataset?.generating === 'true'; }

    defer() {
        if (!this.hiddenReleased && this.isHidden()) {
            this.hiddenReleased = true;
            this.onHidden();
        }
        this.dirty = true;
    }

    start() {
        if (this.started) return;
        const manager = this.manager, container = manager?.containerElement;
        const Observer = this.document?.defaultView?.MutationObserver;
        if (!container?.closest?.('.drawer-content') || !Observer
            || !['render', 'renderPromptManager', 'renderPromptManagerListItems', 'makeDraggable']
                .every(key => typeof manager[key] === 'function')) return;
        this.started = true;
        this.hiddenReleased = false;
        ++this.generation;
        this.wrap('render', (original, args) => {
            // true/default still performs native tryGenerate and updates all
            // context/token state. false is exclusively a visual refresh.
            if (args[0] === false && (this.isHidden() || this.isGenerating())) {
                this.defer();
                return;
            }
            return original.apply(manager, args);
        });
        for (const key of ['renderPromptManager', 'renderPromptManagerListItems', 'makeDraggable']) {
            this.wrap(key, (original, args) => {
                if (this.isHidden()) {
                    this.defer();
                    return key === 'makeDraggable' ? undefined : Promise.resolve();
                }
                return original.apply(manager, args);
            });
        }
        this.observer = new Observer(this.wake);
        for (let node = container; node; node = node.parentElement) {
            this.observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'data-generating'] });
        }
        this.document.addEventListener('visibilitychange', this.wake);
    }

    wrap(key, handler) {
        const manager = this.manager, original = manager[key], adapter = this, generation = this.generation;
        function wrapped(...args) {
            if (!adapter.started || generation !== adapter.generation || this !== manager) return original.apply(this, args);
            return handler(original, args);
        }
        manager[key] = wrapped;
        this.wrappers.push({ key, original, wrapped });
    }

    queue() {
        if (!this.started || !this.dirty || this.queued || this.isHidden() || this.isGenerating()) return;
        this.queued = true;
        const generation = this.generation;
        queueMicrotask(() => {
            if (generation !== this.generation) return;
            this.queued = false;
            if (!this.started || !this.dirty || this.isHidden() || this.isGenerating()) return;
            this.dirty = false;
            this.hiddenReleased = false;
            // Replay only one visual refresh, using current native state. Never
            // save old settings, prompt arrays, callback arguments or DOM rows.
            this.manager.render(false);
        });
    }

    stop() {
        const dirty = this.dirty;
        this.started = false;
        ++this.generation;
        this.queued = false;
        this.dirty = false;
        this.observer?.disconnect();
        this.observer = null;
        this.document?.removeEventListener('visibilitychange', this.wake);
        for (const { key, original, wrapped } of this.wrappers.reverse()) {
            if (this.manager[key] === wrapped) this.manager[key] = original;
        }
        this.wrappers = [];
        // Return the latest view to native ownership when disabling the tool.
        if (dirty) this.manager.render(false);
    }
}
