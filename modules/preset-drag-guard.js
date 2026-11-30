const LIST_SELECTOR = '[id$="prompt_manager_list"]';
const BODY_CLASS = 'cla-preset-drag-guard';
const HANDLE = '.drag-handle';
const START_EVENTS = ['mousedown', 'touchstart'];
const ROW = '[data-pm-identifier][class*="prompt_manager_prompt_draggable"]';
const captures = new WeakMap();

export function presetRowVisible(row) {
    return !row.hidden && row.style.display !== 'none'
        && !row.classList.contains('cla-preset-fold-hidden') && !row.classList.contains('completion_prompt_manager_prompt_invisible');
}

// Install only on the native instance that owns this preset list.
export function bindPresetCapture(instance, layer, gate) {
    if (typeof instance._mouseCapture !== 'function') return () => {};
    let state = captures.get(instance);
    if (!state || instance._mouseCapture !== state.wrapped) {
        const original = instance._mouseCapture;
        state = { original, owned: Object.hasOwn(instance, '_mouseCapture') };
        state.wrapped = function (event, ...args) {
            const active = state.grouped || state.guard;
            if (this !== instance || !active) return original.call(this, event, ...args);
            if (this.options.disabled || this.reverting || this.options.type === 'static' || this.options.cancel === '*') return false;
            const target = active.target(event?.target);
            if (!target) return false;
            // Touch Punch first passes a bare Touch and then dispatches its
            // mousedown. Only that mousedown needs native item refresh.
            if (!event.type && typeof event.identifier === 'number') {
                return active.touch?.(event, target) !== false;
            }
            if (active.prepare && !active.prepare(target, event)) return false;
            const captured = original.call(this, event, ...args);
            if (!captured) active.reject?.();
            return captured;
        };
        instance._mouseCapture = state.wrapped;
        captures.set(instance, state);
    }
    state[layer] = gate;
    return () => {
        if (state[layer] !== gate) return;
        delete state[layer];
        if (state.grouped || state.guard || instance._mouseCapture !== state.wrapped) return;
        if (state.owned) instance._mouseCapture = state.original;
        else delete instance._mouseCapture;
        captures.delete(instance);
    };
}

// Keep the native sortable and its update/save callbacks. Configure it before
// the list's mouse/touch handlers run, including after a native list rerender.
export class PresetDragGuard {
    constructor({ documentRef = globalThis.document, getJQuery = () => globalThis.jQuery || globalThis.$ } = {}) {
        this.document = documentRef;
        this.getJQuery = getJQuery;
        this.records = new WeakMap();
        this.started = false;
        this.onStart = this.onStart.bind(this);
    }

    start() {
        if (this.started) return true;
        if (!this.document?.body) return false;
        this.started = true;
        this.document.body.classList.add(BODY_CLASS);
        for (const type of START_EVENTS) {
            this.document.addEventListener(type, this.onStart, { capture: true, passive: true });
        }
        for (const list of this.document.querySelectorAll(LIST_SELECTOR)) this.protect(list);
        return true;
    }

    getInstance(list) {
        const jquery = this.getJQuery();
        if (!jquery?.fn?.sortable) return null;
        try {
            return jquery(list).sortable('instance') || null;
        } catch {
            return null;
        }
    }

    onStart(event) {
        if (!this.started || event.button > 0) return;
        const list = event.target?.closest?.(LIST_SELECTOR);
        if (list && !list.classList?.contains('cla-preset-grouped-list')) this.protect(list);
    }

    protect(list) {
        if (!list.isConnected || list.classList?.contains('cla-preset-grouped-list')) return;
        const instance = this.getInstance(list);
        if (!instance?.options || instance.dragging || instance.options.disabled) return;
        let record = this.records.get(list);
        if (record?.instance !== instance) {
            record?.release();
            const release = bindPresetCapture(instance, 'guard', {
                target: node => {
                    const row = node?.closest?.(HANDLE)?.closest(ROW);
                    return row?.parentElement === list && presetRowVisible(row) ? row : null;
                },
            });
            record = { instance, original: {}, applied: {}, release };
            this.records.set(list, record);
        }
        const options = {
            handle: HANDLE,
            distance: Math.max(10, Number(instance.options.distance) || 0),
            delay: Math.max(150, Number(instance.options.delay) || 0),
        };
        const changes = {};
        for (const [key, value] of Object.entries(options)) {
            // Native render may reset only some options on the same instance.
            if (!(key in record.applied) || instance.options[key] !== record.applied[key]) {
                record.original[key] = instance.options[key];
            }
            if (instance.options[key] !== value) changes[key] = value;
            record.applied[key] = value;
        }
        if (Object.keys(changes).length) instance.option(changes);
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        for (const type of START_EVENTS) this.document.removeEventListener(type, this.onStart, true);
        this.document.body?.classList.remove(BODY_CLASS);
        for (const list of this.document.querySelectorAll(LIST_SELECTOR)) {
            const record = this.records.get(list);
            if (!record) continue;
            record.release();
            if (!list.isConnected || this.getInstance(list) !== record.instance) continue;
            const restore = {};
            for (const [key, value] of Object.entries(record.original)) {
                // Do not overwrite options subsequently changed by another extension.
                if (record.instance.options[key] === record.applied[key]) restore[key] = value;
            }
            if (Object.keys(restore).length) record.instance.option(restore);
        }
        this.records = new WeakMap();
    }
}
