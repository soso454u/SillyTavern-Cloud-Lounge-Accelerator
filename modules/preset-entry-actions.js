import { PresetEntryGroups } from './preset-entry-groups.js';
import { PresetEntrySelection } from './preset-entry-selection.js';
import { PresetPanelAdapter } from '../adapters/preset-panel.js';
import { PresetRowIndex } from './preset-row-index.js';
import { hookPresetMethod } from './preset-method-hooks.js';
import { withPresetHandleBatch } from './preset-sortable-setup.js';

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

    async start() {
        if (this.started) return true;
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
                    adapter.rowIndex.clear();
                    adapter.decorate();
                }
                return result;
            });
            // Native render resets Sortable AFTER awaiting list decoration.
            // Reapply capture protection before the next Touch Punch event.
            const makeDraggable = manager.makeDraggable;
            if (typeof makeDraggable === 'function') {
                this.releaseDraggable = hookPresetMethod(manager, 'makeDraggable', (original, args) => {
                    const result = withPresetHandleBatch(manager.listElement, () => original(...args));
                    if (adapter.started && adapter.generation === generation) {
                        adapter.groups.groupedDrag?.reconcile();
                        if (adapter.groups.rawOrder) adapter.groups.protectSortable(manager.listElement,
                            Boolean(adapter.groups.query || adapter.groups.filter !== 'all'));
                    }
                    return result;
                });
            }
            this.started = true;
            this.panelAdapter = new PresetPanelAdapter({ manager, documentRef: this.document, onHidden: () => {
                this.closeMenu();
                this.selection.exit();
                this.groups.clear({ preserveView: true });
                for (const node of this.nodes) { node.claContext = null; node.remove(); }
                this.nodes.clear();
                this.rowIndex.clear();
                this.decoratedRows = this.decoratedContext = null;
                this.selection.attach(null);
            } });
            this.panelAdapter.start();
            this.selection.start();
            this.document.addEventListener('click', this.onClick, true);
            this.document.addEventListener('keydown', this.onKey, true);
            this.groups.start();
            this.decorate();
            return true;
        } catch (error) {
            console.debug('[Cloud Lounge Accelerator] 预设条目工具不可用', error);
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
        return this.started && !!context && !!now && now.settings === context.settings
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

    decorate() {
        if (this.panelAdapter?.isHidden()) return;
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
            if (!this.current(button.claContext)) button.claContext = context;
        }
    }

    openMenu(button, id) {
        const context = button.claContext;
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
        const context = button.claContext;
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
            globalThis.toastr?.info?.('请先等待生成结束再编辑条目', '云酒馆加速器');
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
            globalThis.toastr?.warning?.('预设已切换或正在生成，请返回原预设后重新新建；当前草稿未提交', '云酒馆加速器');
            return;
        }
        const prompt = structuredClone(draft.prompt);
        this.manager.updatePromptWithPromptEditForm(prompt);
        if (!String(prompt.name || '').trim()) {
            globalThis.toastr?.warning?.('请填写条目名称', '云酒馆加速器');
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
            console.error('[Cloud Lounge Accelerator] 新建预设条目保存失败', error);
            globalThis.toastr?.error?.('保存失败，编辑框中的草稿已保留，请重试', '云酒馆加速器');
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
            console.error('[Cloud Lounge Accelerator] 删除预设条目保存失败', error);
            globalThis.toastr?.error?.('条目保存失败，请检查当前列表后重试', '云酒馆加速器');
        } finally { this.busy = false; if (this.started) this.decorate(); }
    }

    getLifecycleDiagnostics() {
        const { groups, selection } = this;
        return {
            folders: groups.folderNodes.size, rows: groups.rowMembership.size, actionNodes: this.nodes.size,
            dragPrepared: Boolean(groups.groupedDrag?.state), folderHold: Boolean(groups.groupedDrag?.hold),
            selecting: selection.selected.size, selectionHold: Boolean(selection.gesture),
            foldAnimations: groups.foldMotion?.records.length ?? 0,
        };
    }

    stop() {
        ++this.generation;
        this.started = false;
        this.closeMenu();
        this.document?.removeEventListener('click', this.onClick, true);
        this.document?.removeEventListener('keydown', this.onKey, true);
        this.panelAdapter?.stop();
        this.panelAdapter = null;
        this.releaseRender?.(); this.releaseDraggable?.();
        this.releaseRender = this.releaseDraggable = null;
        // Do not let a canceled plugin draft fall through to native creation.
        const save = this.document?.getElementById(`${this.manager?.configuration?.prefix}prompt_manager_popup_entry_form_save`);
        if (this.pending && save?.dataset.pmPrompt === this.pending.prompt.identifier) {
            this.manager.hidePopup();
            this.manager.clearEditForm();
        }
        this.pending = null;
        this.selection.stop();
        this.groups.stop();
        for (const node of this.nodes) { node.claContext = null; node.remove(); }
        this.nodes.clear();
        this.rowIndex.clear();
        this.decoratedRows = this.decoratedContext = null;
    }
}
