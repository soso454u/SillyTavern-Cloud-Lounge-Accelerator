import { PresetEntryGroups } from './preset-entry-groups.js';
import { PresetEntrySelection } from './preset-entry-selection.js';
import { presetPanelHidden, PresetPanelAdapter } from '../adapters/preset-panel.js';
import { PresetRowIndex } from './preset-row-index.js';
import { hookPresetMethod } from './preset-method-hooks.js';
import { withPresetHandleBatch } from './preset-sortable-setup.js';

import { hasPresetAnchor } from './preset-scroll-anchor.js';

const ROW = '[data-pm-identifier]';
const OWN = '[data-cla-preset-action]';

// Use the native editor and settings writer. Drafts do not enter the preset
// until Save; all context checks use the actual preset arrays, not its label.
export class PresetEntryActions {
    constructor({ documentRef = globalThis.document, loadApi = async () => {
        const [openai, { Popup }] = await Promise.all([import('../../../../openai.js'), import('../../../../popup.js')]);
        return { manager: openai.promptManager, getPresetName: () => openai.oai_settings?.preset_settings_openai || '', confirm: (message, options) => {
            const content = typeof message === 'string' ? documentRef.createElement('p') : message;
            if (typeof message === 'string') content.textContent = message;
            // A header makes the native helper interpolate text as HTML.
            // Passing no header preserves this safe DOM node and its text.
            return Popup.show.confirm(null, content, options);
        }, prompt: (title, value) => Popup.show.input(null, title, value) };
    }, isGenerating = () => false, extensionSettings = {}, saveSettings = () => {} } = {}) {
        this.document = documentRef;
        this.loadApi = loadApi;
        this.isGenerating = isGenerating;
        this.groups = new PresetEntryGroups({ host: this, extensionSettings, saveSettings });
        this.selection = new PresetEntrySelection({ host: this });
        this.started = false;
        this.generation = 0;
        this.nodes = new Set();
        this.rowIndex = new PresetRowIndex();
        this.pending = null;
        this.busy = false;
        this.onClick = this.onClick.bind(this);
        this.onKey = this.onKey.bind(this);
        this.closeMenu = this.closeMenu.bind(this);
        this.onMenuScroll = event => {
            if (this.menu?.contains(event.target)) return;
            const rect = this.menuButton?.getBoundingClientRect();
            if (!rect || !this.menuAnchorRect || Math.abs(rect.top - this.menuAnchorRect.top) > 1 || Math.abs(rect.left - this.menuAnchorRect.left) > 1) this.closeMenu();
        };
    }

    start() {
        if (this.started) return Promise.resolve(true);
        if (this.starting) return this.starting;
        const pending = this.initialize();
        this.starting = pending;
        pending.finally(() => { if (this.starting === pending) this.starting = null; });
        return pending;
    }

    async initialize() {
        const generation = ++this.generation;
        try {
            const api = await this.loadApi();
            if (generation !== this.generation) return false;
            const manager = api.manager;
            const required = ['renderPromptManagerListItems', 'getPromptById', 'getPromptOrderForCharacter',
                'loadPromptIntoEditForm', 'updatePromptWithPromptEditForm', 'saveServiceSettings', 'getUuidv4',
                'clearEditForm', 'clearInspectForm', 'showPopup', 'hidePopup', 'render'];
            if (!required.every(key => typeof manager?.[key] === 'function')) return false;
            this.manager = manager;
            this.groups.getPresetName = api.getPresetName || (() => '');
            this.confirm = api.confirm;
            this.prompt = api.prompt;
            const adapter = this;
            this.releaseRender = hookPresetMethod(manager, 'renderPromptManagerListItems', async (original, args) => {
                const result = await original(...args);
                if (adapter.started && adapter.generation === generation) {
                    adapter.needsDecoration = true;
                    adapter.rowIndex.clear();
                    if (adapter.active) { adapter.note('nativeListRenders'); adapter.requestDecoration(); }
                }
                return result;
            });
            // Native render resets Sortable AFTER awaiting list decoration.
            // Reapply capture protection before the next Touch Punch event.
            const makeDraggable = manager.makeDraggable;
            if (typeof makeDraggable === 'function') {
                this.releaseDraggable = hookPresetMethod(manager, 'makeDraggable', (original, args) => {
                    // Apply folding/display before Sortable measures positions,
                    // then register grouped handles once on its final instance.
                    if (adapter.started && adapter.active && adapter.decorationFrame != null) {
                        adapter.preparingSortable = true;
                        try { adapter.decorate(); } finally { adapter.preparingSortable = false; }
                    }
                    const result = withPresetHandleBatch(manager.listElement, () => original(...args), undefined, { deferPositions: true });
                    if (adapter.started && adapter.active && adapter.generation === generation) adapter.groups.syncSortable();
                    return result;
                });
            }
            this.started = true;
            this.note('initializations');
            this.groups.start();
            this.panelAdapter = new PresetPanelAdapter({ manager, documentRef: this.document, onHidden: () => this.suspend(),
                onVisible: ({ dirty }) => this.resume({ dirty }),
                onObserve: key => { this.note(key); if (key !== 'visibilityEvents') this.note('observerCallbacks'); },
            });
            this.panelAdapter.start();
            // Unknown third-party containers retain native rendering behavior.
            if (!this.panelAdapter.started && !presetPanelHidden(manager, this.document)) this.resume();
            return true;
        } catch (error) {
            if (generation !== this.generation) return false;
            console.debug('[CloudMoon · 云月 · 加速] 预设条目工具不可用', error);
            this.stop();
            return false;
        }
    }

    context() {
        const m = this.manager;
        const settings = m?.serviceSettings;
        const character = m?.activeCharacter;
        const holder = settings?.prompt_order?.find(item => String(item.character_id) === String(character?.id));
        if (!character || !Array.isArray(settings?.prompts) || !Array.isArray(holder?.order)) return null;
        return { settings, prompts: settings.prompts, orders: settings.prompt_order, holder, order: holder.order, characterId: String(character.id) };
    }

    current(context) {
        const now = this.context();
        return this.started && this.active !== false && !!context && !!now && now.settings === context.settings
            && now.prompts === context.prompts && now.orders === context.orders
            && now.holder === context.holder && now.order === context.order && now.characterId === context.characterId;
    }

    button(label, action) {
        const button = this.document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = label;
        button.dataset.claPresetAction = action;
        return button;
    }

    rows() { return this.rowIndex.get(this.manager?.listElement); }

    // Native list refreshes can arrive in a burst. Decorate the final DOM once,
    // before its next paint/setup, without intercepting native action handlers.
    requestDecoration() {
        if (this.decorationFrame != null) return;
        const win = this.document.defaultView;
        if (!win?.requestAnimationFrame) { this.decorate(); return; }
        this.decorationFrame = win.requestAnimationFrame(() => {
            this.decorationFrame = null;
            this.decorate();
        });
    }

    cancelDecoration() {
        if (this.decorationFrame != null) this.document.defaultView?.cancelAnimationFrame(this.decorationFrame);
        this.decorationFrame = null;
    }

    syncButtonState() {
        if (!this.active || this.decoratedBusy === this.busy) return;
        const disabled = !this.context() || this.busy;
        for (const button of this.nodes) {
            if (!button.isConnected) continue;
            if (button.disabled !== disabled) button.disabled = disabled;
            if (button.getAttribute('aria-disabled') !== String(disabled)) button.setAttribute('aria-disabled', String(disabled));
            if (button.tabIndex !== (disabled ? -1 : 0)) button.tabIndex = disabled ? -1 : 0;
        }
        this.decoratedBusy = this.busy;
    }

    decorate() {
        if (!this.started || !this.active || presetPanelHidden(this.manager, this.document)) return;
        this.cancelDecoration();
        this.needsDecoration = false;
        this.note('decorate');
        this.closeMenu();
        for (const node of this.nodes) if (!node.isConnected) { node.claContext = null; this.nodes.delete(node); }
        const list = this.manager?.listElement;
        if (!list?.isConnected) {
            this.groups.clear(); this.selection.exit(); this.selection.attach(null); this.rowIndex.clear();
            this.decoratedRows = this.decoratedContext = null;
            return;
        }
        if (this.selection.mode && !this.selection.current()) this.selection.exit();
        this.groups.render();
        const context = this.context();
        if (this.pending && !this.current(this.pending.context)) this.discardDraft();
        const rows = this.rows();
        this.rowIndex.accept();
        this.selection.attach(list);
        // Busy/confirmation transitions need only button state, not new DOM.
        if (this.decoratedRows === rows && this.decoratedBusy === this.busy && this.current(this.decoratedContext)) return;
        this.decoratedRows = rows; this.decoratedBusy = this.busy; this.decoratedContext = context;
        for (const row of rows.values()) {
            let button = row.querySelector(OWN);
            if (!button) {
                const controls = row.querySelector('.prompt_manager_prompt_controls');
                if (!controls) continue;
                // Match the native pencil/toggle span controls rather than
                // inheriting the theme's framed .menu_button appearance.
                button = this.document.createElement('span');
                button.className = 'cla-preset-entry-more fa-solid fa-ellipsis fa-xs';
                button.dataset.claPresetAction = 'menu';
                button.setAttribute('role', 'button');
                button.title = '条目操作：插入、复制、移出或删除';
                button.setAttribute('aria-label', button.title);
                button.setAttribute('aria-haspopup', 'menu');
                button.setAttribute('aria-expanded', 'false');
                controls.prepend(button);
                this.nodes.add(button);
            }
            const disabled = !context || this.busy;
            if (button.disabled !== disabled) button.disabled = disabled;
            if (button.getAttribute('aria-disabled') !== String(disabled)) button.setAttribute('aria-disabled', String(disabled));
            if (button.tabIndex !== (disabled ? -1 : 0)) button.tabIndex = disabled ? -1 : 0;
            // Read current context on activation; row buttons never retain a preset array.
        }
    }

    openMenu(button, id) {
        const context = this.context();
        if (!this.current(context) || this.busy) return;
        const prompt = this.manager.getPromptById(id);
        if (!prompt) return;
        const menu = this.document.createElement('div');
        menu.className = 'cla-preset-entry-menu';
        menu.setAttribute('role', 'menu');
        const position = this.document.createElement('small');
        position.textContent = `原始位置：第 ${context.order.findIndex(item => item.identifier === id) + 1} 项`;
        menu.append(position);
        const picking = this.selection.mode && this.selection.selected.size > 0;
        const actions = [['before', '在上方新建'], ['after', '在下方新建'], ['copy', '复制到下方'],
            ['remove', '移出当前列表'], ['delete', '永久删除条目'],
            ['group', picking ? `用已选 ${this.selection.selected.size} 项新建分组` : '从这里开始新建分组']];
        for (const [action, label] of actions) {
            const item = this.button(label, action);
            item.setAttribute('role', 'menuitem');
            item.claContext = context;
            item.dataset.claPromptId = id;
            if (action === 'copy') item.disabled = !!prompt.marker;
            if (action === 'remove' || action === 'delete') {
                item.disabled = prompt.marker === true || prompt.system_prompt !== false || !this.manager.isPromptDeletionAllowed?.(prompt);
                if (item.disabled) item.title = '酒馆内置条目受保护';
            }
            menu.append(item);
        }
        this.showMenu(menu, button);
    }

    showMenu(menu, button) {
        // SillyTavern closes unpinned drawers on an outside press. This menu
        // lives under body for viewport positioning but belongs to its drawer.
        for (const type of ['mousedown', 'touchstart']) menu.addEventListener(type, event => event.stopPropagation());
        this.document.body.append(menu);
        this.menu = menu;
        this.menuButton = button;
        this.document.addEventListener('scroll', this.onMenuScroll, true);
        this.document.defaultView?.addEventListener('resize', this.closeMenu);
        button.setAttribute('aria-expanded', 'true');
        const rect = button.getBoundingClientRect();
        this.menuAnchorRect = { top: rect.top, left: rect.left };
        const viewport = this.document.documentElement;
        const width = menu.offsetWidth;
        const height = menu.offsetHeight;
        menu.style.left = `${Math.max(8, Math.min(rect.right - width, viewport.clientWidth - width - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, viewport.clientHeight - height - 8))}px`;
        menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    }

    closeMenu() {
        if (!this.menu) return;
        this.menuAnchorRect = null;
        this.document.removeEventListener('scroll', this.onMenuScroll, true);
        this.document.defaultView?.removeEventListener('resize', this.closeMenu);
        this.menuButton?.setAttribute('aria-expanded', 'false');
        this.menu?.remove();
        this.menu = null;
        this.menuButton = null;
    }

    onKey(event) {
        const trigger = event.target?.closest?.('.cla-preset-entry-more');
        if (trigger && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!trigger.disabled) trigger.click();
            return;
        }
        if (event.key === 'Escape' && this.menu) {
            const button = this.menuButton;
            this.closeMenu();
            button?.focus({ preventScroll: true });
            event.stopPropagation();
        }
    }

    onClick(event) {
        const target = event.target?.closest?.('button, [id], .prompt-manager-edit-action');
        const save = event.target?.closest?.(`[id="${this.manager.configuration.prefix}prompt_manager_popup_entry_form_save"]`);
        if (save && this.pending && save.dataset.pmPrompt === this.pending.prompt.identifier) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!this.busy) void this.saveDraft();
            return;
        }
        const button = event.target?.closest?.(OWN);
        // Folder trigger clicks pass through the list's touch-swipe guard.
        if (button?.dataset.claPresetAction === 'folder-menu') return;
        if (!button) {
            if (this.menu?.contains(event.target)) return;
            this.closeMenu();
            // The native editor owns all ordinary edits, creation and closing.
            if (target && (target.matches?.('.prompt-manager-edit-action') || /prompt_manager_(popup.*(close|reset)|footer)/.test(target.id))) this.pending = null;
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (button.disabled || this.busy) return;
        const action = button.dataset.claPresetAction;
        const id = button.dataset.claPromptId || button.closest(ROW)?.dataset.pmIdentifier;
        const context = button.dataset.claPresetAction === 'menu' ? this.context() : button.claContext;
        const wasOpen = this.menuButton === button;
        this.closeMenu();
        if (action.startsWith('folder-')) {
            this.groups.handleFolderAction(action, button);
            return;
        }
        if (!this.current(context)) return;
        if (action === 'menu') { if (!wasOpen) this.openMenu(button, id); return; }
        if (action === 'group') { this.selection.startGroup(context, id); return; }
        if (action === 'remove' || action === 'delete') void this.deleteEntry(context, id, action === 'delete');
        else this.openDraft(context, id, action);
    }

    openDraft(context, id, action) {
        if (!this.current(context) || this.busy || this.isGenerating()) {
            globalThis.toastr?.info?.('请先等待生成结束再编辑条目', 'CloudMoon · 云月 · 加速');
            return;
        }
        const source = id ? this.manager.getPromptById(id) : null;
        if (id && (!source || !context.order.some(item => item.identifier === id))) return;
        if (action === 'copy' && source.marker) return;
        const prompt = action === 'copy' ? structuredClone(source) : { name: '新条目', role: 'system', content: '' };
        Object.assign(prompt, { identifier: this.manager.getUuidv4(), system_prompt: false, marker: false, enabled: false });
        if (action === 'copy') prompt.name = `${source.name || '条目'}（副本）`;
        this.manager.clearEditForm();
        this.manager.clearInspectForm();
        this.manager.loadPromptIntoEditForm(prompt);
        this.pending = { context, prompt, anchor: id, before: action === 'before' };
        this.manager.showPopup();
    }

    async write(changes) {
        // Replace only arrays involved in this operation, and roll back only
        // our untouched replacements if the native writer rejects the save.
        for (const change of changes) {
            change.previous = change.owner[change.key];
            change.expected = [...change.next];
            change.owner[change.key] = change.next;
        }
        try { await this.manager.saveServiceSettings(); }
        catch (error) {
            for (const { owner, key, previous, next, expected } of changes) {
                if (owner[key] === next && next.length === expected.length && next.every((item, i) => item === expected[i])) owner[key] = previous;
            }
            throw error;
        }
    }

    async saveDraft() {
        const draft = this.pending;
        if (!draft || this.busy) return;
        if (!this.current(draft.context) || this.isGenerating()) {
            globalThis.toastr?.warning?.('预设已切换或正在生成，请返回原预设后重新新建；当前草稿未提交', 'CloudMoon · 云月 · 加速');
            return;
        }
        const prompt = structuredClone(draft.prompt);
        this.manager.updatePromptWithPromptEditForm(prompt);
        if (!String(prompt.name || '').trim()) {
            globalThis.toastr?.warning?.('请填写条目名称', 'CloudMoon · 云月 · 加速');
            return;
        }
        const { context, anchor, before } = draft;
        const index = anchor ? context.order.findIndex(item => item.identifier === anchor) : context.order.length;
        if (index < 0 || context.prompts.some(item => item.identifier === prompt.identifier)) return;
        const order = [...context.order];
        order.splice(index + (anchor && !before ? 1 : 0), 0, { identifier: prompt.identifier, enabled: false });
        this.busy = true;
        this.decorate();
        try {
            await this.write([{ owner: context.settings, key: 'prompts', next: [...context.prompts, prompt] }, { owner: context.holder, key: 'order', next: order }]);
            if (this.pending === draft) {
                this.pending = null;
                const button = this.document.getElementById(`${this.manager.configuration.prefix}prompt_manager_popup_entry_form_save`);
                const now = this.context();
                if (this.started && now?.holder === context.holder && now?.order === order
                    && now?.prompts.includes(prompt) && button?.dataset.pmPrompt === prompt.identifier) {
                    const latest = structuredClone(draft.prompt);
                    this.manager.updatePromptWithPromptEditForm(latest);
                    if (JSON.stringify(latest) === JSON.stringify(prompt)) {
                        this.manager.hidePopup();
                        this.manager.clearEditForm();
                    }
                }
            }
            if (this.started && this.context()?.settings === context.settings && this.context()?.prompts.includes(prompt)) this.manager.render(false);
        } catch (error) {
            console.error('[CloudMoon · 云月 · 加速] 新建预设条目保存失败', error);
            globalThis.toastr?.error?.('保存失败，编辑框中的草稿已保留，请重试', 'CloudMoon · 云月 · 加速');
        } finally { this.busy = false; if (this.started) this.decorate(); }
    }

    async deleteEntry(context, id, permanent) {
        if (!this.current(context) || this.busy || this.isGenerating()) return;
        const prompt = this.manager.getPromptById(id);
        if (!prompt || prompt.marker || prompt.system_prompt !== false || !this.manager.isPromptDeletionAllowed?.(prompt)) return;
        this.busy = true;
        this.decorate();
        try {
            const message = permanent
                ? `永久删除“${prompt.name}”？将从本预设的条目库及所有引用列表移除，无法从可用条目中重新添加。`
                : `将“${prompt.name}”移出当前列表？内容保留在可用条目中，可通过原生下拉框重新添加。`;
            if (!await this.confirm(message) || !this.current(context) || this.isGenerating()
                || this.manager.getPromptById(id) !== prompt) return;
            const holders = permanent ? context.orders : [context.holder];
            const changes = holders.filter(holder => holder.order?.some(item => item.identifier === id))
                .map(holder => ({ owner: holder, key: 'order', next: holder.order.filter(item => item.identifier !== id) }));
            if (permanent) changes.push({ owner: context.settings, key: 'prompts', next: context.prompts.filter(item => item !== prompt) });
            await this.write(changes);
            if (this.started && this.context()?.settings === context.settings && this.context()?.orders === context.orders) {
                const save = this.document.getElementById(`${this.manager.configuration.prefix}prompt_manager_popup_entry_form_save`);
                if (save?.dataset.pmPrompt === id && this.context()?.holder === context.holder) {
                    this.manager.hidePopup();
                    this.manager.clearEditForm();
                }
                this.manager.render(false);
            }
        } catch (error) {
            console.error('[CloudMoon · 云月 · 加速] 删除预设条目保存失败', error);
            globalThis.toastr?.error?.('条目保存失败，请检查当前列表后重试', 'CloudMoon · 云月 · 加速');
        } finally { this.busy = false; if (this.started) this.decorate(); }
    }

    resume({ dirty = false } = {}) {
        if (!this.started || this.active || presetPanelHidden(this.manager, this.document)) return;
        this.active = true; this.note('starts');
        this.selection.start();
        this.document.addEventListener('click', this.onClick, true);
        this.document.addEventListener('keydown', this.onKey, true);
        // A refresh deferred during generation still leaves the current preset
        // view on screen. Rebind it while the native rebuild waits.
        const reuseView = !dirty || (this.panelAdapter.isGenerating() && this.groups.key === this.groups.context()?.key);
        const restored = reuseView && this.groups.restoreView();
        if (restored && !this.needsDecoration) {
            this.selection.attach(this.manager.listElement);
            if (this.decoratedBusy !== this.busy) {
                const disabled = !this.context() || this.busy;
                for (const button of this.manager.listElement.querySelectorAll('[data-cla-preset-action="menu"]')) {
                    button.disabled = disabled; button.setAttribute('aria-disabled', String(disabled)); button.tabIndex = disabled ? -1 : 0;
                }
                this.decoratedBusy = this.busy;
            }
        }
        else if (reuseView) this.decorate();
    }

    discardDraft() {
        const save = this.document?.getElementById(`${this.manager?.configuration?.prefix}prompt_manager_popup_entry_form_save`);
        if (this.pending && save?.dataset.pmPrompt === this.pending.prompt.identifier) {
            this.manager.hidePopup(); this.manager.clearEditForm();
        }
        this.pending = null;
    }

    suspend() {
        this.cancelDecoration();
        if (!this.active) return;
        this.active = false; this.note('stops');
        this.closeMenu(); this.discardDraft();
        this.document?.removeEventListener('click', this.onClick, true);
        this.document?.removeEventListener('keydown', this.onKey, true);
        this.selection.stop(); this.groups.suspend();
        for (const node of this.nodes) node.claContext = null;
        this.nodes.clear(); this.rowIndex.clear();
        this.decoratedRows = this.decoratedContext = null;
    }

    setDebug(enabled) {
        this.debug = enabled ? { initializations: Number(this.started), starts: Number(!!this.active), stops: 0, observerCallbacks: 0, visibilityObserverCallbacks: 0, visibilityEvents: 0, statusObserverCallbacks: 0, nativeListRenders: 0, decorate: 0, render: 0,
            scans: 0, lastScanEntries: 0, totalScanEntries: 0, nativeStatusBatches: 0, ignoredStatusBatches: 0 } : null;
        return this.getLifecycleDiagnostics();
    }
    note(key) { if (this.debug) this.debug[key]++; }
    noteScan(entries) {
        if (!this.debug) return;
        this.debug.scans++; this.debug.lastScanEntries = entries; this.debug.totalScanEntries += entries;
    }
    getLifecycleDiagnostics() {
        if (!this.debug) return { debug: false, started: this.started, active: !!this.active };
        const { groups: g, selection: s } = this;
        // Collected only on explicit request. Count unique nodes in module-owned
        // indexes, excluding native manager/document ownership and weak keys.
        const refs = new Set([...this.nodes, ...g.rowMembership.keys(), ...g.rowStyles.keys(), ...g.sortRecords.keys(),
            ...g.boundControls, ...s.marked, ...(this.rowIndex.rows?.values() || [])]);
        for (const record of g.folderNodes.values()) for (const value of Object.values(record)) if (value?.nodeType) refs.add(value);
        for (const node of [g.list, g.root, g.search, g.feedback, g.statusFilter, g.automaticSubgroups, g.groupViewButton, g.rawViewButton,
            s.list, s.eventList, this.menu, this.menuButton]) if (node) refs.add(node);
        return { debug: true, started: this.started, active: !!this.active, ...this.debug,
            activeObservers: Number(!!g.statusObserver) + Number(!!g.groupedDrag?.drawerObserver) + Number(!!g.nameFit?.observer) + Number(!!g.nameFit?.visibility),
            visibilityObservers: Number(!!this.panelAdapter?.observer),
            pendingTimers: [g.multiDragTimer, g.foldMotion?.timer, g.groupedDrag?.hold?.timer, s.timer].filter(id => id != null).length,
            pendingFrames: Number(hasPresetAnchor(this.document)) + Number(this.decorationFrame != null) + Number(this.groups.nameFit?.frame != null),
            pendingReplay: !!this.panelAdapter?.queued,
            domReferences: refs.size, folders: g.folderNodes.size, rows: g.rowMembership.size,
            actionNodes: this.nodes.size, rowIndex: this.rowIndex.rows?.size || 0,
            layoutCached: !!g.layoutCache.layout, searchCache: g.searchSnapshot?.length || 0,
            selecting: s.selected.size, dragPrepared: !!g.groupedDrag?.state,
        };
    }

    stop() {
        this.suspend();
        ++this.generation;
        this.starting = null;
        this.started = false;
        this.needsDecoration = false;
        this.closeMenu();
        this.document?.removeEventListener('click', this.onClick, true);
        this.document?.removeEventListener('keydown', this.onKey, true);
        this.panelAdapter?.stop();
        this.panelAdapter = null;
        this.releaseRender?.(); this.releaseDraggable?.();
        this.releaseRender = this.releaseDraggable = null;
        this.discardDraft();
        this.selection.stop();
        this.groups.stop();
        for (const node of this.manager?.listElement?.querySelectorAll?.(OWN) || this.nodes) { node.claContext = null; node.remove(); }
        this.nodes.clear();
        this.rowIndex.clear();
        this.decoratedRows = this.decoratedContext = null;
    }
}
