// SillyTavern's jQuery UI 1.13.2 registers handle classes one item at a time.
// Each _addClass merges/searches the growing widget registry, making list setup
// quadratic. Batch that registration through the SAME native class helpers.
// This is scoped to one synchronous native initializer and one actual list;
// no mouse/touch, sorting, positions, callbacks or save logic is replaced.
export function withPresetHandleBatch(list, initialize, jquery = globalThis.jQuery || globalThis.$) {
    const prototype = jquery?.ui?.sortable?.prototype;
    if (!list || prototype?.version !== '1.13.2'
        || typeof prototype?._setHandleClassName !== 'function'
        || typeof prototype._addClass !== 'function' || typeof prototype._removeClass !== 'function') return initialize();
    const original = prototype._setHandleClassName;
    const batched = function (...args) {
        if (this.element?.[0] !== list) return original.apply(this, args);
        // List-only native refreshes reuse the instance after innerHTML. Its
        // item/class registries must not keep the old rows and their handlers.
        const stale = this.classesElementLookup?.['ui-sortable-handle']?.filter(function () { return !list.contains(this); });
        if (stale?.length) { this._removeClass(stale, 'ui-sortable-handle'); this._off(stale); }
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
    prototype._setHandleClassName = batched;
    try { return initialize(); }
    finally { if (prototype._setHandleClassName === batched) prototype._setHandleClassName = original; }
}
