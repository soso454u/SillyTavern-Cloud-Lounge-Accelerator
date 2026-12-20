import { PresetGroupedDrag } from './preset-grouped-drag.js';
import { PresetFoldMotion } from './preset-fold-motion.js';
import { PresetNameFit } from './preset-name-fit.js';
import { PRESET_GROUPS_KEY, PRESET_GROUPS_SCHEMA, PresetLayoutCache } from './preset-folder-model.js';

// Records belong to their live view nodes. Weak keys cannot keep a replaced
// native list/toolbar alive; the module drops all strong node indexes on pause.
const folderRecords = new WeakMap();
const toolbarRecords = new WeakMap();
const filteredStyles = new WeakMap();
const controlBindings = new WeakMap();
const unassignedRecords = new WeakMap();

// This is the existing preset organizer, using the same extension-settings key.
// It owns metadata and display only; all native writes belong to entry actions.
export class PresetEntryGroups {
    constructor({ host, extensionSettings = {}, saveSettings = () => {}, getPresetName = () => '' }) {
        Object.assign(this, { host, extensionSettings, saveSettings, getPresetName });
        this.folderNodes = new Map(); this.rowMembership = new Map(); this.rowStyles = new Map(); this.sortRecords = new Map(); this.rawOrder = false; this.query = ''; this.filter = 'all'; this.searchFolders = new Map();
        this.layoutCache = new PresetLayoutCache();
        this.boundControls = new Set();
        this.unassignedNodes = new Map();
        // Session undo belongs to the native order array. Weak keys release
        // obsolete presets; snapshots contain only identifiers and booleans.
        this.folderRestore = new WeakMap();
    }
    start() {
        const saved = this.extensionSettings[PRESET_GROUPS_KEY];
        if (!saved || saved.schema === PRESET_GROUPS_SCHEMA) return;
        // Old manual folders and recognition rules cannot influence paired sections.
        this.writeSettings({ schema: PRESET_GROUPS_SCHEMA, expandedByPreset: {} });
    }
    context() {
        const native = this.host.context(), name = this.getPresetName();
        return native && name ? { ...native, key: JSON.stringify(['openai', name, native.characterId]), presetName: name } : null;
    }
    valid(context) { return !!context && this.host.current(context) && this.context()?.key === context.key; }
    entries(context, byId = new Map(context.prompts.map(prompt => [prompt.identifier, prompt]))) {
        return context.order.map(item => byId.get(item.identifier)).filter(Boolean);
    }
    presetKey(context) { return JSON.stringify(['openai', context.presetName]); }
    meta(context) {
        const saved = this.extensionSettings[PRESET_GROUPS_KEY];
        const item = saved?.schema === PRESET_GROUPS_SCHEMA ? saved.presets?.[this.presetKey(context)] : null;
        return {
            ...item,
            names: { ...(item?.names || {}) }, manual: (item?.manual || []).map(group => ({ ...group })), hidden: [...(item?.hidden || [])],
            showMarkers: item?.showMarkers === true,
            automaticSubgroups: item?.automaticSubgroups === true,
            autoContinue: item?.autoContinue === true,
            fitNames: item?.fitNames === true,
            compactRows: item?.compactRows !== false,
            compactDensity: ['light', 'medium', 'tight'].includes(item?.compactDensity) ? item.compactDensity : 'medium',
        };
    }
    saveMeta(context, meta, { expand } = {}) {
        const previous = this.extensionSettings[PRESET_GROUPS_KEY];
        const base = previous?.schema === PRESET_GROUPS_SCHEMA ? previous : { schema: PRESET_GROUPS_SCHEMA, expandedByPreset: {} };
        const key = this.presetKey(context);
        const next = { ...base, presets: { ...base.presets, [key]: { ...base.presets?.[key], ...meta } } };
        if (expand) {
            const expanded = this.expanded(context);
            expanded.add(expand);
            next.expandedByPreset = { ...base.expandedByPreset, [context.key]: [...expanded] };
        }
        this.writeSettings(next);
    }
    async ask(title, value) {
        if (this.host.prompt) { const result = await this.host.prompt(title, value); return typeof result === 'string' ? result : null; }
        return globalThis.prompt?.(title, value) ?? null;
    }
    async renameFolder(folder) {
        const context = this.context(); if (!this.valid(context)) return;
        const value = await this.ask(`分组显示名（留空恢复「${folder.original}」）`, folder.name);
        if (value === null || !this.valid(context)) return;
        const meta = this.meta(context), name = value.trim().slice(0, 60);
        const sourceId = folder.sourceId || folder.id;
        const manual = meta.manual.find(group => JSON.stringify([group.start, group.end]) === sourceId);
        if (manual) manual.name = name || manual.name;
        else if (name && name !== folder.original) meta.names[sourceId] = name; else delete meta.names[sourceId];
        this.saveMeta(context, meta); this.render();
    }
    createGroup(ids) {
        const context = this.context(); if (!this.valid(context)) throw new Error('预设已切换');
        const order = context.order.map(item => item.identifier).filter(id => ids.has(id));
        if (!order.length) throw new Error('请先长按或右键条目名称，选择连续范围的起止条目');
        this.assertNewRange(context, order[0], order.at(-1));
        return this.ask('新分组名称（从第一个选中条目到最后一个，包含中间未选中的条目）', '新分组').then(value => {
            if (value === null || !this.valid(context)) return false;
            this.assertNewRange(context, order[0], order.at(-1));
            const meta = this.meta(context);
            meta.manual.push({ start: order[0], end: order.at(-1), name: value.trim().slice(0, 60) || '新分组' });
            this.saveMeta(context, meta); this.render(); return true;
        });
    }
    assertNewRange(context, start, end) {
        const meta = this.meta(context), id = JSON.stringify([start, end]);
        const layout = this.layoutCache.get(this.entries(context), meta, context.key);
        if (meta.manual.some(group => (group.start === start && group.end === end) || (group.start === end && group.end === start))
            || layout.some(folder => folder.id === id || folder.sourceId === id)) throw new Error('该范围已有分组，请在分类菜单中改名');
        const positions = new Map(context.order.map((entry, index) => [entry.identifier, index]));
        const a = positions.get(start), b = positions.get(end);
        for (const group of meta.manual) {
            const first = positions.get(group.start), last = positions.get(group.end);
            if (first === undefined || last === undefined) continue;
            const c = Math.min(first, last), d = Math.max(first, last);
            if ((a < c && c <= b && b < d) || (c < a && a <= d && d < b)) throw new Error('范围与已有手动分组交叉，请选择完整分组或其内部的连续范围');
        }
    }
    async createSubgroup(context, folderId) {
        const record = this.folderNodes.get(folderId);
        if (!record || record.ids.length < 2 || !this.valid(context)) return false;
        const fields = this.node('div', '', 'cla-preset-subgroup-fields');
        fields.append(this.node('strong', `从「${record.folder.name}」中划出独立分区`));
        const name = this.input('分区名称');
        name.maxLength = 60;
        const prompts = new Map(this.entries(context).map(entry => [entry.identifier, entry.name]));
        const options = record.ids.map((id, index) => [id, `${index + 1}. ${prompts.get(id) || '未命名条目'}`]);
        const start = this.select(options, '起始条目');
        const end = this.select(options, '结束条目');
        for (const [label, control] of [['名称', name], ['起始条目', start], ['结束条目', end]]) {
            const field = this.node('label');
            field.append(this.node('span', label), control);
            fields.append(field);
        }
        if (!await this.host.confirm(fields, { okButton: '新建' }) || !this.valid(context)) return false;
        const current = this.folderNodes.get(folderId);
        if (!current) return false;
        const positions = new Map(current.ids.map((id, index) => [id, index]));
        const first = positions.get(start.value), last = positions.get(end.value);
        if (first === undefined || last === undefined) throw new Error('分类范围已变化，请重新选择');
        if (first > last) throw new Error('请选择起始条目或后续条目作为结束');
        if (first === 0 && last === current.ids.length - 1) throw new Error('新分区范围需小于当前分区');
        this.assertNewRange(context, start.value, end.value);
        const meta = this.meta(context);
        meta.manual.push({ start: start.value, end: end.value, name: name.value.trim() || '新分区' });
        this.saveMeta(context, meta, { expand: folderId });
        this.searchFolders.delete(folderId);
        this.render();
        return true;
    }
    removeGroup(folder) {
        const context = this.context(); if (!this.valid(context)) return;
        const meta = this.meta(context);
        const before = meta.manual.length, sourceId = folder.sourceId || folder.id;
        meta.manual = meta.manual.filter(group => JSON.stringify([group.start, group.end]) !== sourceId);
        if (meta.manual.length === before && !meta.hidden.includes(sourceId)) meta.hidden.push(sourceId);
        delete meta.names[sourceId];
        this.saveMeta(context, meta); this.render();
    }
    folders() { return [...this.folderNodes.values()].filter(r => r.folder && r.element.isConnected).map(r => r.folder); }
    async moveEntries(ids, target) {
        const context = this.host.context(), gctx = this.context();
        if (!context || !this.valid(gctx) || this.host.busy) return false;
        let anchor, before = false;
        if (target.folder) {
            const folder = target.folder, [startId, endId] = JSON.parse(folder.id);
            if (ids.has(startId) || ids.has(endId)) throw new Error('不能把分组的首尾条目移进自己');
            // Name-series and one-sided groups would not survive new members,
            // so pin their current range as a manual group first.
            if (!folder.manual && folder.rank !== 2) {
                const meta = this.meta(gctx);
                meta.manual.push({ start: startId, end: endId, name: folder.name });
                this.saveMeta(gctx, meta);
            }
            anchor = endId; before = folder.rank === 2 && !folder.manual;
        } else if (target.before) { anchor = target.before; before = true; } else anchor = target.after;
        if (ids.has(anchor)) throw new Error('目标不能是已选条目');
        const picked = context.order.filter(item => ids.has(item.identifier));
        if (!picked.length) return false;
        const rest = context.order.filter(item => !ids.has(item.identifier));
        const at = rest.findIndex(item => item.identifier === anchor);
        if (at < 0) return false;
        const order = [...rest.slice(0, at + (before ? 0 : 1)), ...picked, ...rest.slice(at + (before ? 0 : 1))];
        if (order.every((item, index) => item === context.order[index])) return false;
        if (!before && target.folder) {
            const meta = this.meta(gctx), group = meta.manual.find(g => g.start === JSON.parse(target.folder.id)[0]);
            if (group) { group.end = picked.at(-1).identifier; this.saveMeta(gctx, meta); }
        }
        this.host.busy = true;
        try {
            await this.host.write([{ owner: context.holder, key: 'order', next: order }]);
            this.host.manager.render(false);
            return true;
        } finally { this.host.busy = false; }
    }
    // In multi-select, dragging the ☰ of a selected row brings the other
    // selected rows along after the native drag has saved.
    watchMultiDrag(list) {
        const jquery = globalThis.jQuery || globalThis.$;
        if (this.multiDragList?.[0] === list || !jquery) return;
        this.clearMultiDrag();
        this.multiDragList = jquery(list);
        this.multiDragList.on('sortstop.claMultiDrag', (event, ui) => {
            if (!this.rawOrder) return;
            const id = ui?.item?.[0]?.dataset?.pmIdentifier, selection = this.host.selection;
            if (!id || !selection?.mode || !selection.selected.has(id) || selection.selected.size < 2) return;
            const context = this.context();
            if (!context) return;
            const ids = new Set(selection.selected);
            clearTimeout(this.multiDragTimer);
            this.multiDragTimer = setTimeout(() => {
                this.multiDragTimer = null;
                if (!this.rawOrder || this.list !== list || !this.valid(context)) return;
                this.run(async () => {
                    const order = this.host.context()?.order.map(item => item.identifier) || [];
                    const at = order.indexOf(id); if (at < 0) return;
                    const after = order.slice(0, at).reverse().find(x => !ids.has(x));
                    const before = order.slice(at + 1).find(x => !ids.has(x));
                    if (!after && !before) return;
                    // Keep the dragged row's slot: others gather around it in original order.
                    if (await this.moveEntries(ids, after ? { after } : { before })) selection.exit();
                });
            }, 0);
        });
    }
    clearMultiDrag() {
        this.multiDragList?.off('sortstop.claMultiDrag');
        this.multiDragList = null;
        clearTimeout(this.multiDragTimer);
        this.multiDragTimer = null;
    }
    expanded(context) {
        const saved = this.extensionSettings[PRESET_GROUPS_KEY];
        return new Set(saved?.schema === PRESET_GROUPS_SCHEMA ? saved.expandedByPreset?.[context.key] : []);
    }
    writeSettings(value) {
        const previous = this.extensionSettings[PRESET_GROUPS_KEY];
        this.extensionSettings[PRESET_GROUPS_KEY] = value;
        try {
            this.saveSettings();
        } catch (error) {
            this.extensionSettings[PRESET_GROUPS_KEY] = previous;
            throw error;
        }
    }
    node(tag, text, className) {
        const node = this.host.document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; return node;
    }
    run(action) {
        const fail = error => { if (this.feedback) this.feedback.textContent = error.message; globalThis.toastr?.warning?.(error.message, '预设分类'); };
        try { const result = action(); if (result?.then) result.catch(fail); else if (this.feedback) this.feedback.textContent = ''; } catch (error) { fail(error); }
    }
    button(label, action, className = 'menu_button') {
        const button = this.node('button', label, className); button.type = 'button';
        this.listen(button, 'click', event => { event.preventDefault(); event.stopPropagation(); this.run(action); }); return button;
    }
    handleFolderAction(action, button) {
        const context = button.claGroupContext;
        const record = this.folderNodes.get(button.dataset.claFolderId);
        if (!record?.element.isConnected || record.element.hidden || !this.valid(context)) return;
        this.run(() => {
            if (action === 'folder-enable' || action === 'folder-disable') return this.setFolderEnabled(context, record, action === 'folder-enable');
            if (action === 'folder-restore') return this.setFolderEnabled(context, record, null);
            if (action === 'folder-create-child') return this.createSubgroup(context, record.folder.id);
            if (action === 'folder-rename') return this.renameFolder(record.folder);
            if (action === 'folder-remove') return this.removeGroup(record.folder);
        });
    }
    folderRestoreState(context, record) {
        return this.folderRestore.get(context.order)?.get(context.key)?.get(record.folder.id);
    }
    rememberFolderState(context, record, state) {
        let scopes = this.folderRestore.get(context.order);
        if (!scopes) this.folderRestore.set(context.order, scopes = new Map());
        let folders = scopes.get(context.key);
        if (!folders) scopes.set(context.key, folders = new Map());
        if (state) folders.set(record.folder.id, state);
        else folders.delete(record.folder.id);
    }
    async setFolderEnabled(context, record, enabled) {
        if (!this.valid(context) || this.host.busy) return;
        if (this.host.isGenerating?.()) throw new Error('请先等待生成结束再切换整组条目');
        const restoring = enabled === null;
        const previousState = restoring ? this.folderRestoreState(context, record) : null;
        if (restoring && !previousState) return;
        const ids = new Set(record.ids);
        const members = context.order.filter(item => ids.has(item.identifier));
        const target = new Map(restoring ? previousState : members.map(item => [item.identifier, enabled]));
        const changed = members.filter(item => target.has(item.identifier) && !!item.enabled !== target.get(item.identifier));
        if (!changed.length) {
            if (restoring) this.rememberFolderState(context, record, null);
            return;
        }
        const before = members.map(item => [item.identifier, !!item.enabled]);
        const restoreStore = this.folderRestore;
        const manager = this.host.manager, counts = manager.tokenHandler?.getCounts?.();
        const rows = this.host.rows();
        const snapshots = changed.map(item => {
            const row = rows.get(item.identifier), cell = row?.querySelector('.prompt_manager_prompt_tokens');
            return { item, previous: item.enabled, next: target.get(item.identifier), row, cell, html: cell?.innerHTML,
                value: cell?.getAttribute('data-pm-tokens'), raw: cell?.getAttribute('data-cla-preset-raw-tokens'),
                hadCount: counts && Object.hasOwn(counts, item.identifier), count: counts?.[item.identifier] };
        });
        const paint = (row, state) => {
            if (!row?.isConnected) return;
            row.classList.toggle(`${manager.configuration.prefix}prompt_manager_prompt_disabled`, !state);
            const toggle = row.querySelector('.prompt-manager-toggle-action');
            toggle?.classList.toggle('fa-toggle-on', state);
            toggle?.classList.toggle('fa-toggle-off', !state);
            toggle?.setAttribute('aria-pressed', String(state));
        };
        this.host.busy = true;
        const wasDisabled = record.more?.disabled;
        if (record.more) record.more.disabled = true;
        try {
            // Keep both the array identity and native execution order. Only
            // changed entries and their native token cache slots are touched.
            for (const { item, next, row, cell } of snapshots) {
                item.enabled = next;
                if (counts) counts[item.identifier] = null;
                paint(row, next);
                if (cell) {
                    cell.dataset.pmTokens = '-'; cell.textContent = '-';
                    cell.removeAttribute('data-cla-preset-raw-tokens');
                }
            }
            await manager.saveServiceSettings();
            // Closing the drawer during a save must not lose undo. A full
            // feature stop replaces the store and rejects late completions.
            if (this.folderRestore === restoreStore) this.rememberFolderState(context, record, restoring ? null : before);
        } catch (error) {
            const current = this.valid(context);
            const currentRows = current ? this.host.rows() : null;
            for (const saved of snapshots) {
                const { item, previous, row, cell } = saved;
                // A concurrent native edit/replacement owns its newer values.
                if (context.holder.order !== context.order || item.enabled !== saved.next) continue;
                item.enabled = previous;
                if (counts && manager.tokenHandler?.getCounts?.() === counts && counts[item.identifier] === null) {
                    if (saved.hadCount) counts[item.identifier] = saved.count;
                    else delete counts[item.identifier];
                }
                if (current) paint(currentRows.get(item.identifier), !!previous);
                if (currentRows?.get(item.identifier) === row && cell?.isConnected && cell.dataset.pmTokens === '-') {
                    cell.innerHTML = saved.html;
                    if (saved.value === null) cell.removeAttribute('data-pm-tokens'); else cell.setAttribute('data-pm-tokens', saved.value);
                    if (saved.raw === null) cell.removeAttribute('data-cla-preset-raw-tokens');
                    else cell.setAttribute('data-cla-preset-raw-tokens', saved.raw);
                }
            }
            throw error;
        } finally {
            this.host.busy = false;
            if (record.more) record.more.disabled = wasDisabled;
            // A native render during the save may have decorated disabled
            // buttons. Restore those buttons without another layout/render.
            this.host.syncButtonState?.();
        }
    }
    openFolderMenu(record, context) {
        const menu = this.node('div', '', 'cla-preset-entry-menu cla-preset-folder-menu');
        menu.setAttribute('role', 'menu');
        const append = (action, label, disabled = false) => {
            const item = this.host.button(label, action);
            item.setAttribute('role', 'menuitem');
            item.dataset.claFolderId = record.folder.id;
            item.claGroupContext = context;
            item.disabled = disabled;
            menu.append(item);
        };
        append('folder-enable', '整组启用');
        append('folder-disable', '整组禁用');
        append('folder-restore', '恢复之前状态', !this.folderRestoreState(context, record));
        append('folder-create-child', '划出独立分区', record.ids.length < 2);
        append('folder-rename', '改名');
        append('folder-remove', '删除分组');
        this.host.showMenu(menu, record.more);
    }
    input(label, type = 'text') { const input = this.node('input', '', 'text_pole'); input.type = type; input.placeholder = label; input.setAttribute('aria-label', label); return input; }
    select(options, label) {
        const select = this.node('select', '', 'text_pole'); select.setAttribute('aria-label', label);
        for (const [value, text] of options) { const option = this.node('option', text); option.value = value; select.append(option); } return select;
    }
    sortable(list) {
        const jquery = globalThis.jQuery || globalThis.$;
        if (!jquery?.fn?.sortable) return null;
        try { return jquery(list).sortable('instance'); } catch { return null; }
    }
    protectSortable(list, grouped) {
        let record = this.sortRecords.get(list);
        if (!record) {
            record = {};
            this.sortRecords.set(list, record);
        }
        const instance = this.sortable(list);
        if (!instance?.options || instance.dragging) return;
        if (record.instance !== instance) { record.instance = instance; record.previous = instance.options.cancel; record.applied = false; }
        if (grouped) {
            if (!record.applied || instance.options.cancel !== '*') record.previous = instance.options.cancel;
            if (instance.options.cancel !== '*') instance.option('cancel', '*');
            record.applied = true;
        } else if (record.applied) {
            if (instance.options.cancel === '*') instance.option('cancel', record.previous);
            record.applied = false;
        }
    }
    rowStyle(row, property, value) {
        const styles = this.rowStyles.get(row) || [];
        styles.push({ property, value: row.style.getPropertyValue(property), priority: row.style.getPropertyPriority(property), applied: value });
        this.rowStyles.set(row, styles);
        row.style.setProperty(property, value, 'important');
    }
    setRowFiltered(row, hidden) {
        if (hidden && !row.hasAttribute('data-cla-preset-filtered')) row.dataset.claPresetFiltered = '';
        else if (!hidden && row.hasAttribute('data-cla-preset-filtered')) delete row.dataset.claPresetFiltered;
        if (hidden) {
            if (!this.rowStyles.has(row)) this.rowStyle(row, 'display', 'none');
            else if (row.style.display !== 'none') row.style.setProperty('display', 'none', 'important');
        } else if (this.rowStyles.has(row)) {
            for (const item of this.rowStyles.get(row)) {
                if (item.value) row.style.setProperty(item.property, item.value, item.priority); else row.style.removeProperty(item.property);
            }
            this.rowStyles.delete(row);
        }
    }
    clearDisplay({ preserveFolders = false } = {}) {
        this.nameFit?.destroy(); this.nameFit = null;
        this.foldMotion?.finish(); this.foldMotion = null;
        this.groupedDrag?.destroy(); this.groupedDrag = null;
        this.statusObserver?.disconnect(); this.statusObserver = null;
        for (const record of this.unassignedNodes.values()) record.element.remove();
        this.unassignedNodes.clear();
        for (const node of this.folderNodes.values()) { node.element.remove(); node.end.remove(); node.unassigned?.remove(); }
        if (!preserveFolders) this.folderNodes.clear();
        for (const row of this.rowMembership.keys()) {
            row.classList.remove('cla-preset-fold-hidden');
            delete row.dataset.claPresetMarker;
            delete row.dataset.claPresetAttached;
            delete row.dataset.claPresetStandaloneRow;
        }
        this.rowMembership.clear();
        for (const [row, styles] of this.rowStyles) {
            delete row.dataset.claPresetFiltered;
            for (const { property, value, priority } of styles) {
                if (value) row.style.setProperty(property, value, priority); else row.style.removeProperty(property);
            }
        }
        this.rowStyles.clear(); this.list?.classList.remove('cla-preset-grouped-list', 'cla-preset-readable', 'cla-preset-hide-markers', 'cla-preset-compact');
        if (this.list) delete this.list.dataset.claPresetDensity;
        this.renderedLayout = this.renderedRows = this.renderedView = this.searchSnapshot = null;
    }
    watchStatus(list, context) {
        // The instant native toggle updates the row in place without rebuilding
        // PromptManager. Refresh the filtered display if its state changed.
        const Observer = this.host.document.defaultView?.MutationObserver;
        if (!Observer || !['enabled', 'disabled'].includes(this.filter)) return;
        const disabled = 'completion_prompt_manager_prompt_disabled';
        const scopeKey = context.key;
        this.statusObserver = new Observer(records => {
            this.host.note?.('observerCallbacks'); this.host.note?.('statusObserverCallbacks');
            const current = this.context();
            if (this.list !== list || current?.key !== scopeKey || !this.valid(current)) return;
            const changed = new Set(records.filter(({ target, oldValue }) =>
                target.parentElement === list && target.hasAttribute('data-pm-identifier')
                && target.classList.contains(disabled) !== (oldValue || '').split(/\s+/u).includes(disabled)).map(record => record.target));
            // Toggle adapters change only a native row's status. Do not rebuild
            // sections/toolbar/Sortable in response to that class mutation.
            this.host.note?.(changed.size ? 'nativeStatusBatches' : 'ignoredStatusBatches');
            if (changed.size) this.refreshStatuses(changed);
        });
        this.statusObserver.observe(list, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    }
    setFold(context, ids, folded, anchor) {
        if (!this.valid(context)) return;
        this.ensureMembership();
        const expanded = this.expanded(context);
        for (const id of ids) { if (folded) expanded.delete(id); else expanded.add(id); }
        const searching = !!this.query.trim();
        if (!searching) {
            const previous = this.extensionSettings[PRESET_GROUPS_KEY];
            const expandedByPreset = previous?.schema === PRESET_GROUPS_SCHEMA ? previous.expandedByPreset : {};
            this.writeSettings({ ...(previous?.schema === PRESET_GROUPS_SCHEMA ? previous : {}), schema: PRESET_GROUPS_SCHEMA, expandedByPreset: { ...expandedByPreset, [context.key]: [...expanded] } });
        }
        else for (const id of ids) this.searchFolders.set(id, folded);
        this.foldMotion ??= new PresetFoldMotion(this.list);
        this.foldMotion.update(anchor || this.root, () => {
            for (const id of ids) {
                const record = this.folderNodes.get(id);
                if (record) record.folded = folded;
            }
            this.updateFolds(ids);
        });
    }
    applyCompactLayout({ compactRows, compactDensity }) {
        this.list.classList.toggle('cla-preset-compact', compactRows);
        this.list.dataset.claPresetDensity = compactDensity;
        if (this.compactDensity) this.compactDensity.disabled = !compactRows;
        this.nameFit?.invalidateLayout();
    }
    renderToolbar(list, context, { showMarkers, automaticSubgroups, autoContinue, fitNames, compactRows, compactDensity }) {
        if (!this.root || this.toolbarKey !== context.key) {
            this.root?.remove();
            this.toolbarKey = context.key;
            const scopeKey = context.key;
            const currentScope = () => this.context()?.key === scopeKey;
            this.root = this.node('section', '', 'cla-preset-groups'); this.root.setAttribute('aria-label', '预设分类管理');
            const bar = this.node('div', '', 'cla-preset-group-tools cla-preset-folder-search');
            this.search = this.input('搜索名称或内容', 'search');
            const filter = this.statusFilter = this.select([['all', '全部状态'], ['enabled', '已启用'], ['disabled', '已禁用']], '条目筛选');
            this.listen(this.search, 'input', () => {
                if (!currentScope()) return;
                if (this.query.trim().toLocaleLowerCase() !== this.search.value.trim().toLocaleLowerCase()) this.searchFolders.clear();
                this.query = this.search.value; this.render();
            });
            this.listen(filter, 'change', () => { if (currentScope()) { this.filter = filter.value; this.render(); } });
            bar.append(this.search, filter);
            const views = this.node('div', '', 'cla-preset-group-tools');
            const switchView = raw => {
                if (!currentScope()) return;
                this.rawOrder = raw; this.query = ''; this.filter = 'all'; this.searchFolders.clear(); this.render();
            };
            this.groupViewButton = this.button('分类浏览', () => switchView(false));
            this.rawViewButton = this.button('原始顺序', () => switchView(true));
            const settings = this.node('details', '', 'cla-preset-settings');
            const summary = this.node('summary');
            const chevron = this.node('span', '', 'cla-preset-settings-chevron'); chevron.setAttribute('aria-hidden', 'true');
            summary.append(this.node('span', '折叠操作', 'cla-preset-settings-label'), chevron); settings.append(summary);
            views.append(this.groupViewButton, this.rawViewButton);
            const tools = this.node('div', '', 'cla-preset-group-tools cla-preset-folder-tools');
            const markerVisibility = this.node('label', '', 'cla-preset-group-tools cla-preset-show-markers');
            this.showMarkers = this.node('input');
            this.showMarkers.type = 'checkbox';
            this.listen(this.showMarkers, 'change', () => {
                const ctx = this.context();
                if (!currentScope() || !this.valid(ctx)) return;
                const meta = this.meta(ctx);
                const enabled = this.showMarkers.checked;
                this.run(() => {
                    this.saveMeta(ctx, { ...meta, showMarkers: enabled });
                    this.render();
                });
                this.showMarkers.checked = this.meta(ctx).showMarkers;
            });
            markerVisibility.append(this.showMarkers, this.node('span', '显示分区标记条目'));
            const automatic = this.node('label', '', 'cla-preset-group-tools cla-preset-auto-subgroups');
            automatic.title = '主要分区始终平铺；开启后识别更细的子分区，同样平铺显示';
            this.automaticSubgroups = this.node('input'); this.automaticSubgroups.type = 'checkbox';
            this.listen(this.automaticSubgroups, 'change', () => {
                const ctx = this.context();
                if (!currentScope() || !this.valid(ctx)) return;
                this.run(() => { this.saveMeta(ctx, { ...this.meta(ctx), automaticSubgroups: this.automaticSubgroups.checked }); this.render(); });
                this.automaticSubgroups.checked = this.meta(ctx).automaticSubgroups;
            });
            automatic.append(this.automaticSubgroups, this.node('span', '自动识别子分类'));
            const options = [];
            for (const [key, label, title] of [
                ['autoContinue', '未分区条目自动接续', '默认关闭；开启后接续上一分区，并随该分区折叠和整组操作'],
                ['fitNames', '缩小条目名称以显示全文', '默认关闭；只缩小放不下的条目名称，保持单行，名称很长时文字会较小'],
                ['compactRows', '紧凑条目布局', '收紧两侧留白和条目高度；下方可调整紧凑程度，取消勾选恢复原间距'],
            ]) {
                const option = this.node('label', '', 'cla-preset-group-tools cla-preset-display-option'); option.title = title;
                this[key] = this.node('input'); this[key].type = 'checkbox';
                this.listen(this[key], 'change', () => {
                    const ctx = this.context();
                    if (!currentScope() || !this.valid(ctx)) return;
                    this.run(() => {
                        this.saveMeta(ctx, { [key]: this[key].checked });
                        if (key === 'compactRows') {
                            this.applyCompactLayout(this.meta(ctx));
                        } else {
                            this.render();
                        }
                    });
                    this[key].checked = this.meta(ctx)[key];
                });
                option.append(this[key], this.node('span', label)); options.push(option);
            }
            const densityOption = this.node('label', '', 'cla-preset-group-tools cla-preset-display-option');
            this.compactDensity = this.select([['light', '轻度'], ['medium', '适中'], ['tight', '更紧凑']], '紧凑程度');
            densityOption.title = '调整两侧留白、按钮大小和行高；名称字号由上方的全文显示选项单独控制';
            this.listen(this.compactDensity, 'change', () => {
                const ctx = this.context();
                if (!currentScope() || !this.valid(ctx)) return;
                this.run(() => {
                    this.saveMeta(ctx, { compactDensity: this.compactDensity.value });
                    this.applyCompactLayout(this.meta(ctx));
                });
                this.compactDensity.value = this.meta(ctx).compactDensity;
            });
            densityOption.append(this.node('span', '紧凑程度'), this.compactDensity); options.push(densityOption);
            const toggleAll = folded => {
                if (currentScope()) this.setFold(this.context(), [...this.folderNodes.keys()], folded);
            };
            tools.append(this.button('全部展开', () => toggleAll(false)), this.button('全部折叠', () => toggleAll(true)));
            const create = this.button('新建分组', async () => {
                if (!currentScope()) return;
                const selection = this.host.selection;
                if (await this.createGroup(new Set(selection?.selected))) selection?.exit();
            });
            create.title = '先选择起止条目，将包含中间所有条目；主动拖动会调整酒馆原生顺序';
            tools.append(create);
            tools.append(this.button('恢复已删除的自动分组', () => {
                const ctx = this.context(); if (!this.valid(ctx)) return;
                const meta = this.meta(ctx); meta.hidden = []; this.saveMeta(ctx, meta); this.render();
            }));
            this.feedback = this.node('small', '', 'cla-preset-group-feedback'); this.feedback.setAttribute('role', 'status');
            settings.append(bar, views, markerVisibility, automatic, ...options, tools); this.root.append(settings, this.feedback);
            toolbarRecords.set(this.root, Object.fromEntries(['search', 'statusFilter', 'showMarkers', 'automaticSubgroups', 'autoContinue', 'fitNames', 'compactRows', 'compactDensity', 'groupViewButton', 'rawViewButton', 'feedback'].map(key => [key, this[key]])));
        }
        const toolbarAnchor = list.parentElement?.querySelector('[class$="prompt_manager_header"]') || list;
        if (this.root.parentElement !== toolbarAnchor.parentElement || this.root.nextElementSibling !== toolbarAnchor) toolbarAnchor.before(this.root);
        if (this.search.value !== this.query) this.search.value = this.query;
        if (this.statusFilter.value !== this.filter) this.statusFilter.value = this.filter;
        if (this.showMarkers.checked !== showMarkers) this.showMarkers.checked = showMarkers;
        if (this.automaticSubgroups.checked !== automaticSubgroups) this.automaticSubgroups.checked = automaticSubgroups;
        if (this.autoContinue.checked !== autoContinue) this.autoContinue.checked = autoContinue;
        if (this.fitNames.checked !== fitNames) this.fitNames.checked = fitNames;
        if (this.compactRows.checked !== compactRows) this.compactRows.checked = compactRows;
        if (this.compactDensity.value !== compactDensity) this.compactDensity.value = compactDensity;
        this.compactDensity.disabled = !compactRows;
        for (const [button, pressed] of [[this.groupViewButton, !this.rawOrder], [this.rawViewButton, this.rawOrder]]) {
            if (button.getAttribute('aria-pressed') !== String(pressed)) button.setAttribute('aria-pressed', String(pressed));
        }
    }
    render() {
        if (this.host.active === false) return;
        this.host.note?.('render');
        this.foldMotion?.finish();
        const list = this.host.manager?.listElement, context = this.context();
        if (!list?.isConnected || !context) { this.clear(); return; }
        const drag = this.groupedDrag?.state || this.groupedDrag?.hold;
        if (drag && (!drag.source.isConnected || list !== this.list || !this.valid(drag.context))) this.groupedDrag.finish();
        else if (drag?.active) return;
        if (this.sortable(list)?.dragging) return;
        if (this.key !== context.key || this.list !== list) {
            this.clearMultiDrag();
            this.clearDisplay({ preserveFolders: this.key === context.key && !this.rawOrder });
            if (this.key !== context.key) { this.rawOrder = false; this.query = ''; this.filter = 'all'; this.searchFolders.clear(); }
        }
        if (this.list && this.list !== list) this.protectSortable(this.list, false);
        this.key = context.key; this.list = list;
        for (const element of this.sortRecords.keys()) if (!element.isConnected) {
            this.sortRecords.delete(element);
        }
        // PromptManager may replace every row while reusing the same list and
        // preset. Saved inline styles must not keep those detached trees alive.
        for (const row of this.rowStyles.keys()) if (!list.contains(row)) this.rowStyles.delete(row);
        const byId = new Map();
        for (const prompt of context.prompts) byId.set(prompt.identifier, prompt);
        const entries = this.entries(context, byId);
        this.host.noteScan?.(entries.length);
        const meta = this.meta(context);
        const rows = this.host.rows?.() || new Map([...list.querySelectorAll('[data-pm-identifier]')].map(row => [row.dataset.pmIdentifier, row]));
        const layout = this.rawOrder ? null : this.layoutCache.get(entries, meta, context.key);
        const query = this.query.trim().toLocaleLowerCase(), filtering = !!query || this.filter !== 'all';
        const view = JSON.stringify([this.rawOrder, meta.showMarkers, meta.fitNames, query, this.filter, this.filter === 'all' ? null : context.order.map(item => !!item.enabled)]);
        // Content is deliberately absent from the section key. Search uses
        // fresh content values; counting/editing content cannot retain a stale
        // prompt object or force name-boundary recognition to run again.
        const content = query ? entries.map(prompt => prompt.content) : null;
        const sameContent = !query || (this.searchSnapshot?.length === content.length && content.every((value, i) => value === this.searchSnapshot[i]));
        if (this.renderedRows === rows && this.renderedLayout === layout && this.renderedView === view && sameContent) return;
        this.statusObserver?.disconnect(); this.statusObserver = null;
        this.renderToolbar(list, context, meta);
        if (!list.classList.contains('cla-preset-readable')) list.classList.add('cla-preset-readable');
        const known = new Set(entries.map(prompt => prompt.identifier));
        const extra = [];
        for (const identifier of rows.keys()) {
            if (!known.has(identifier)) extra.push(byId.get(identifier) || { identifier, name: identifier });
        }
        const orderEntries = this.filter === 'all' ? null : new Map(context.order.map(item => [item.identifier, item]));
        const visible = (prompt, groupNames = '') => {
            const id = prompt.identifier;
            return (!query || [prompt.name, prompt.content, groupNames].some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query)))
                && (this.filter !== 'enabled' || !!orderEntries.get(id)?.enabled)
                && (this.filter !== 'disabled' || !orderEntries.get(id)?.enabled);
        };
        if (this.rawOrder) {
            if (this.groupedDrag || this.folderNodes.size) this.clearDisplay();
            if (!list.classList.contains('cla-preset-readable')) list.classList.add('cla-preset-readable');
            for (const prompt of extra.length ? entries.concat(extra) : entries) {
                const row = rows.get(prompt.identifier);
                if (row) this.setRowFiltered(row, !visible(prompt));
            }
        } else {
            if (!list.classList.contains('cla-preset-grouped-list')) list.classList.add('cla-preset-grouped-list');
            list.classList.toggle('cla-preset-hide-markers', !meta.showMarkers && !filtering);
            const displayLayout = extra.length ? layout.concat(extra.map(entry => ({ entry }))) : layout;
            const alive = new Set();
            const endAnchors = new Set();
            const expanded = this.expanded(context);
            const standalone = new Map();
            this.rowMembership.clear();
            const draw = (nodes, ancestors = [], groupNames = '') => {
                let matches = 0;
                for (const node of nodes) {
                    if (node.entry) {
                        const row = rows.get(node.entry.identifier);
                        if (!row) continue;
                        const owner = node.attachedTo && this.folderNodes.get(node.attachedTo);
                        this.rowMembership.set(row, owner ? [node.attachedTo] : ancestors);
                        if (owner && row.dataset.claPresetAttached !== node.attachedTo) row.dataset.claPresetAttached = node.attachedTo;
                        else if (!owner && row.hasAttribute('data-cla-preset-attached')) delete row.dataset.claPresetAttached;
                        if (node.unassignedSection !== undefined) {
                            if (row.dataset.claPresetStandaloneRow !== node.unassignedSection) row.dataset.claPresetStandaloneRow = node.unassignedSection;
                        } else if (row.hasAttribute('data-cla-preset-standalone-row')) delete row.dataset.claPresetStandaloneRow;
                        if (node.marker && !row.hasAttribute('data-cla-preset-marker')) row.dataset.claPresetMarker = '';
                        else if (!node.marker && row.hasAttribute('data-cla-preset-marker')) delete row.dataset.claPresetMarker;
                        const match = visible(byId.get(node.entry.identifier) || node.entry, owner ? owner.folder.name : groupNames);
                        if (node.unassignedSection !== undefined) {
                            if (!standalone.has(node.unassignedSection)) standalone.set(node.unassignedSection, { first: row, matches: 0 });
                            if (match) standalone.get(node.unassignedSection).matches++;
                        }
                        this.setRowFiltered(row, !match);
                        if (owner && match) { owner.matches++; owner.attachedMatches++; owner.filtered = false; }
                        if (match) matches++;
                        continue;
                    }
                    alive.add(node.id);
                    const record = this.drawFolder(node);
                    record.ancestors = ancestors;
                    record.folded = query ? (this.searchFolders.get(node.id) ?? false) : !expanded.has(node.id);
                    const firstEntry = node.id && rows.get(JSON.parse(node.id)[0]);
                    if (firstEntry && record.element.nextElementSibling !== firstEntry) list.insertBefore(record.element, firstEntry);
                    const { ids, subs } = node;
                    record.ids = ids; record.subs = subs; record.folder = node;
                    record.attachedMatches = 0;
                    const firstAttached = rows.get(node.attachedIds[0]);
                    if (firstAttached && record.unassigned?.nextElementSibling !== firstAttached) firstAttached.before(record.unassigned);
                    const lastEntry = rows.get(ids.at(-1));
                    record.hasSpacer = lastEntry && !endAnchors.has(lastEntry);
                    if (lastEntry) endAnchors.add(lastEntry);
                    if (lastEntry && lastEntry.nextElementSibling !== record.end) lastEntry.after(record.end);
                    const childMatches = draw(node.children, [...ancestors, node.id], `${groupNames} ${node.name}`);
                    record.matches = childMatches;
                    record.filtered = filtering && !childMatches;
                    matches += childMatches;
                }
                return matches;
            };
            draw(displayLayout);
            for (const [id, { first, matches }] of standalone) {
                let record = this.unassignedNodes.get(id);
                if (!record) {
                    const element = this.node('li', '未分区条目', 'cla-preset-unassigned');
                    element.dataset.claPresetStandalone = id;
                    record = { element }; this.unassignedNodes.set(id, record); unassignedRecords.set(element, record);
                }
                if (record.element.nextElementSibling !== first) first.before(record.element);
                record.matches = matches;
                if (record.element.hidden !== !matches) record.element.hidden = !matches;
            }
            for (const [id, record] of this.unassignedNodes) if (!standalone.has(id)) {
                record.element.remove(); this.unassignedNodes.delete(id);
            }
            for (const [id, record] of this.folderNodes) {
                if (!alive.has(id)) {
                    record.element.remove(); record.end.remove(); record.unassigned?.remove();
                    this.folderNodes.delete(id);
                }
            }
            this.updateFolds();
        }
        if (!this.host.preparingSortable) this.syncSortable();
        this.watchMultiDrag(list);
        this.renderedRows = rows; this.renderedLayout = layout; this.renderedView = view; this.searchSnapshot = content;
        this.host.rowIndex?.accept();
        for (const node of this.boundControls) if (!node.isConnected) {
            for (const { type, listener } of controlBindings.get(node) || []) node.removeEventListener(type, listener);
            this.boundControls.delete(node);
        }
        this.host.selection?.render(); this.watchStatus(list, context);
        list.classList.toggle('cla-preset-compact', meta.compactRows);
        if (list.dataset.claPresetDensity !== meta.compactDensity) list.dataset.claPresetDensity = meta.compactDensity;
        this.configureNameFit(meta.fitNames);
    }
    syncSortable() {
        const list = this.list;
        if (!list?.isConnected) return;
        if (!this.rawOrder) {
            if (!this.groupedDrag) this.groupedDrag = new PresetGroupedDrag(this, list);
            else this.groupedDrag.reconcile();
        }
        this.protectSortable(list, this.rawOrder && !!(this.query || this.filter !== 'all'));
    }
    configureNameFit(enabled) {
        if (!enabled) { this.nameFit?.destroy(); this.nameFit = null; return; }
        this.nameFit ??= new PresetNameFit(this.list, () => this.host.rows());
        this.nameFit.request();
    }
    refreshStatus(row) { this.refreshStatuses([row]); }
    refreshStatuses(rows) {
        this.ensureMembership();
        const query = this.query.trim().toLocaleLowerCase();
        const prompts = query ? new Map(this.host.context()?.prompts.map(prompt => [prompt.identifier, prompt])) : null;
        const fitting = [];
        for (const row of rows) {
            const ancestors = this.rowMembership.get(row) || [];
            const enabled = !row.classList.contains('completion_prompt_manager_prompt_disabled');
            const match = this.filter === 'enabled' ? enabled : !enabled;
            // A text search is already represented by the current row display.
            // Re-evaluate it using just this prompt and its folder path.
            const prompt = prompts?.get(row.dataset.pmIdentifier);
            const matchesText = !query || [prompt?.name, prompt?.content, ...ancestors.map(id => this.folderNodes.get(id)?.folder.name)]
                .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
            const hidden = !match || !matchesText;
            const wasVisible = !this.rowStyles.has(row);
            this.setRowFiltered(row, hidden);
            const standalone = this.unassignedNodes.get(row.dataset.claPresetStandaloneRow);
            if (standalone) {
                standalone.matches += Number(!hidden) - Number(wasVisible);
                standalone.element.hidden = !standalone.matches;
            }
            for (const id of ancestors) {
                const record = this.folderNodes.get(id);
                record.matches += Number(!hidden) - Number(wasVisible);
                if (row.dataset.claPresetAttached === id) record.attachedMatches += Number(!hidden) - Number(wasVisible);
                record.filtered = record.matches === 0;
            }
            fitting.push(row);
        }
        if (fitting.length) this.updateFolds([]);
        this.nameFit?.request(fitting);
    }
    updateFolds(changedIds) {
        const ancestorFolded = ids => ids.some(id => this.folderNodes.get(id)?.folded);
        for (const record of this.folderNodes.values()) {
            const hidden = record.filtered || ancestorFolded(record.ancestors);
            if (record.element.hidden !== hidden) record.element.hidden = hidden;
            if (record.unassigned) {
                const unassignedHidden = hidden || record.folded || !record.attachedMatches;
                if (record.unassigned.hidden !== unassignedHidden) record.unassigned.hidden = unassignedHidden;
            }
            const endHidden = hidden || record.folded || !record.hasSpacer;
            if (record.end.hidden !== endHidden) record.end.hidden = endHidden;
            // Themes may force every native li to display even with [hidden].
            const display = record.end.hidden ? 'none' : 'block';
            if (record.end.style.display !== display) record.end.style.setProperty('display', display, 'important');
            if (record.element.classList.contains('collapsed') !== record.folded) record.element.classList.toggle('collapsed', record.folded);
            if (record.button.getAttribute('aria-expanded') !== String(!record.folded)) record.button.setAttribute('aria-expanded', String(!record.folded));
            const icon = `cla-preset-folder-arrow fa-solid ${record.folded ? 'fa-folder' : 'fa-folder-open'}`;
            if (record.arrow.className !== icon) record.arrow.className = icon;
        }
        const affected = changedIds && this.renderedRows
            ? new Set(changedIds.flatMap(id => this.folderNodes.get(id)?.ids || [])) : null;
        const rows = affected ? [...affected].map(id => this.renderedRows.get(id)).filter(Boolean) : this.rowMembership.keys();
        const fitting = this.nameFit ? [] : null;
        for (const row of rows) {
            const hidden = ancestorFolded(this.rowMembership.get(row) || []);
            if (row.classList.contains('cla-preset-fold-hidden') !== hidden) row.classList.toggle('cla-preset-fold-hidden', hidden);
            fitting?.push(row);
        }
        if (fitting) this.nameFit.request(fitting);
    }
    drawFolder(folder) {
        let record = this.folderNodes.get(folder.id);
        if (!record) {
            const element = this.node('li', '', 'cla-preset-folder'); element.dataset.claPresetGroup = folder.id;
            const end = this.node('li', '', 'cla-preset-folder-end'); end.dataset.claPresetEnd = folder.id;
            end.setAttribute('aria-hidden', 'true');
            const header = this.node('div', '', 'cla-preset-fold-header'); header.dataset.claPresetGroup = folder.id;
            const button = this.button('', () => this.setFold(this.context(), [folder.id], !element.classList.contains('collapsed'), header), 'cla-preset-fold-toggle');
            const dragHandle = this.node('span', '', 'drag-handle cla-preset-folder-drag-handle'); dragHandle.setAttribute('aria-hidden', 'true');
            dragHandle.title = '按住拖动分组，会调整酒馆原生顺序';
            dragHandle.append(this.node('i', '', 'fa-solid fa-grip-lines'));
            const chevron = this.node('i', '', 'fa-solid fa-chevron-down cla-preset-fold-chevron'); chevron.setAttribute('aria-hidden', 'true');
            const arrow = this.node('i', '', 'cla-preset-folder-arrow'); arrow.setAttribute('aria-hidden', 'true');
            const name = this.node('span', '', 'cla-preset-fold-name'), count = this.node('small', '', 'cla-preset-fold-count');
            const badge = this.node('small', '', 'cla-preset-fold-badge');
            button.append(chevron, arrow, name, badge, count);
            const more = this.button('', () => {
                if (this.host.busy) return;
                const context = this.context();
                const wasOpen = this.host.menuButton === more;
                this.host.closeMenu();
                if (!wasOpen && this.valid(context)) this.openFolderMenu(record, context);
            }, 'cla-preset-fold-icon');
            more.dataset.claPresetAction = 'folder-menu';
            more.title = '分类操作';
            more.setAttribute('aria-haspopup', 'menu');
            more.setAttribute('aria-expanded', 'false');
            const glyph = this.node('i', '', 'fa-solid fa-ellipsis');
            glyph.setAttribute('aria-hidden', 'true');
            more.append(glyph);
            header.append(button, dragHandle, more); element.append(header);
            record = { element, end, header, button, arrow, name, badge, count, more }; this.folderNodes.set(folder.id, record);
            folderRecords.set(element, record);
        }
        this.bindControls(record.element);
        if (folder.attachedIds.length && !record.unassigned) {
            record.unassigned = this.node('li', '未分区条目 · 自动接续', 'cla-preset-unassigned');
            record.unassigned.dataset.claPresetUnassigned = folder.id;
        } else if (!folder.attachedIds.length && record.unassigned) { record.unassigned.remove(); record.unassigned = null; }
        const badge = folder.custom ? '手动分组' : '自动分区';
        if (record.badge.textContent !== badge) record.badge.textContent = badge;
        if (record.name.textContent !== folder.name) record.name.textContent = folder.name;
        if (record.name.title !== folder.name) record.name.title = folder.name;
        if (record.count.textContent !== String(folder.total)) record.count.textContent = String(folder.total);
        const label = `${folder.name}，${folder.total} 条`, menuLabel = `${folder.name}的分类操作`;
        if (record.button.getAttribute('aria-label') !== label) record.button.setAttribute('aria-label', label);
        if (record.more.getAttribute('aria-label') !== menuLabel) record.more.setAttribute('aria-label', menuLabel);
        return record;
    }
    listen(node, type, listener) {
        const binding = { type, listener };
        const records = controlBindings.get(node) || [];
        records.push(binding); controlBindings.set(node, records);
        node.dataset.claPresetListener = '';
        node.addEventListener(type, listener);
        this.boundControls.add(node);
    }
    bindControls(owner) {
        for (const node of owner?.querySelectorAll('[data-cla-preset-listener]') || []) {
            if (this.boundControls.has(node)) continue;
            for (const { type, listener } of controlBindings.get(node) || []) node.addEventListener(type, listener);
            this.boundControls.add(node);
        }
    }
    unbindControls() {
        for (const node of this.boundControls) for (const { type, listener } of controlBindings.get(node) || []) node.removeEventListener(type, listener);
        this.boundControls.clear();
    }
    ensureMembership() {
        if (this.rowMembership.size || !this.list) return;
        const rows = this.host.rows();
        for (const record of this.folderNodes.values()) for (const id of record.ids) {
            const row = rows.get(id);
            if (row) {
                const ancestors = this.rowMembership.get(row) || [];
                ancestors.push(record.folder.id); this.rowMembership.set(row, ancestors);
            }
        }
        for (const row of rows.values()) if ((row.hasAttribute('data-cla-preset-marker') || row.hasAttribute('data-cla-preset-standalone-row')) && !this.rowMembership.has(row)) this.rowMembership.set(row, []);
        this.renderedRows = rows;
    }
    suspend() {
        if (!this.list) return;
        this.nameFit?.destroy(); this.nameFit = null;
        this.suspendedList = new WeakRef(this.list);
        this.suspendedRoot = this.root ? new WeakRef(this.root) : null;
        this.unbindControls();
        this.clearMultiDrag();
        this.foldMotion?.finish(); this.foldMotion = null;
        this.groupedDrag?.destroy({ suspended: true }); this.groupedDrag = null;
        this.statusObserver?.disconnect(); this.statusObserver = null;
        for (const list of this.sortRecords.keys()) this.protectSortable(list, false);
        this.sortRecords.clear();
        for (const [row, styles] of this.rowStyles) filteredStyles.set(row, styles);
        this.folderNodes.clear(); this.rowMembership.clear(); this.rowStyles.clear();
        this.unassignedNodes.clear();
        this.list = this.root = this.feedback = null;
        this.search = this.statusFilter = this.showMarkers = this.automaticSubgroups = this.autoContinue = this.fitNames = this.compactRows = this.compactDensity = this.groupViewButton = this.rawViewButton = null;
        this.renderedRows = this.renderedLayout = this.renderedView = this.searchSnapshot = null;
    }
    restoreView(bind = true) {
        const list = this.suspendedList?.deref(), root = this.suspendedRoot?.deref();
        this.suspendedList = this.suspendedRoot = null;
        if (!list?.isConnected || list !== this.host.manager?.listElement) {
            if (bind) root?.remove();
            return false;
        }
        this.list = list;
        for (const element of list.querySelectorAll(':scope > [data-cla-preset-standalone]')) {
            const record = unassignedRecords.get(element);
            if (record) this.unassignedNodes.set(element.dataset.claPresetStandalone, record);
        }
        this.root = root?.isConnected ? root : null;
        if (this.root) Object.assign(this, toolbarRecords.get(this.root));
        for (const element of list.querySelectorAll(':scope > .cla-preset-folder')) {
            const record = folderRecords.get(element);
            if (record) this.folderNodes.set(record.folder.id, record);
        }
        // Query only filtered rows, never all native entries on a clean return.
        for (const row of list.querySelectorAll(':scope > [data-cla-preset-filtered]')) {
            const styles = filteredStyles.get(row);
            if (styles) this.rowStyles.set(row, styles);
        }
        if (!bind) { this.ensureMembership(); return true; }
        this.bindControls(this.root);
        for (const record of this.folderNodes.values()) this.bindControls(record.element);
        if (!this.rawOrder) this.groupedDrag = new PresetGroupedDrag(this, list);
        this.protectSortable(list, this.rawOrder && !!(this.query || this.filter !== 'all'));
        this.watchMultiDrag(list); this.watchStatus(list, this.context());
        this.configureNameFit(this.meta(this.context()).fitNames);
        return true;
    }
    clear({ preserveView = false } = {}) {
        this.restoreView(false);
        this.unbindControls();
        this.clearMultiDrag();
        this.clearDisplay(); this.root?.remove(); this.root = null; this.toolbarKey = null; this.feedback = null;
        // These controls belong to the removed toolbar. Their listeners close
        // over its preset context; keeping even one child retains that tree.
        this.search = this.statusFilter = this.showMarkers = this.automaticSubgroups = this.autoContinue = this.fitNames = this.compactRows = this.compactDensity = this.groupViewButton = this.rawViewButton = null;
        for (const list of this.sortRecords.keys()) this.protectSortable(list, false);
        this.sortRecords.clear(); this.list = null;
        this.renderedRows = this.renderedLayout = this.renderedView = this.searchSnapshot = null;
        if (!preserveView) this.layoutCache.clear();
        if (!preserveView) this.key = null;
    }
    stop() { this.clear(); this.folderRestore = new WeakMap(); }
}
