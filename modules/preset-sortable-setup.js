// SillyTavern's jQuery UI 1.13.2 registers handle classes one item at a time.
// Each _addClass merges/searches the growing widget registry, making list setup
// quadratic. Batch that registration through the SAME native class helpers.
// This is scoped to one synchronous native initializer and one actual list;
// Native mouse/touch, live drag geometry, sorting callbacks and saving stay intact.
export function withPresetHandleBatch(list, initialize, jquery = globalThis.jQuery || globalThis.$, { deferPositions = false } = {}) {
    const prototype = jquery?.ui?.sortable?.prototype;
    if (!list || prototype?.version !== '1.13.2'
        || typeof prototype?._setHandleClassName !== 'function'
        || typeof prototype._addClass !== 'function' || typeof prototype._removeClass !== 'function') return initialize();
    const original = prototype._setHandleClassName;
    const batched = function (...args) {
        if (this.element?.[0] !== list) return original.apply(this, args);
        // List-only native refreshes reuse the instance after innerHTML. Its
        // item/class registries must not keep the old rows and their handlers.
        const tracked = this.classesElementLookup?.['ui-sortable-handle'];
        const stale = tracked?.filter(function () { return !list.contains(this); });
        if (stale?.length) {
            this._removeClass(stale, 'ui-sortable-handle'); this._off(stale);
            // Widget._on's remove handlers close over the ENTIRE registration
            // collection. A surviving folder handle can thus retain old native
            // rows even after bindings/classesElementLookup drop those rows.
            // Rebind that native tracking batch with connected handles only.
            if (typeof this._on === 'function') {
                const live = tracked.filter(function () { return list.contains(this); });
                this._off(live, 'remove');
                if (live.length) this._on(live, { remove: '_untrackClassesElement' });
            }
        }
        if (this.items.some(item => item.instance === this && item.item[0]?.parentElement !== list)) this._refreshItems();
        if (this.items.some(item => item.instance !== this)) return original.apply(this, args);
        const roots = new Set(this.items.map(item => item.item[0]));
        const handles = this.options.handle ? this.element.find(this.options.handle).get().filter(handle => {
            for (let node = handle; node && node !== list; node = node.parentElement) if (roots.has(node)) return true;
            return false;
        }) : [...roots];
        const current = this.element.find('.ui-sortable-handle');
        const registered = this.classesElementLookup?.['ui-sortable-handle'];
        const classes = ['ui-sortable-handle', ...(this.options.classes?.['ui-sortable-handle'] || '').split(/\s+/u).filter(Boolean)];
        if (registered?.length === handles.length && current.length === handles.length
            && handles.every((node, i) => registered[i] === node && classes.every(name => node.classList.contains(name)))) return;
        this._removeClass(current, 'ui-sortable-handle');
        this._addClass(jquery(handles), 'ui-sortable-handle');
    };
    const refreshPositions = prototype.refreshPositions;
    // Native 1.13.2 _mouseStart always refreshes positions before dragging.
    // During initialization those O(N) row measurements are unused. Skip only
    // that synchronous setup pass; live dragging and connected lists stay native.
    const deferred = function (...args) {
        if (this.element?.[0] === list && !this.dragging && !this.options.connectWith && !this.options.custom) return this;
        return refreshPositions.apply(this, args);
    };
    prototype._setHandleClassName = batched;
    if (deferPositions && typeof refreshPositions === 'function' && typeof prototype._mouseStart === 'function') prototype.refreshPositions = deferred;
    try { return initialize(); }
    finally {
        if (prototype._setHandleClassName === batched) prototype._setHandleClassName = original;
        if (prototype.refreshPositions === deferred) prototype.refreshPositions = refreshPositions;
    }
}
