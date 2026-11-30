import { bindPresetCapture, presetRowVisible } from './preset-drag-guard.js';
import { withPresetHandleBatch } from './preset-sortable-setup.js';

const ROW = '[data-pm-identifier][class*="prompt_manager_prompt_draggable"]';
const FOLDER = '.cla-preset-folder';
const COMPANION = 'cla-preset-drag-companion';
const HANDLE = '.drag-handle, .cla-preset-folder-drag-handle';
const TOUCH_HOLD = 250;
const CANCEL_EVENTS = ['pointercancel', 'lostpointercapture', 'touchcancel'];

// Keep SillyTavern's jQuery UI helper, placeholder, touch handling and update
// callback. Only adapt which nodes are measured and which rows move as a block.
export class PresetGroupedDrag {
    constructor(groups, list) {
        this.groups = groups; this.list = list; this.doc = groups.host.document;
        this.jquery = globalThis.jQuery || globalThis.$;
        this.cancel = this.cancel.bind(this);
        this.key = event => { if (event.key === 'Escape' && this.state) { event.preventDefault(); this.cancel(); } };
        this.click = event => {
            if (Date.now() < (this.suppressUntil || 0) && event.target?.closest?.('.cla-preset-fold-header, ' + HANDLE)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        };
        this.foldDown = event => {
            if (event.button > 0 || event.isPrimary === false) return;
            this.suppressUntil = 0;
            if (!event.target?.closest?.('.cla-preset-fold-header') || event.target.closest(HANDLE)) return;
            this.foldGesture = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
            this.doc.addEventListener('pointermove', this.foldMove, { capture: true, passive: true });
            this.doc.defaultView.addEventListener('blur', this.foldEnd);
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) this.doc.addEventListener(type, this.foldEnd, true);
        };
        this.foldMove = event => {
            const gesture = this.foldGesture;
            if (gesture && gesture.pointer === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 8) {
                this.suppressUntil = Date.now() + 600;
                this.foldEnd();
            }
        };
        this.foldEnd = () => {
            this.foldGesture = null;
            this.doc.removeEventListener('pointermove', this.foldMove, true);
            this.doc.defaultView.removeEventListener('blur', this.foldEnd);
            for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) this.doc.removeEventListener(type, this.foldEnd, true);
        };
        this.end = () => {
            if (this.state && !this.state.active) this.resetPreparation();
        };
        this.pointerEnd = () => { this.pointerEnded = true; };
        this.cancelHold = this.cancelHold.bind(this);
        this.moveHold = event => {
            const { touch } = this.hold;
            const next = event.touches[0];
            if (event.touches.length !== 1 || next.identifier !== touch.identifier
                || Math.hypot(next.clientX - touch.clientX, next.clientY - touch.clientY) > 10) this.cancelHold();
        };
        this.nativeCancel = event => {
            if (event.type === 'lostpointercapture' && this.pointerEnded) return;
            this.cancel();
        };
        const controller = this;
        this.applied = {
            items(event, ui) {
                // Native toArray includes every real row, including hidden
                // rows. A synthetic folder never enters prompt_order.
                if (ui?.options) return controller.nativeRows().not('.ui-sortable-placeholder, .ui-sortable-helper');
                return controller.jquery(controller.list.children).filter(`${ROW}, ${FOLDER}`)
                    .filter(function () { return !this.classList.contains(COMPANION) && presetRowVisible(this); });
            },
            // Keep the native handle option. Changing it re-runs jQuery UI's
            // per-item class registry (quadratic on large lists). Folder icons
            // carry the same drag-handle class; the capture gate scopes gestures.
            distance: 4, axis: 'y', tolerance: 'pointer',
            placeholder: 'cla-preset-native-placeholder', forcePlaceholderSize: true, revert: false,
            start(event, ui) {
                if (controller.start(event, ui) === false) return false;
                return controller.original.start?.call(this, event, ui);
            },
            change(event, ui) { controller.change(ui); return controller.original.change?.call(this, event, ui); },
            update(event, ui) { return controller.update(this, event, ui); },
            stop(event, ui) { controller.stop(); return controller.original.stop?.call(this, event, ui); },
        };
        this.gate = {
            target: node => this.target(node),
            touch: (touch, target) => {
                // Touch Punch cancels pan as soon as capture succeeds, before
                // Sortable checks delay/distance. Defer EVERY touch handle,
                // including ordinary rows, until the stationary hold finishes.
                if (this.activatingTouch) {
                    this.touchStart = touch;
                    return true;
                }
                this.holdTouch(touch, target);
                return false;
            },
            prepare: (target, event) => {
                const prepared = this.prepare(target);
                this.touchActive = prepared && event.originalEvent?.isTrusted === false && Boolean(this.touchStart);
                return prepared;
            },
            reject: () => {
                this.resetPreparation();
                this.touchStart = null;
            },
        };
        this.list.addEventListener('click', this.click, true);
        this.list.addEventListener('pointerdown', this.foldDown, { capture: true, passive: true });
        this.reconcile();
    }
    nativeRows() {
        const original = this.original.items;
        return typeof original === 'function' ? original.call(this.list, null, { options: this.original }) : this.jquery(this.list).find(original);
    }
    reconcile() {
        const instance = this.groups.sortable(this.list);
        if (!instance?.options || instance.dragging) return;
        if (this.instance !== instance) {
            this.cancel();
            this.restore();
            this.instance = instance;
            this.original = {};
            this.releaseCapture = bindPresetCapture(instance, 'grouped', this.gate);
        }
        const changes = {};
        for (const [key, value] of Object.entries(this.applied)) {
            if (instance.options[key] === value) continue;
            this.original[key] = instance.options[key];
            changes[key] = value;
        }
        if (Object.keys(changes).length) instance.option(changes);
    }
    target(node) {
        const handle = node?.closest?.(HANDLE);
        if (!handle || this.groups.rawOrder || this.groups.host.busy || this.groups.query || this.groups.filter !== 'all'
            || this.groups.host.selection?.gesture?.active) return null;
        const source = handle.closest(`${ROW}, ${FOLDER}`);
        if (source?.parentElement !== this.list || !presetRowVisible(source)) return null;
        return { source, handle };
    }
    holdTouch(touch, { source }) {
        this.cancelHold();
        const context = this.groups.context();
        if (!this.groups.valid(context)) return;
        const hold = this.hold = { touch, source, context };
        this.doc.addEventListener('touchmove', this.moveHold, { capture: true, passive: true });
        const options = { capture: true, passive: true };
        for (const type of ['touchend', 'touchcancel', 'touchstart', 'pointercancel']) this.doc.addEventListener(type, this.cancelHold, options);
        this.doc.defaultView.addEventListener('blur', this.cancelHold);
        hold.timer = setTimeout(() => {
            this.cancelHold();
            if (!source.isConnected || !this.groups.valid(context) || typeof this.instance?._touchStart !== 'function') return;
            this.activatingTouch = true;
            try {
                this.instance._touchStart(this.jquery.Event('touchstart', {
                    target: touch.target, originalEvent: { changedTouches: [touch], touches: [touch], cancelable: false },
                }));
            } finally { this.activatingTouch = false; }
        }, TOUCH_HOLD);
    }
    cancelHold() {
        if (!this.hold) return;
        clearTimeout(this.hold.timer);
        this.hold = null;
        this.doc.removeEventListener('touchmove', this.moveHold, true);
        for (const type of ['touchend', 'touchcancel', 'touchstart', 'pointercancel']) this.doc.removeEventListener(type, this.cancelHold, true);
        this.doc.defaultView.removeEventListener('blur', this.cancelHold);
    }
    prepare({ source }) {
        if (this.state?.active) return false;
        this.resetPreparation();
        const context = this.groups.context();
        if (!this.groups.valid(context)) return false;
        const folder = this.groups.folderNodes.get(source.dataset.claPresetGroup);
        const selection = this.groups.host.selection;
        const rowId = source.dataset.pmIdentifier;
        const ids = folder ? new Set(folder.ids) : selection?.mode && selection.selected.has(rowId)
            ? new Set(selection.selected) : new Set([rowId]);
        this.groups.foldMotion?.finish();
        const block = ids.size === 1 && !folder ? [source] : [...this.list.children].filter(node => {
            const nested = folder && this.groups.folderNodes.get(node.dataset.claPresetGroup || node.dataset.claPresetEnd || node.dataset.claPresetUnassigned);
            return node === source || ids.has(node.dataset.pmIdentifier) || nested?.ids.every(id => ids.has(id));
        });
        const delay = folder && !this.activatingTouch ? TOUCH_HOLD : 0;
        this.state = { source, ids, block, context, active: false, originalDelay: this.instance.options.delay, delay };
        // jQuery UI reads delay after _mouseCapture and before _mouseStart.
        // This is a per-gesture scalar, so the handle classes are untouched.
        this.instance.options.delay = delay;
        this.suppressUntil = 0;
        this.pointerEnded = false;
        this.listen();
        return true;
    }
    listen() {
        this.doc.addEventListener('mouseup', this.end, true);
        this.doc.addEventListener('pointerup', this.pointerEnd, true);
        for (const type of CANCEL_EVENTS) this.doc.addEventListener(type, this.nativeCancel, true);
        this.doc.addEventListener('keydown', this.key, true);
        this.doc.defaultView.addEventListener('blur', this.cancel);
        const drawer = this.list.closest('.inline-drawer-content');
        const Observer = this.doc.defaultView.MutationObserver;
        if (drawer && Observer) {
            this.drawerObserver = new Observer(() => {
                if (drawer.hidden || drawer.style.display === 'none') this.cancel();
            });
            this.drawerObserver.observe(drawer, { attributes: true, attributeFilter: ['style', 'hidden'] });
        }
    }
    unlisten() {
        this.doc.removeEventListener('mouseup', this.end, true);
        this.doc.removeEventListener('pointerup', this.pointerEnd, true);
        for (const type of CANCEL_EVENTS) this.doc.removeEventListener(type, this.nativeCancel, true);
        this.doc.removeEventListener('keydown', this.key, true);
        this.doc.defaultView.removeEventListener('blur', this.cancel);
        this.drawerObserver?.disconnect();
        this.drawerObserver = null;
    }
    resetPreparation() {
        const state = this.state;
        if (!state) return;
        if (this.instance.options.delay === state.delay) this.instance.options.delay = state.originalDelay;
        this.state = null;
        this.touchStart = null;
        this.touchActive = false;
        this.unlisten();
    }
    start(event, ui) {
        const state = this.state;
        if (!state || !this.groups.valid(state.context)) return false;
        state.active = true; state.source = ui.item[0];
        this.list.classList.add('cla-preset-drag-active');
        if (state.block.length > 1) {
            for (const node of state.block) if (node !== state.source) node.classList.add(COMPANION);
            this.instance.items = this.instance.items.filter(item => !item.item[0].classList.contains(COMPANION));
            this.instance.refreshPositions();
        }
        if (state.ids.size > 1) {
            state.badge = this.doc.createElement('span'); state.badge.className = 'cla-preset-drag-count';
            state.badge.textContent = `${state.ids.size} 条一起移动`; ui.helper[0].append(state.badge);
        }
    }
    change(ui) {
        const previous = ui.placeholder[0]?.previousElementSibling;
        const folder = previous && this.groups.folderNodes.get(previous.dataset.claPresetGroup);
        if (!folder?.folded || this.state?.ids.has(folder.ids[0])) return;
        // Below a folded header means after its ENTIRE hidden range.
        const last = this.groups.renderedRows?.get(folder.ids.at(-1));
        if (last) last.after(ui.placeholder[0]);
    }
    update(owner, event, ui) {
        const state = this.state;
        if (!state || this.cancelling || !this.groups.valid(state.context)) return;
        let next = ui.item[0].nextSibling;
        while (next && state.block.includes(next)) next = next.nextSibling;
        const fragment = this.doc.createDocumentFragment();
        for (const node of state.block) fragment.append(node);
        this.list.insertBefore(fragment, next); state.updated = true;
        // Native update schedules the debounced save. Observe failure without
        // making drop wait for the SETTINGS_UPDATED promise.
        const host = this.groups.host, manager = host.manager, save = manager.saveServiceSettings;
        const settings = new WeakRef(state.context.settings);
        const list = new WeakRef(this.list);
        const oldIds = state.context.order.map(entry => entry.identifier);
        const characterId = state.context.characterId;
        let expected;
        const observeSave = (...args) => {
            const pending = save.apply(manager, args);
            Promise.resolve(pending).catch(error => {
                const now = host.context(), target = list.deref();
                if (target?.isConnected && target === host.manager?.listElement && now?.settings === settings.deref()
                    && now?.characterId === characterId && now.order === expected?.deref()) {
                    const model = new Map(now.order.map(entry => [entry.identifier, entry]));
                    const rows = new Map([...target.querySelectorAll(ROW)].map(row => [row.dataset.pmIdentifier, row]));
                    if (oldIds.every(id => model.has(id) && rows.has(id))) {
                        now.holder.order = oldIds.map(id => model.get(id));
                        for (const id of oldIds) target.append(rows.get(id));
                        host.decorate();
                    }
                }
                host.groups.run(() => { throw error; });
            });
            return pending;
        };
        manager.saveServiceSettings = observeSave;
        try { return this.original.update?.call(owner, event, ui); }
        finally {
            const order = host.context()?.order;
            if (order) expected = new WeakRef(order);
            if (manager.saveServiceSettings === observeSave) manager.saveServiceSettings = save;
        }
    }
    stop() {
        const state = this.state; if (!state) return;
        this.suppressUntil = state.active ? Date.now() + 500 : 0;
        for (const node of state.block) node.classList.remove(COMPANION);
        state.badge?.remove(); this.list.classList.remove('cla-preset-drag-active'); this.resetPreparation();
        this.touchActive = false;
        if (!this.cancelling) this.groups.host.decorate();
    }
    cancel() {
        this.foldEnd();
        this.cancelHold();
        if (!this.state) return;
        const touch = this.touchActive && this.touchStart;
        const instance = this.instance;
        this.cancelling = true;
        try {
            if (instance?.dragging) instance.cancel();
            else if (instance?._mouseDownEvent && typeof instance._mouseUp === 'function') instance._mouseUp(instance._mouseDownEvent);
            this.stop();
            // Touch Punch only binds touchend. Finish its owned session after
            // native sortable cancellation, suppressing its synthetic click.
            if (touch && typeof instance?._touchEnd === 'function') {
                this.suppressUntil = Date.now() + 500;
                instance._touchEnd(this.jquery.Event('touchend', {
                    target: touch.target, originalEvent: { changedTouches: [touch], touches: [], cancelable: false },
                }));
            }
        } finally { this.cancelling = false; }
    }
    finish() { this.cancel(); }
    restore({ suspended = false } = {}) {
        this.releaseCapture?.();
        this.releaseCapture = null;
        if (!this.instance?.options || !this.original) return;
        if (this.groups.sortable(this.list) !== this.instance) return;
        const restore = {};
        for (const [key, value] of Object.entries(this.original)) {
            if (this.instance.options[key] === this.applied[key]) restore[key] = value;
        }
        if (Object.keys(restore).length) this.instance.option(restore);
        // Native registries can otherwise retain a removed synthetic folder
        // after a grouped drag, even though the option/callback was restored.
        const owned = this.jquery(this.list).children('.cla-preset-folder, .cla-preset-folder-end').find('*').addBack();
        if (owned.length) {
            const nodes = new Set(owned.get());
            for (const [key, elements] of Object.entries(this.instance.classesElementLookup || {})) {
                const released = elements.filter(function () { return nodes.has(this); });
                if (released.length) this.instance._removeClass?.(released, key);
            }
            this.instance._off?.(owned);
        }
        if (suspended) {
            // Hidden view: restore native ownership without querying every row
            // or re-registering every handle. Next native capture refreshes its
            // items as usual. Remove only synthetic item records now.
            this.instance.items = this.instance.items.filter(item => !item.item[0]?.matches('.cla-preset-folder, .cla-preset-folder-end'));
            return;
        }
        this.instance._refreshItems?.();
        if (this.list.isConnected && typeof this.instance._setHandleClassName === 'function') {
            withPresetHandleBatch(this.list, () => this.instance._setHandleClassName(), this.jquery);
        }
    }
    destroy(options) {
        this.cancel();
        this.restore(options);
        this.unlisten();
        this.list.removeEventListener('click', this.click, true);
        this.list.removeEventListener('pointerdown', this.foldDown, true);
        this.touchActive = false;
    }
}
