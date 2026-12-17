import { getRegexCollectionName } from '../utils/regex-collections.js';
import { PressSweepSelection } from '../utils/press-sweep-selection.js';
const TYPE_BY_LIST_ID = Object.freeze({
    saved_regex_scripts: 'GLOBAL',
    saved_scoped_scripts: 'SCOPED',
    saved_preset_scripts: 'PRESET',
});

const REGEX_LIST_SELECTOR = '#saved_regex_scripts, #saved_scoped_scripts, #saved_preset_scripts';
const REGEX_ROW_SELECTOR = `${REGEX_LIST_SELECTOR.split(', ').map(selector => `${selector} .regex-script-label`).join(', ')}`;
const UNGROUPED_COLLECTION = '未分类';
const SCOPE_NAMES = { GLOBAL: '全局正则', PRESET: '预设正则', SCOPED: '局部正则' };
const SCOPE_BY_BLOCK_ID = { global_scripts_block: 'GLOBAL', preset_scripts_block: 'PRESET', scoped_scripts_block: 'SCOPED' };
const SCOPE_DROP_SELECTOR = [
    '[data-cla-regex-drop-scope]', '[data-cla-regex-scope-actions]', '.regex-script-label[data-cla-regex-scope]',
    REGEX_LIST_SELECTOR, ...Object.keys(SCOPE_BY_BLOCK_ID).map(id => `#${id}`),
].join(', ');
const AUTO_COLLAPSE_STORAGE_KEY = 'cloud-lounge-accelerator:regex-auto-collapse';
const COLLECTION_SETTINGS_KEY = 'cloud_lounge_accelerator_regex_collections';

function getTransferRef(context) {
    const [scope, id, name] = JSON.parse(context);
    if (scope === 'GLOBAL') return { kind: 'global', id: 'global' };
    if (scope === 'SCOPED') return { kind: 'character', id, avatar: id };
    return { kind: 'preset', id: JSON.stringify([id, name]), apiId: id, name };
}

export function normalizeRegexCollectionName(value) {
    const name = String(value || '').trim();
    if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/u.test(name)) throw new Error('分组名称请输入 1–60 个字符');
    if (name === UNGROUPED_COLLECTION || name === 'all') throw new Error('这个名称已被系统使用，请换一个分组名称');
    return name;
}

export { getRegexCollectionName } from '../utils/regex-collections.js';

export function getRegexCollectionKey(scope = '', collection = UNGROUPED_COLLECTION) {
    return JSON.stringify([scope, collection]);
}

function createDefaultOpenCollections() {
    return new Set(Object.values(TYPE_BY_LIST_ID).map(scope => getRegexCollectionKey(scope, UNGROUPED_COLLECTION)));
}

export function moveOrderedItem(items, source, target, after = false) {
    return moveOrderedItems(items, [source], target, after);
}

export function moveOrderedItems(items, sources, target, after = false) {
    const selected = new Set(sources);
    if (!selected.size || !items.includes(target) || [...selected].some(source => !items.includes(source))) throw new Error('排序目标已变化，请重新拖动');
    if (selected.has(target)) return [...items];
    const next = items.filter(item => !selected.has(item));
    next.splice(next.indexOf(target) + (after ? 1 : 0), 0, ...items.filter(item => selected.has(item)));
    return next;
}

export function matchesRegexOrganizerFilter({
    name = '',
    collection = UNGROUPED_COLLECTION,
    scope = '',
    query = '',
    selectedCollection = 'all',
    selectedScope = 'all',
} = {}) {
    const normalizedQuery = String(query).trim().toLocaleLowerCase();
    return (selectedCollection === 'all' || collection === selectedCollection)
        && (selectedScope === 'all' || scope === selectedScope)
        && (!normalizedQuery || String(name).toLocaleLowerCase().includes(normalizedQuery));
}

export function shouldShowRegexOrganizerRow(options = {}) {
    if (!matchesRegexOrganizerFilter(options)) return false;
    if (!options.autoCollapse) return true;
    const openCollections = options.openCollections instanceof Set
        ? options.openCollections
        : new Set(options.openCollections || []);
    return openCollections.has(getRegexCollectionKey(options.scope, options.collection));
}

function parseOptionalInteger(value) {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) ? parsed : null;
}

function getTypeKey(element) {
    const list = element?.closest?.(REGEX_LIST_SELECTOR);
    return list ? TYPE_BY_LIST_ID[list.id] : null;
}

function createRegexAction(label, icon, className, tag = 'button') {
    const button = document.createElement(tag);
    if (tag === 'button') {
        button.type = 'button';
    } else {
        button.tabIndex = 0;
        button.setAttribute('role', 'button');
    }
    button.className = className;
    button.title = label;
    button.setAttribute('aria-label', label);
    const symbol = document.createElement('i');
    symbol.className = `fa-solid ${icon}`;
    symbol.setAttribute('aria-hidden', 'true');
    button.append(symbol);
    return button;
}

const ORGANIZER_NODE = '[data-cla-regex-fold], [data-cla-regex-scope-actions], .cla-regex-group-handle, .cla-regex-copy';

function mutationAffectsRegexUi(record) {
    const target = record.target instanceof Element ? record.target : record.target?.parentElement;
    if (target?.closest?.(ORGANIZER_NODE)) return false;
    const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
    if (changedNodes.length && changedNodes.every(node => node?.matches?.(ORGANIZER_NODE))) return false;
    if (target?.closest?.(REGEX_LIST_SELECTOR)) return true;
    return changedNodes.some(node => (
        node?.matches?.('.regex_settings, .regex-script-label, #saved_regex_scripts, #saved_scoped_scripts, #saved_preset_scripts')
        || node?.querySelector?.('.regex_settings, .regex-script-label, #saved_regex_scripts, #saved_scoped_scripts, #saved_preset_scripts')
    ));
}

function readEditorDraft(editor, id, previous = {}) {
    const checkedPlacements = [...editor.querySelectorAll('input[name="replace_position"]:checked')]
        .map(input => Number(input.value))
        .filter(Number.isFinite);
    return {
        ...previous,
        id,
        scriptName: String(editor.querySelector('.regex_script_name')?.value || '').trim(),
        findRegex: String(editor.querySelector('.find_regex')?.value || ''),
        replaceString: String(editor.querySelector('.regex_replace_string')?.value || ''),
        trimStrings: String(editor.querySelector('.regex_trim_strings')?.value || '').split('\n').filter(Boolean),
        placement: checkedPlacements,
        disabled: Boolean(editor.querySelector('input[name="disabled"]')?.checked),
        markdownOnly: Boolean(editor.querySelector('input[name="only_format_display"]')?.checked),
        promptOnly: Boolean(editor.querySelector('input[name="only_format_prompt"]')?.checked),
        runOnEdit: Boolean(editor.querySelector('input[name="run_on_edit"]')?.checked),
        substituteRegex: Number(editor.querySelector('select[name="substitute_regex"]')?.value || 0),
        minDepth: parseOptionalInteger(editor.querySelector('input[name="min_depth"]')?.value),
        maxDepth: parseOptionalInteger(editor.querySelector('input[name="max_depth"]')?.value),
    };
}

export class RegexUiAdapter {
    constructor({ onSaved = null, extensionSettings = {} } = {}) {
        this.onSaved = onSaved;
        this.extensionSettings = extensionSettings;
        this.started = false;
        this.collectionsEnabled = true;
        this.engine = null;
        this.popupApi = null;
        this.scriptApi = null;
        this.editorContext = null;
        this.saveQueue = Promise.resolve();
        this.generation = 0;
        this.busyEditors = new WeakSet();
        this.deletePending = false;
        this.pendingRestores = new Set();
        this.groupDrag = null;
        this.orderPreviews = new Map();
        this.pendingEditorWrites = new Map();
        this.failedEditorDrafts = new Map();
        this.pointerFrame = null;
        this.observer = null;
        this.organizerButton = null;
        this.reorderButton = null;
        this.organizerRoot = null;
        this.organizerTimer = null;
        this.organizerOpen = false;
        this.autoCollapseCollections = true;
        this.openCollections = createDefaultOpenCollections();
        this.collectionGroups = [];
        this.collectionMenu = null;
        this.autoBulkEdit = null;
        this.changingBulkEdit = false;
        this.reorderMode = false;
        this.lastSelectedRow = null;
        this.selectionGesture = null;
        this.suppressRowClickUntil = 0;
        this.onClick = this.onClick.bind(this);
        this.onInput = this.onInput.bind(this);
        this.onChange = this.onChange.bind(this);
        this.onPointerDown = this.onPointerDown.bind(this);
        this.onPointerMove = this.onPointerMove.bind(this);
        this.onPointerEnd = this.onPointerEnd.bind(this);
        this.onLostPointerCapture = event => {
            if (this.groupDrag?.pointerId === event.pointerId || this.selectionGesture?.pointerId === event.pointerId) this.finishPointerGesture(false);
        };
    }

    async start() {
        if (this.started) return true;
        const generation = ++this.generation;
        try {
            const [engine, popupApi, scriptApi] = await Promise.all([
                import('../../../regex/engine.js'),
                import('../../../../popup.js'),
                import('../../../../../script.js'),
            ]);
            if (generation !== this.generation) return false;
            Object.assign(this, { engine, popupApi, scriptApi });
        } catch (error) {
            console.debug('[CloudMoon · 云月 · 加速] 正则界面最小刷新适配不可用', error);
            return false;
        }
        this.autoCollapseCollections = true;
        this.started = true;
        const regexRoot = this.regexRoot = document.getElementById('regex_container');
        document.addEventListener('click', this.onClick, true);
        regexRoot?.addEventListener('input', this.onInput, true);
        regexRoot?.addEventListener('change', this.onChange, true);
        regexRoot?.addEventListener('pointerdown', this.onPointerDown, true);
        this.observer = new MutationObserver(records => {
            if (this.collectionsEnabled && records.some(record =>
                record.target !== document.body && mutationAffectsRegexUi(record))) this.scheduleOrganizerRefresh();
            if (!this.editorContext || !records.some(record => record.target === document.body
                && [...record.addedNodes, ...record.removedNodes].some(node =>
                    node.matches?.('.popup') && node.querySelector('.regex_editor')))) return;
            if (document.querySelector('.regex_editor')) this.editorContext.opened = true;
            else if (this.editorContext.opened) this.editorContext = null;
        });
        if (regexRoot) this.observer.observe(regexRoot, { childList: true, subtree: true });
        this.observer.observe(document.body, { childList: true });
        if (this.collectionsEnabled) this.startNameSelection();
        this.scheduleOrganizerRefresh();
        return true;
    }

    startNameSelection() {
        if (this.nameSelection) return;
        this.nameSelection = new PressSweepSelection({ root: document,
            nameSelector: '#regex_container .regex_script_name', rowSelector: '.regex-script-label',
            getRows: row => this.getVisibleRows().filter(item => getTypeKey(item) === getTypeKey(row)),
            valid: row => this.started && !this.groupDrag && !!this.getCollectionContext(getTypeKey(row)) && !row.hidden,
            context: row => this.getCollectionContext(getTypeKey(row)),
            isSelected: row => !!row.querySelector('.regex_bulk_checkbox')?.checked,
            setSelected: (row, selected, range) => {
                if (range) this.selectRow(row, selected, { range: true }); else this.setRowSelected(row, selected, { notify: false });
                this.lastSelectedRow = row;
            },
            onStart: () => this.enableBulkEdit(),
            onChange: () => { this.updateOrganizerCount();
                const row = this.nameSelection?.gesture?.row || this.getRows()[0];
                row?.querySelector('.regex_bulk_checkbox')?.dispatchEvent(new Event('change', { bubbles: true })); },
        });
    }

    configure({ regexCollections }) {
        this.setCollectionsEnabled(regexCollections !== false);
    }

    setCollectionsEnabled(enabled) {
        this.collectionsEnabled = enabled;
        if (!this.started) return;
        if (!enabled) this.clearCollectionUi();
        else { this.startNameSelection(); this.scheduleOrganizerRefresh(); }
    }

    clearCollectionUi() {
        document.querySelector('#regex_container')?.classList.remove('cla-regex-collections-enabled');
        this.nameSelection?.destroy(); this.nameSelection = null;
        this.finishPointerGesture(false);
        this.clearRowSelection();
        this.cancelSelectionButton?.remove(); this.cancelSelectionButton = null;
        this.reorderButton?.remove(); this.reorderButton = null;
        this.organizeButton?.remove(); this.organizeButton = null;
        document.querySelectorAll('[data-cla-regex-scope-actions]').forEach(node => node.remove());
        this.clearCollectionFolds();
        for (const row of this.getRows()) {
            row.querySelector('.cla-regex-copy')?.remove();
            row.querySelector('.cla-regex-group-handle')?.remove(); row.hidden = false;
            row.classList.remove('cla-regex-selected');
            delete row.dataset.claRegexCollection; delete row.dataset.claRegexScope;
        }
    }

    scheduleOrganizerRefresh() {
        if (!this.started || this.organizerTimer !== null) return;
        this.organizerTimer = setTimeout(() => {
            this.organizerTimer = null;
            this.enhanceRegexUi();
        }, 0);
    }

    readAutoCollapseSetting() {
        try {
            return globalThis.localStorage?.getItem?.(AUTO_COLLAPSE_STORAGE_KEY) !== 'false';
        } catch {
            return true;
        }
    }

    saveAutoCollapseSetting() {
        try {
            globalThis.localStorage?.setItem?.(AUTO_COLLAPSE_STORAGE_KEY, String(this.autoCollapseCollections));
        } catch {
            // Private browsing or restricted storage should not disable the UI.
        }
    }

    getCollectionContext(scope) {
        if (scope === 'GLOBAL') return JSON.stringify([scope]);
        if (scope === 'SCOPED') {
            const avatar = this.scriptApi?.characters?.[this.scriptApi.this_chid]?.avatar;
            return avatar ? JSON.stringify([scope, avatar]) : null;
        }
        if (scope === 'PRESET') {
            const api = this.engine?.getCurrentPresetAPI?.();
            const name = this.engine?.getCurrentPresetName?.();
            return api && name ? JSON.stringify([scope, api, name]) : null;
        }
        return null;
    }

    getCollectionState(scope, key = this.getCollectionContext(scope)) {
        const state = key && this.extensionSettings[COLLECTION_SETTINGS_KEY]?.[key];
        return {
            groups: Array.isArray(state?.groups) ? state.groups.filter(name => typeof name === 'string') : [],
            assignments: state?.assignments && typeof state.assignments === 'object' ? { ...state.assignments } : {},
            order: Array.isArray(state?.order) ? [...new Set(state.order.filter(name => typeof name === 'string'))] : [],
        };
    }

    saveCollectionState(scope, state, key = this.getCollectionContext(scope)) {
        if (!key) throw new Error('请先选择对应的预设或角色');
        this.extensionSettings[COLLECTION_SETTINGS_KEY] = {
            ...this.extensionSettings[COLLECTION_SETTINGS_KEY], [key]: state,
        };
    }

    getAssignedCollection(scope, id, scriptName) {
        const key = this.getCollectionContext(scope);
        const assignments = this.extensionSettings[COLLECTION_SETTINGS_KEY]?.[key]?.assignments || {};
        return Object.hasOwn(assignments, id) && typeof assignments[id] === 'string'
            ? assignments[id] : getRegexCollectionName(scriptName);
    }

    getScopeCollections(scope) {
        const names = new Set(this.getCollectionState(scope).groups);
        for (const script of this.engine?.getScriptsByType?.(this.getType(scope)) || []) {
            names.add(this.getAssignedCollection(scope, String(script.id), script.scriptName));
        }
        return names;
    }

    getOrderedCollections(scope, names) {
        const rank = new Map(this.getCollectionState(scope).order.map((name, index) => [name, index]));
        return [...names].sort((a, b) => (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size));
    }

    moveCollection(scope, source, target, after, context) {
        if (!context || context !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新拖动');
        const known = this.getScopeCollections(scope);
        if (!known.has(source) || !known.has(target)) throw new Error('分组列表已变化，请重新拖动');
        const visibleOrder = this.collectionGroups.filter(group => group.scope === scope).map(group => group.collection);
        const names = [...new Set([...visibleOrder, ...known])].filter(name => known.has(name));
        const current = this.getOrderedCollections(scope, names);
        const next = moveOrderedItem(current, source, target, after);
        if (next.every((name, index) => name === current[index])) return;
        const state = this.getCollectionState(scope);
        state.order = next;
        this.saveCollectionState(scope, state);
        this.finishCollectionChange();
    }

    syncRuleRows(scope, scripts, {refresh=true}={}) {
        const listId = Object.keys(TYPE_BY_LIST_ID).find(id => TYPE_BY_LIST_ID[id] === scope);
        const list = document.getElementById(listId);
        if (list) {
            const rows = new Map([...list.children].filter(row => row.matches('.regex-script-label')).map(row => [row.id, row]));
            for (const script of scripts) {
                const row = rows.get(String(script.id ?? script));
                if (row) list.append(row);
            }
        }
        if(refresh)this.refreshOrganizerRows();
    }

    previewRuleOrder(options) {
        const {scope,context,collection,sourceIds,targetId,after}=options;
        if (!this.started || context !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新拖动');
        const rows=this.getRows().filter(row=>getTypeKey(row)===scope);
        const ids=rows.filter(row=>row.dataset.claRegexCollection===collection).map(row=>row.id);
        const desiredIds=moveOrderedItems(ids,sourceIds,targetId,after);
        if(desiredIds.every((id,index)=>id===ids[index]))return null;
        const members=new Set(ids);
        let index=0;
        const preview={...options,desiredIds,generation:this.generation};
        this.orderPreviews.set(context,preview);
        this.syncRuleRows(scope,rows.map(row=>members.has(row.id)?desiredIds[index++]:row.id));
        return preview;
    }

    async moveRuleWithinCollection({ scope, context, collection, sourceId, sourceIds = [sourceId], targetId, after, desiredIds, preview }) {
        if (!this.started || !context || context !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新拖动');
        const type = this.getType(scope);
        const engine = this.engine;
        const generation = this.generation;
        const current = [...(engine.getScriptsByType(type) || [])];
        const members = current.filter(script => this.getAssignedCollection(scope, String(script.id), script.scriptName) === collection);
        const ids = members.map(script => String(script.id));
        if (desiredIds?.some(id=>!ids.includes(id))) throw new Error('排序目标已变化，请重新拖动');
        const desiredSet=new Set(desiredIds);
        let desiredIndex=0;
        const nextIds = desiredIds ? ids.map(id=>desiredSet.has(id)?desiredIds[desiredIndex++]:id) : moveOrderedItems(ids, sourceIds, targetId, after);
        if (nextIds.every((id, index) => id === ids[index])) return;
        const byId = new Map(members.map(script => [String(script.id), script]));
        const memberIds = new Set(ids);
        let index = 0;
        // Preserve all other collections' slots in the native execution array.
        const next = current.map(script => memberIds.has(String(script.id)) ? byId.get(nextIds[index++]) : script);
        await this.persistScripts(type, next, { allowScope: false, scopeKey: context });
        if (!this.started || generation !== this.generation || this.engine !== engine || this.getCollectionContext(scope) !== context) return;
        if (!preview || this.orderPreviews.get(context)===preview) this.syncRuleRows(scope,engine.getScriptsByType(type)||[]);
        this.onSaved?.();
    }

    saveRulePreview(preview) {
        return this.enqueue(async()=>{
            try { await this.moveRuleWithinCollection({...preview,preview}); }
            catch(error) {
                if(this.started && preview.generation===this.generation && this.getCollectionContext(preview.scope)===preview.context
                    && this.orderPreviews.get(preview.context)===preview) {
                    this.syncRuleRows(preview.scope,this.engine.getScriptsByType(this.getType(preview.scope))||[]);
                }
                throw error;
            } finally {
                if(this.orderPreviews.get(preview.context)===preview)this.orderPreviews.delete(preview.context);
            }
        });
    }

    createCollection(scope, value) {
        const name = normalizeRegexCollectionName(value);
        if (!this.getCollectionContext(scope)) throw new Error('请先选择对应的预设或角色');
        if (this.getScopeCollections(scope).has(name)) throw new Error('这个范围内已经有同名分组');
        const state = this.getCollectionState(scope);
        state.groups.push(name);
        this.saveCollectionState(scope, state);
        this.finishCollectionChange(scope, name);
    }

    createEmptyCollection(scope) {
        if (!this.getCollectionContext(scope)) throw new Error('请先选择对应的预设或角色');
        const names = this.getScopeCollections(scope);
        let name = '新分组';
        for (let suffix = 2; names.has(name); suffix++) name = `新分组${suffix}`;
        // A newly created empty group must be visible even from search or native-order view.
        this.reorderMode = false;
        if (!this.autoCollapseCollections) {
            this.autoCollapseCollections = true;
            this.saveAutoCollapseSetting();
            const checkbox = this.organizerRoot?.querySelector('[data-cla-regex-auto-collapse]');
            if (checkbox) checkbox.checked = true;
        }
        for (const selector of ['[data-cla-regex-collection]', '[data-cla-regex-scope]', '[data-cla-regex-search]']) {
            const input = this.organizerRoot?.querySelector(selector);
            if (input) input.value = selector === '[data-cla-regex-search]' ? '' : 'all';
        }
        this.createCollection(scope, name);
        this.collectionGroups.find(group => group.scope === scope && group.collection === name)
            ?.header.querySelector('.cla-regex-collection-rename')?.click();
        return name;
    }

    refreshScopeActions() {
        for (const list of document.querySelectorAll(REGEX_LIST_SELECTOR)) {
            const scope = TYPE_BY_LIST_ID[list.id];
            let actions = list.previousElementSibling;
            if (actions?.dataset.claRegexScopeActions !== scope) {
                actions = document.createElement('div');
                actions.className = 'cla-regex-scope-actions';
                actions.dataset.claRegexScopeActions = scope;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'menu_button menu_button_icon';
                button.dataset.claRegexCreateScope = scope;
                const icon = document.createElement('i');
                icon.className = 'fa-solid fa-plus';
                icon.setAttribute('aria-hidden', 'true');
                button.append(icon, '新建分组');
                button.addEventListener('click', () => this.runCollectionAction(() => {
                    if (actions.dataset.claRegexContext !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新操作');
                    this.createEmptyCollection(scope);
                }));
                actions.append(button);
                // Outside sortable lists: native saving sees exactly its existing rule rows/headers.
                list.before(actions);
            }
            const context = this.getCollectionContext(scope);
            actions.dataset.claRegexContext = context || '';
            const button = actions.querySelector('button');
            button.disabled = !context;
            button.title = context ? '在当前范围新建一个空分组，可改名或拖入正则' : '请先选择对应的预设或角色';
        }
    }

    renameCollection(scope, previous, value) {
        const name = normalizeRegexCollectionName(value);
        if (name === previous) return;
        if (!this.getCollectionContext(scope)) throw new Error('请先选择对应的预设或角色');
        if (this.getScopeCollections(scope).has(name)) throw new Error('这个范围内已经有同名分组');
        const state = this.getCollectionState(scope);
        state.groups = [...state.groups.filter(group => group !== previous), name];
        state.order = state.order.map(group => group === previous ? name : group);
        const renamed = (this.engine.getScriptsByType(this.getType(scope)) || [])
            .filter(script => this.getAssignedCollection(scope, String(script.id), script.scriptName) === previous)
            .map(script => [String(script.id), name]);
        state.assignments = { ...state.assignments, ...Object.fromEntries(renamed) };
        // Preserve renamed assignments for rules temporarily absent from the list.
        for (const id of Object.keys(state.assignments)) {
            if (state.assignments[id] === previous) state.assignments[id] = name;
        }
        this.saveCollectionState(scope, state);
        this.openCollections.delete(getRegexCollectionKey(scope, previous));
        const filter = this.organizerRoot?.querySelector('[data-cla-regex-collection]');
        if (filter?.value === previous) filter.value = 'all';
        this.finishCollectionChange(scope, name);
    }

    deleteCollection(scope, name, context) {
        if (!context || context !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新操作');
        if (name === UNGROUPED_COLLECTION) throw new Error('“未分类”是系统分组');
        const state = this.getCollectionState(scope);
        const reassigned = (this.engine.getScriptsByType(this.getType(scope)) || [])
            .filter(script => this.getAssignedCollection(scope, String(script.id), script.scriptName) === name)
            .map(script => [String(script.id), UNGROUPED_COLLECTION]);
        if (!reassigned.length && !state.groups.includes(name)) return;
        state.groups = state.groups.filter(group => group !== name);
        state.order = state.order.filter(group => group !== name);
        for (const id of Object.keys(state.assignments)) {
            if (state.assignments[id] === name) state.assignments[id] = UNGROUPED_COLLECTION;
        }
        state.assignments = { ...state.assignments, ...Object.fromEntries(reassigned) };
        this.saveCollectionState(scope, state);
        this.openCollections.delete(getRegexCollectionKey(scope, name));
        const filter = this.organizerRoot?.querySelector('[data-cla-regex-collection]');
        if (filter?.value === name) filter.value = 'all';
        this.finishCollectionChange(scope, UNGROUPED_COLLECTION);
    }

    async requestCollectionDeletion(button, scope, name, context) {
        const generation = this.generation;
        const members = (this.engine.getScriptsByType(this.getType(scope)) || [])
            .filter(script => this.getAssignedCollection(scope, String(script.id), script.scriptName) === name);
        if (!members.length) {
            this.runCollectionAction(() => this.deleteCollection(scope, name, context));
            return;
        }
        const restore = this.lockButton(button);
        try {
            const message = document.createElement('p');
            message.textContent = `删除“${name}”？组内正则将移到“未分类”。`;
            const confirmed = await this.popupApi.Popup.show.confirm('删除分组', message);
            if (confirmed && this.started && generation === this.generation && this.collectionsEnabled) {
                this.runCollectionAction(() => this.deleteCollection(scope, name, context));
            }
        } catch (error) {
            globalThis.toastr?.error?.(error.message, '正则分组');
        } finally {
            restore();
        }
    }

    moveSelectedToCollection(value) {
        return this.moveRowsToCollection(this.getRows().filter(row => row.querySelector('.regex_bulk_checkbox')?.checked), value);
    }

    moveRowsToCollection(rows, value) {
        const name = value === UNGROUPED_COLLECTION ? value : normalizeRegexCollectionName(value);
        const plans = new Map();
        for (const row of rows) {
            const scope = getTypeKey(row);
            if (!this.getCollectionContext(scope)) throw new Error('请先选择对应的预设或角色');
            if (!plans.has(scope)) plans.set(scope, {
                state: this.getCollectionState(scope), ids: [],
                knownIds: new Set((this.engine.getScriptsByType(this.getType(scope)) || []).map(script => String(script.id))),
            });
            const plan = plans.get(scope);
            if (!plan.knownIds.has(row.id)) {
                throw new Error('正则列表已变化，请重新选择后归组');
            }
            plan.ids.push(row.id);
        }
        if (!plans.size) throw new Error('请先勾选要归组的正则');
        for (const [scope, {state, ids}] of plans) {
            if (name !== UNGROUPED_COLLECTION && !state.groups.includes(name)) state.groups.push(name);
            // One copy per scope, preserving even IDs named "__proto__" as data.
            state.assignments = { ...state.assignments, ...Object.fromEntries(ids.map(id => [id, name])) };
            this.saveCollectionState(scope, state);
            this.openCollections.add(getRegexCollectionKey(scope, name));
        }
        this.finishCollectionChange();
    }

    finishCollectionChange(scope, name) {
        if (scope && name) this.openCollections.add(getRegexCollectionKey(scope, name));
        this.scriptApi?.saveSettingsDebounced?.();
        this.refreshOrganizerRows();
    }

    runCollectionAction(action) {
        const feedback = this.organizerRoot?.querySelector('[data-cla-regex-feedback]');
        try {
            action();
            if (feedback) feedback.textContent = '';
            return true;
        } catch (error) {
            if (feedback) feedback.textContent = error.message;
            globalThis.toastr?.error?.(error.message, '正则分组');
            return false;
        }
    }

    getOrganizePlans() {
        const plans = [];
        for (const scope of Object.keys(SCOPE_NAMES)) {
            const context = this.getCollectionContext(scope);
            const type = this.getType(scope);
            if (!context || type === undefined) continue;
            const current = this.engine.getScriptsByType(type) || [];
            const groups = new Map();
            current.forEach((script, index) => {
                const name = this.getAssignedCollection(scope, String(script.id), script.scriptName);
                if (!groups.has(name)) groups.set(name, []);
                groups.get(name).push(index);
            });
            const order = this.getOrderedCollections(scope, groups.keys()).flatMap(name => groups.get(name));
            if (order.some((original, index) => original !== index)) {
                plans.push({ scope, context, type, order, snapshot: JSON.stringify(current) });
            }
        }
        return plans;
    }

    requestOrganizeRules(button) {
        if (button.disabled || !this.started || !this.collectionsEnabled) return;
        const restore = this.lockButton(button);
        const generation = this.generation;
        const active = () => this.started && this.collectionsEnabled && generation === this.generation;
        void this.enqueue(async () => {
            if (!active()) return;
            const plans = this.getOrganizePlans();
            if (!plans.length) {
                globalThis.toastr?.info?.('同合集的正则已排在一起', '一键整理');
                return;
            }
            const scopes = plans.map(({ scope }) => SCOPE_NAMES[scope]).join('、');
            const confirmed = await this.popupApi.Popup.show.confirm('按合集整理正则',
                `将整理${scopes}的执行顺序。同一合集的规则会排在一起，组内顺序会保留。跨合集的执行先后可能变化。`,
                { okButton: '整理并保存', cancelButton: '取消' });
            if (!confirmed || !active()) return;
            const { service } = await this.loadScopeMove();
            await this.saveOrganizedRules(plans, service.repository, active);
        }).finally(restore);
    }

    async saveOrganizedRules(plans, repository, active) {
        let completed = 0;
        const failures = [];
        for (const { scope, context, type, order, snapshot } of plans) {
            if (!active()) break;
            try {
                const current = this.engine.getScriptsByType(type) || [];
                if (context !== this.getCollectionContext(scope) || JSON.stringify(current) !== snapshot) {
                    throw new Error('列表已变化，请重新整理');
                }
                const expected = JSON.parse(snapshot);
                const next = order.map(index => expected[index]);
                await repository.write(getTransferRef(context), next, expected);
                completed++;
                if (active() && context === this.getCollectionContext(scope)) {
                    this.syncRuleRows(scope, this.engine.getScriptsByType(type) || [], { refresh: false });
                }
            } catch (error) {
                failures.push(`${SCOPE_NAMES[scope]}${error.message ? `（${error.message}）` : ''}`);
            }
        }
        if (completed && active()) {
            this.refreshOrganizerRows();
            this.onSaved?.();
        }
        if (failures.length) throw new Error(`已整理 ${completed} 个范围。未确认保存的范围：${failures.join('、')}`);
        if (completed && active()) globalThis.toastr?.success?.(`已整理 ${completed} 个范围的正则`, '一键整理');
    }

    createReorderButton() {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button cla-regex-reorder-toggle';
        button.title = '合集内可直接拖动排序；这里查看跨合集的原始执行顺序';
        button.addEventListener('click', () => {
            this.reorderMode = !this.reorderMode;
            this.refreshCollectionFolds();
            this.applyOrganizerFilters();
        });
        return button;
    }

    enhanceRegexUi() {
        if (!this.started || !this.collectionsEnabled) return;
        const settings = document.querySelector('#regex_container .regex_settings');
        if (!settings) return;
        settings.closest('#regex_container')?.classList.add('cla-regex-collections-enabled');
        const primaryActions = settings.querySelector('.inline-drawer-content > .flex-container');
        if (!this.reorderButton?.isConnected && primaryActions) {
            this.reorderButton = this.createReorderButton();
            primaryActions.append(this.reorderButton);
        }
        if (!this.organizeButton?.isConnected && primaryActions) {
            const button = createRegexAction('按合集整理原始顺序', 'fa-layer-group', 'menu_button cla-regex-organize-order');
            button.append('一键整理');
            button.addEventListener('click', () => this.requestOrganizeRules(button));
            this.reorderButton.after(button);
            this.organizeButton = button;
        }
        if (!this.cancelSelectionButton?.isConnected && primaryActions) {
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'menu_button menu_button_icon cla-regex-cancel-selection';
            button.title = '取消所有已选正则'; button.hidden = true;
            const icon = document.createElement('i'); icon.className = 'fa-solid fa-xmark';
            const label = document.createElement('small'); label.textContent = '取消选择';
            button.append(icon, label);
            const bulkLabel = primaryActions.querySelector('label[for="regex_bulk_edit"]');
            if (bulkLabel) bulkLabel.after(button); else primaryActions.append(button);
            this.cancelSelectionButton = button;
        }
        this.refreshOrganizerRows();
    }

    getRows() {
        return [...document.querySelectorAll(REGEX_ROW_SELECTOR)];
    }

    getVisibleRows() {
        return this.getRows().filter(row => !row.hidden)
            .sort((left, right) => Number(left.style?.getPropertyValue('--cla-regex-order') || 0)
                - Number(right.style?.getPropertyValue('--cla-regex-order') || 0));
    }

    refreshOrganizerRows() {
        this.refreshScopeActions();
        const rows = this.getRows();
        const collections = new Map();
        for (const scope of Object.values(TYPE_BY_LIST_ID)) {
            for (const name of this.getCollectionState(scope).groups) collections.set(name, 0);
        }
        for (const row of rows) {
            const label = row.querySelector('.regex_script_name');
            const name = String(label?.textContent || '').trim();
            if (label) label.title = `${name} · 按住鼠标划选；触屏长按后划选`;
            const collection = this.getAssignedCollection(getTypeKey(row), row.id, name);
            row.dataset.claRegexCollection = collection;
            row.dataset.claRegexScope = getTypeKey(row) || '';
            const actions = row.querySelector('.regex_script_buttons');
            if (actions && !actions.querySelector('.cla-regex-copy')) {
                const copy = createRegexAction('复制到下方', 'fa-copy', 'menu_button cla-regex-copy', 'div');
                copy.addEventListener('keydown', event => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    if (!event.repeat) this.copyRuleFromAction(copy);
                });
                actions.prepend(copy);
            }
            collections.set(collection, (collections.get(collection) || 0) + 1);
            row.classList.toggle('cla-regex-selected', Boolean(row.querySelector('.regex_bulk_checkbox')?.checked));
            if (!row.querySelector('.cla-regex-group-handle') && label) {
                const handle = document.createElement('button');
                handle.type = 'button';
                handle.className = 'cla-regex-group-handle';
                handle.textContent = '⠿';
                handle.title = '拖动排序、归组或移到其他范围；勾选后可一起拖动';
                handle.setAttribute('aria-label', '拖动排序或归组');
                label.before(handle);
            }
        }
        const select = this.organizerRoot?.querySelector('[data-cla-regex-collection]');
        if (select) {
            const previous = select.value || 'all';
            select.replaceChildren();
            const all = document.createElement('option');
            all.value = 'all';
            all.textContent = `全部合集 (${rows.length})`;
            select.append(all);
            [...collections.entries()].sort(([left], [right]) => left.localeCompare(right, 'zh-CN')).forEach(([name, count]) => {
                const option = document.createElement('option');
                option.value = name;
                option.textContent = `${name} (${count})`;
                select.append(option);
            });
            select.value = [...select.options].some(option => option.value === previous) ? previous : 'all';
        }
        const moveTarget = this.organizerRoot?.querySelector('[data-cla-regex-move-target]');
        if (moveTarget) {
            const previous = moveTarget.value;
            moveTarget.replaceChildren();
            for (const name of new Set([UNGROUPED_COLLECTION, ...collections.keys()])) {
                const option = document.createElement('option');
                option.value = name;
                option.textContent = name === UNGROUPED_COLLECTION ? '移至未分类' : name;
                moveTarget.append(option);
            }
            if ([...moveTarget.options].some(option => option.value === previous)) moveTarget.value = previous;
        }
        this.refreshCollectionFolds();
        this.applyOrganizerFilters();
    }

    refreshCollectionFolds() {
        this.clearCollectionFolds();
        const grouped = this.autoCollapseCollections && !this.reorderMode;
        if (this.reorderButton) {
            this.reorderButton.hidden = !this.autoCollapseCollections;
            this.reorderButton.textContent = this.reorderMode ? '返回合集' : '查看原始顺序';
            this.reorderButton.setAttribute('aria-pressed', String(this.reorderMode));
        }
        if (this.organizeButton) this.organizeButton.hidden = grouped;
        if (!grouped) return;

        let order = 0;
        for (const list of document.querySelectorAll(REGEX_LIST_SELECTOR)) {
            const collections = new Map();
            const scope = TYPE_BY_LIST_ID[list.id];
            // Leave rows as direct children in their original DOM order: native
            // saving reads list.children. Only the flex display order is grouped.
            for (const row of [...list.children].filter(node => node.matches('.regex-script-label'))) {
                const collection = row.dataset.claRegexCollection;
                if (!collections.has(collection)) collections.set(collection, []);
                collections.get(collection).push(row);
            }
            for (const name of this.getCollectionState(scope).groups) {
                if (!collections.has(name)) collections.set(name, []);
            }
            if (!collections.size) continue;
            list.classList.add('cla-regex-grouped-list');
            for (const collection of this.getOrderedCollections(scope, collections.keys())) {
                const rows = collections.get(collection);
                const key = getRegexCollectionKey(TYPE_BY_LIST_ID[list.id], collection);
                const header = document.createElement('div');
                header.className = 'cla-regex-collection-header';
                header.dataset.claRegexFold = collection;
                header.dataset.claRegexDropCollection = collection;
                header.dataset.claRegexDropScope = scope;
                header.style.order = String(order++);
                const orderHandle = document.createElement('button');
                orderHandle.type = 'button';
                orderHandle.className = 'cla-regex-collection-order-handle';
                const handleIcon = document.createElement('i');
                handleIcon.className = 'fa-solid fa-grip-lines';
                handleIcon.setAttribute('aria-hidden', 'true');
                orderHandle.append(handleIcon);
                orderHandle.title = '拖动调整合集位置，或把整个合集移到其他范围';
                orderHandle.setAttribute('aria-label', `拖动调整合集位置：${collection}`);
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.className = 'cla-regex-collection-toggle';
                const arrow = document.createElement('span');
                arrow.className = 'cla-regex-collection-arrow';
                arrow.setAttribute('aria-hidden', 'true');
                arrow.classList.add('fa-solid', 'fa-chevron-right');
                const folder = document.createElement('i');
                folder.className = 'fa-solid fa-folder cla-regex-collection-folder';
                folder.setAttribute('aria-hidden', 'true');
                const name = document.createElement('span');
                name.className = 'cla-regex-collection-name';
                name.textContent = collection;
                const count = document.createElement('small');
                toggle.append(arrow, folder, name, count);
                toggle.addEventListener('click', () => {
                    if (this.openCollections.has(key)) this.openCollections.delete(key);
                    else this.openCollections.add(key);
                    this.applyOrganizerFilters();
                });
                const selectAll = createRegexAction('选择此分组', 'fa-list-check', 'cla-regex-collection-action');
                const group = { header, toggle, count, key, rows, collection, scope, selectAll, matchingRows: [] };
                selectAll.addEventListener('click', () => {
                    if (!group.matchingRows.length) return;
                    const select = !group.matchingRows.every(row => row.querySelector('.regex_bulk_checkbox')?.checked);
                    if (select) this.enableBulkEdit();
                    this.setRowsSelected(group.matchingRows, select);
                });
                const rename = createRegexAction('重命名分组', 'fa-pencil', 'cla-regex-collection-action cla-regex-collection-rename');
                const remove = collection === UNGROUPED_COLLECTION ? null
                    : createRegexAction('删除分组', 'fa-trash', 'cla-regex-collection-action cla-regex-collection-delete');
                const actions = document.createElement('div');
                actions.className = 'cla-regex-collection-actions';
                const more = document.createElement('details');
                more.className = 'cla-regex-collection-menu';
                const summary = document.createElement('summary');
                summary.className = 'cla-regex-collection-action';
                summary.setAttribute('aria-label', `分组操作：${collection}`);
                summary.title = '分组操作';
                const dots = document.createElement('i');
                dots.className = 'fa-solid fa-ellipsis';
                dots.setAttribute('aria-hidden', 'true');
                summary.append(dots);
                more.append(summary, actions);
                summary.addEventListener('click', event => {
                    event.preventDefault();
                    const opening = !more.open;
                    this.closeCollectionMenu();
                    if (!opening) return;
                    more.open = true;
                    this.collectionMenu = more;
                    const box = summary.getBoundingClientRect();
                    more.classList.toggle('cla-regex-menu-above', box.bottom + actions.offsetHeight + 8 > window.innerHeight);
                });
                more.addEventListener('keydown', event => {
                    if (event.key === 'Escape' && more.open) {
                        event.preventDefault(); event.stopPropagation();
                        this.closeCollectionMenu(); summary.focus();
                    }
                });
                actions.addEventListener('click', event => { if (event.target.closest('button')) this.closeCollectionMenu(); });
                for (const [button, label] of [[selectAll, '选择此分组'], [rename, '重命名分组'], [remove, '删除分组']]) {
                    if (button) button.append(document.createTextNode(label));
                }
                actions.append(selectAll, rename);
                if (remove) actions.append(remove);
                const form = document.createElement('form');
                form.className = 'cla-regex-rename-form';
                form.hidden = true;
                const input = document.createElement('input');
                input.className = 'text_pole';
                input.value = collection;
                input.maxLength = 60;
                input.setAttribute('aria-label', '分组新名称');
                const submit = document.createElement('button');
                submit.type = 'submit';
                submit.className = 'menu_button';
                submit.textContent = '保存';
                const cancel = document.createElement('button');
                cancel.type = 'button';
                cancel.className = 'menu_button';
                cancel.textContent = '取消';
                form.append(input, submit, cancel);
                const showRename = editing => {
                    form.hidden = !editing;
                    this.closeCollectionMenu();
                    orderHandle.hidden = toggle.hidden = more.hidden = editing;
                    if (editing) { input.focus(); input.select(); }
                };
                rename.addEventListener('click', () => showRename(true));
                cancel.addEventListener('click', () => showRename(false));
                input.addEventListener('keydown', event => {
                    if (event.key === 'Escape') { event.preventDefault(); showRename(false); }
                });
                const context = this.getCollectionContext(scope);
                remove?.addEventListener('click', () => {
                    if (context !== this.getCollectionContext(scope)) {
                        this.runCollectionAction(() => { throw new Error('预设或角色已切换，请重新操作'); });
                        return;
                    }
                    void this.requestCollectionDeletion(remove, scope, collection, context);
                });
                form.addEventListener('submit', event => {
                    event.preventDefault();
                    this.runCollectionAction(() => {
                        if (context !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新操作');
                        this.renameCollection(scope, collection, input.value);
                        showRename(false);
                    });
                });
                header.append(toggle, orderHandle, more, form);
                // Headers have no script ID or native drag handle and cannot be saved
                // as regexes. Grouped mode offers an explicit native-order view.
                list.insertBefore(header, rows[0] || null);
                rows.forEach(row => {
                    row.classList.add('cla-regex-grouped-row');
                    row.style.setProperty('--cla-regex-order', String(order++));
                });
                this.collectionGroups.push(group);
            }
        }
    }

    closeCollectionMenu() {
        if (this.collectionMenu) this.collectionMenu.open = false;
        this.collectionMenu = null;
    }

    clearCollectionFolds() {
        this.closeCollectionMenu();
        document.querySelectorAll('[data-cla-regex-fold]').forEach(header => header.remove());
        document.querySelectorAll('.cla-regex-grouped-list').forEach(list => list.classList.remove('cla-regex-grouped-list'));
        this.getRows().forEach(row => {
            row.classList.remove('cla-regex-grouped-row');
            row.style.removeProperty('--cla-regex-order');
        });
        this.collectionGroups = [];
    }

    applyOrganizerFilters() {
        const grouped = this.autoCollapseCollections && !this.reorderMode;
        const root = this.organizerOpen ? this.organizerRoot : null;
        const filter = root && {
            query: root?.querySelector('[data-cla-regex-search]')?.value || '',
            selectedCollection: root?.querySelector('[data-cla-regex-collection]')?.value || 'all',
            selectedScope: root?.querySelector('[data-cla-regex-scope]')?.value || 'all',
        };
        const rows = this.getRows();
        const matchedRows = filter && new Set();
        let visible = 0;
        for (const row of rows) {
            const { claRegexCollection: collection, claRegexScope: scope } = row.dataset;
            const matches = !filter || matchesRegexOrganizerFilter({
                ...filter, collection, scope,
                name: filter.query ? row.querySelector('.regex_script_name')?.textContent : '',
            });
            if (matches) matchedRows?.add(row);
            const show = matches && (!grouped || this.openCollections.has(getRegexCollectionKey(scope, collection)));
            if (row.hidden === show) row.hidden = !show;
            if (show) visible += 1;
        }
        for (const group of this.collectionGroups) {
            const { header, toggle, count, key, rows: members, collection, scope } = group;
            group.matchingRows = matchedRows ? members.filter(row => matchedRows.has(row)) : members;
            const matching = group.matchingRows.length;
            const hidden = members.length ? matching === 0
                : Boolean(filter && !matchesRegexOrganizerFilter({ ...filter, name: collection, collection, scope }));
            if (header.hidden !== hidden) header.hidden = hidden;
            const expanded = String(this.openCollections.has(key));
            if (toggle.getAttribute('aria-expanded') !== expanded) toggle.setAttribute('aria-expanded', expanded);
            const countText = `${matching} 条`;
            if (count.textContent !== countText) count.textContent = countText;
        }
        this.updateOrganizerCount(visible, rows);
    }

    updateOrganizerCount(visible = this.getVisibleRows().length, rows = this.getRows()) {
        let selected = 0;
        for (const row of rows) {
            const checked = Boolean(row.querySelector('.regex_bulk_checkbox')?.checked);
            row.classList?.toggle?.('cla-regex-selected', this.collectionsEnabled && checked);
            if (checked) selected++;
        }
        for (const { matchingRows, selectAll } of this.collectionGroups) {
            const checked = matchingRows.filter(row => row.querySelector('.regex_bulk_checkbox')?.checked).length;
            const allSelected = checked > 0 && checked === matchingRows.length;
            selectAll.disabled = matchingRows.length === 0;
            selectAll.title = allSelected ? '取消本组选择' : '选择此分组';
            selectAll.setAttribute('aria-pressed', allSelected ? 'true' : checked ? 'mixed' : 'false');
            selectAll.firstElementChild.classList.toggle('fa-list-check', !allSelected);
            selectAll.firstElementChild.classList.toggle('fa-minus', allSelected);
        }
        if (this.cancelSelectionButton) this.cancelSelectionButton.hidden = selected === 0;
        const counter = this.organizerRoot?.querySelector('[data-cla-regex-count]');
        if (counter) counter.textContent = `${visible} 条·已选 ${selected} 条`;
        if (!selected && this.autoBulkEdit && !this.nameSelection?.gesture?.active) {
            const input = this.autoBulkEdit;
            this.autoBulkEdit = null;
            if (input === document.querySelector('#regex_bulk_edit') && input.checked) this.changeBulkEdit(input, false);
        }
    }

    toggleOrganizer() {
        this.organizerOpen = !this.organizerOpen;
        if (this.organizerRoot) this.organizerRoot.hidden = !this.organizerOpen;
        this.organizerButton?.classList?.toggle('active', this.organizerOpen);
        this.organizerButton?.setAttribute?.('aria-pressed', String(this.organizerOpen));
        if (this.organizerOpen) this.enableBulkEdit();
        this.applyOrganizerFilters();
    }

    enableBulkEdit() {
        const bulkEdit = document.querySelector('#regex_bulk_edit');
        if (!bulkEdit || bulkEdit.checked) return;
        this.autoBulkEdit = bulkEdit;
        this.changeBulkEdit(bulkEdit, true);
    }

    changeBulkEdit(input, checked) {
        this.changingBulkEdit = true;
        try {
            input.checked = checked;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        } finally { this.changingBulkEdit = false; }
    }

    setRowSelected(row, selected, { notify = true } = {}) {
        const checkbox = row?.querySelector?.('.regex_bulk_checkbox');
        row?.classList?.toggle?.('cla-regex-selected', selected);
        if (!checkbox || checkbox.checked === selected) return false;
        checkbox.checked = selected;
        if (notify) checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }

    setRowsSelected(rows, selected) {
        let changed;
        for (const row of rows) if (this.setRowSelected(row, selected, { notify: false })) changed = row;
        // Cloned copies lack the native row handler until the next list render.
        // Notify a native row when available so its bulk controls read the new selection.
        if (changed?.hasAttribute?.('data-cla-regex-copy-row')) {
            changed = this.getRows().find(row => !row.hasAttribute('data-cla-regex-copy-row')) || changed;
        }
        changed?.querySelector('.regex_bulk_checkbox')?.dispatchEvent(new Event('change', { bubbles: true }));
    }

    selectRow(row, selected, { range = false } = {}) {
        this.enableBulkEdit();
        const visibleRows = this.getVisibleRows();
        if (range && this.lastSelectedRow && visibleRows.includes(this.lastSelectedRow)) {
            const start = visibleRows.indexOf(this.lastSelectedRow);
            const end = visibleRows.indexOf(row);
            this.setRowsSelected(visibleRows.slice(Math.min(start, end), Math.max(start, end) + 1), selected);
        } else {
            this.setRowSelected(row, selected);
        }
        this.lastSelectedRow = row;
        this.updateOrganizerCount();
    }

    selectVisibleRows(selected) {
        this.enableBulkEdit();
        this.setRowsSelected(this.getVisibleRows(), selected);
        this.updateOrganizerCount();
    }

    clearRowSelection() {
        this.setRowsSelected(this.getRows(), false);
        this.lastSelectedRow = null;
        this.updateOrganizerCount();
    }

    isRowSelectionEnabled() {
        return this.organizerOpen || Boolean(document.querySelector('#regex_bulk_edit')?.checked);
    }

    getType(typeKey) {
        return typeKey ? this.engine?.SCRIPT_TYPES?.[typeKey] : undefined;
    }

    getToggleContext(element) {
        const label = element.closest('.regex-script-label[id]');
        const type = this.getType(getTypeKey(element));
        const checkbox = label?.querySelector('.disable_regex');
        if (!label || !checkbox || type === undefined) return null;
        const scripts = this.engine?.getScriptsByType?.(type);
        if (typeof this.engine?.saveScriptsByType !== 'function'
            || !scripts?.some(script => String(script.id) === label.id)) return null;
        return { label, type, checkbox };
    }

    enqueue(task) {
        const generation = this.generation;
        const run = () => this.started && generation === this.generation ? task() : undefined;
        this.saveQueue = this.saveQueue.then(run, run).catch(error => {
            console.error('[CloudMoon · 云月 · 加速] 正则保存适配失败', error);
            globalThis.toastr?.error?.(`操作未完成：${error.message || '请检查连接后重试'}`, 'CloudMoon · 云月 · 加速');
        });
        return this.saveQueue;
    }

    onClick(event) {
        if (!this.started || !(event.target instanceof Element)) return;
        const target = event.target;
        if (this.collectionMenu && !this.collectionMenu.contains(target)) this.closeCollectionMenu();
        if (this.regexRoot && !this.regexRoot.contains(target)
            && !target.closest('.popup-button-ok, .cla-regex-organizer-toggle')) return;
        if (target.closest('.cla-regex-cancel-selection')) {
            event.preventDefault(); event.stopImmediatePropagation();
            this.nameSelection?.cancel(); this.finishPointerGesture(false);
            this.clearRowSelection(); return;
        }
        // Native select-all changes checkbox properties without firing change.
        if (target.closest('#bulk_select_all_toggle')) {
            const generation = this.generation;
            setTimeout(() => { if (this.started && this.generation === generation) this.updateOrganizerCount(); }, 0);
        }
        if (target.closest('.cla-regex-organizer-toggle')) {
            event.preventDefault();
            this.toggleOrganizer();
            return;
        }

        const copyButton = target.closest('.cla-regex-copy');
        if (copyButton) {
            this.copyRuleFromAction(copyButton);
            return;
        }

        const localExport = target.closest('[data-cla-regex-copy-row] .export_regex');
        if (localExport) {
            const row = localExport.closest('.regex-script-label');
            const type = this.getType(getTypeKey(row));
            const script = this.engine.getScriptsByType(type)?.find(item => String(item.id) === row.id);
            if (script) {
                void import('../../../../utils.js').then(({ download }) => {
                    const name = String(script.scriptName).replace(/[^\p{L}\p{N}_-]+/gu, '-');
                    download(JSON.stringify(script, null, 4), `regex-${name}.json`, 'application/json');
                }).catch(error => globalThis.toastr?.error?.(error.message, '导出正则'));
            }
            return;
        }

        const editButton = target.closest('.edit_existing_regex');
        if (editButton) {
            const label = editButton.closest('.regex-script-label[id]');
            const typeKey = getTypeKey(editButton);
            if (label?.hasAttribute?.('data-cla-regex-copy-row')) {
                void this.openCopiedRuleEditor({ id: label.id, typeKey, scopeKey: this.getCollectionContext(typeKey) })
                    .catch(error => globalThis.toastr?.error?.(error.message, '正则编辑'));
                return;
            }
            this.editorContext = label && typeKey ? { id: label.id, typeKey, scopeKey: this.getCollectionContext(typeKey), opened: false } : null;
            const key=this.editorDraftKey(this.editorContext);
            const failed=this.failedEditorDrafts.get(key);
            if (this.pendingEditorWrites.has(key) || (failed && this.restoreEditorDraft(failed))) {
                event.preventDefault();event.stopImmediatePropagation();
            }
            return;
        }

        if (target.closest('#open_regex_editor, #open_scoped_editor, #open_preset_editor')) {
            this.editorContext = null;
            return;
        }

        const saveButton = target.closest('.popup-button-ok');
        const popup = saveButton?.closest('.popup');
        const editor = popup?.querySelector('.regex_editor');
        const popupInstance = this.popupApi.Popup?.util?.popups?.find(item => item.dlg === popup);
        if(saveButton && editor && this.busyEditors.has(editor)) {
            event.preventDefault();event.stopImmediatePropagation();return;
        }
        if (saveButton && popup && editor && this.editorContext && popupInstance) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (this.busyEditors.has(editor)) return;
            const context = { ...this.editorContext };
            const previous = this.engine.getScriptsByType(this.getType(context.typeKey))?.find(script => String(script.id) === String(context.id));
            if (!previous) return;
            const draft = readEditorDraft(editor, context.id, previous);
            if (!draft.scriptName) {
                globalThis.toastr?.error?.('正则名称不能为空', 'CloudMoon · 云月 · 加速');
                return;
            }
            const busyEditors = this.busyEditors;
            busyEditors.add(editor);
            const restore = this.lockButton(saveButton);
            const key=this.editorDraftKey(context);
            const entry={popupInstance,editor,context,draft,generation:this.generation};
            // Native closing begins on the click, independently of the write queue/network.
            entry.closing=Promise.resolve(popupInstance.completeCancelled()).catch(error=>console.debug('[CloudMoon · 云月 · 加速] 编辑器关闭失败',error));
            this.pendingEditorWrites.set(key,entry);
            this.failedEditorDrafts.set(key,entry);
            if(this.editorDraftKey(this.editorContext)===key)this.editorContext=null;
            this.enqueue(async () => {
                try {
                    await this.saveExistingEditor({ popupInstance, editor, context, draft, closed:true });
                    if(this.failedEditorDrafts.get(key)===entry)this.failedEditorDrafts.delete(key);
                } catch(error) {
                    await entry.closing;
                    if (!this.started || entry.generation !== this.generation) return;
                    if(!this.failedEditorDrafts.has(key) || this.failedEditorDrafts.get(key)===entry)this.failedEditorDrafts.set(key,entry);
                    this.restoreEditorDraft(entry);
                    throw new Error(`保存失败，草稿已保留；可再次打开该正则继续编辑。${error.message||error}`);
                } finally {
                    restore();busyEditors.delete(editor);
                    if(this.pendingEditorWrites.get(key)===entry)this.pendingEditorWrites.delete(key);
                }
            });
            return;
        }

        const deleteButton = target.closest('.delete_regex, #bulk_delete_regex');
        if (deleteButton && typeof this.popupApi.Popup?.show?.confirm === 'function') {
            const labels = deleteButton.id === 'bulk_delete_regex'
                ? this.getRows().filter(row => row.querySelector('.regex_bulk_checkbox')?.checked)
                : [deleteButton.closest('.regex-script-label[id]')].filter(Boolean);
            if (!labels.length || labels.some(label => !this.getToggleContext(label))) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (this.deletePending) return;
            const pending = {};
            this.deletePending = pending;
            const contexts = new Map(labels.map(label => [getTypeKey(label), this.getCollectionContext(getTypeKey(label))]));
            const restore = this.lockButton(deleteButton);
            void (async () => {
                try {
                    const confirmed = await this.popupApi.Popup.show.confirm('删除正则', `确定删除选中的 ${labels.length} 条正则吗？`);
                    if (!confirmed || this.deletePending !== pending) return;
                    const optimistic=this.detachDeleteRows(labels,contexts);
                    restore();
                    if(this.deletePending===pending)this.deletePending=false;
                    await this.enqueue(async()=>{
                        try { await this.saveDelete(labels,contexts,optimistic); }
                        finally { optimistic.restore(); }
                    });
                } catch(error) {
                    globalThis.toastr?.error?.(error.message||String(error),'正则删除');
                } finally { restore(); if (this.deletePending === pending) this.deletePending = false; }
            })();
            return;
        }

        const toggleIcon = target.closest('.regex-toggle-on, .regex-toggle-off');
        if (toggleIcon) {
            // Scope permission switches reuse these icons. Leave their native
            // label/checkbox activation intact; only own known script rows.
            const context = this.getToggleContext(toggleIcon);
            if (!context) return;
            const disabled = toggleIcon.classList.contains('regex-toggle-on');
            event.preventDefault();
            event.stopImmediatePropagation();
            context.checkbox.checked = disabled;
            this.enqueue(() => this.saveToggle(toggleIcon, disabled));
            return;
        }

        const bulkButton = target.closest('#bulk_enable_regex, #bulk_disable_regex');
        if (bulkButton) {
            const selected = [...document.querySelectorAll('#regex_container .regex-script-label:has(.regex_bulk_checkbox:checked)')];
            if (!selected.length) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            this.enqueue(() => this.saveBulkToggle(selected, bulkButton.id === 'bulk_disable_regex'));
        }
    }

    onInput(event) {
        if (!this.started || !(event.target instanceof HTMLInputElement)) return;
        if (!event.target.matches('.disable_regex')) return;
        if (!this.getToggleContext(event.target)) return;
        const disabled = event.target.checked;
        event.stopImmediatePropagation();
        this.enqueue(() => this.saveToggle(event.target, disabled));
    }

    onChange(event) {
        if (!this.started) return;
        if (event.target?.matches?.('#regex_bulk_edit')) {
            if (!this.changingBulkEdit) this.autoBulkEdit = null;
            if (!event.target.checked) {
                this.nameSelection?.cancel(); this.finishPointerGesture(false);
                this.clearRowSelection();
            }
            return;
        }
        if (!event.target?.matches?.('.regex_bulk_checkbox')) return;
        const row = event.target.closest?.('.regex-script-label');
        row?.classList?.toggle?.('cla-regex-selected', event.target.checked);
        this.updateOrganizerCount();
    }

    onPointerDown(event) {
        if (!this.started || event.button > 0 || event.isPrimary === false || this.groupDrag || this.selectionGesture) return;
        const collectionHandle = event.target?.closest?.('.cla-regex-collection-order-handle');
        if (collectionHandle) {
            const header = collectionHandle.closest('[data-cla-regex-fold]');
            const scope = header?.dataset.claRegexDropScope;
            if (!scope || header.hidden) return;
            this.groupDrag = { kind: 'collection', pointerId: event.pointerId, source: collectionHandle, scope,
                context: this.getCollectionContext(scope), collection: header.dataset.claRegexFold, header, rows: [],
                dropContexts: this.getScopeDropContexts(scope),
                x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, active: false, target: null,
                scroller: this.findGestureScroller(header) };
            this.listenForPointerGesture();
            collectionHandle.setPointerCapture?.(event.pointerId);
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        const handle = event.target?.closest?.('.cla-regex-group-handle');
        if (handle) {
            const row = handle.closest('.regex-script-label');
            if (!row || row.hidden) return;
            const scope = getTypeKey(row);
            const selected = Boolean(row.querySelector('.regex_bulk_checkbox')?.checked);
            const rows = selected ? this.getRows().filter(item => getTypeKey(item) === scope && item.querySelector('.regex_bulk_checkbox')?.checked) : [row];
            this.groupDrag = { pointerId: event.pointerId, source: handle, scope, context: this.getCollectionContext(scope), rows,
                collection: row.dataset.claRegexCollection,
                dropContexts: this.getScopeDropContexts(scope),
                x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, active: false, target: null };
            this.groupDrag.scroller = this.findGestureScroller(row);
            this.listenForPointerGesture();
            handle.setPointerCapture?.(event.pointerId);
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }

    }

    getScopeDropContexts(source) {
        const contexts = new Map();
        for (const scope of Object.keys(SCOPE_NAMES)) {
            if (scope === source) continue;
            const key = this.getCollectionContext(scope);
            if (key) contexts.set(scope, key);
        }
        return contexts;
    }

    listenForPointerGesture() {
        document.addEventListener('pointermove', this.onPointerMove, { capture: true, passive: false });
        document.addEventListener('pointerup', this.onPointerEnd, true);
        document.addEventListener('pointercancel', this.onPointerEnd, true);
        document.addEventListener('lostpointercapture', this.onLostPointerCapture, true);
    }

    onPointerMove(event) {
        const gesture = this.groupDrag || this.selectionGesture;
        if (!gesture || event.pointerId !== gesture.pointerId) return;
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        event.preventDefault();
        if (this.groupDrag) event.stopImmediatePropagation();
        this.queuePointerFrame();
    }

    findGestureScroller(row) {
        for (let node = row.parentElement; node && node !== document.body; node = node.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) return node;
        }
        return document.scrollingElement;
    }

    queuePointerFrame() {
        if (this.pointerFrame !== null) return;
        this.pointerFrame = requestAnimationFrame(() => {
            this.pointerFrame = null;
            const gesture = this.groupDrag || this.selectionGesture;
            if (!gesture || !this.started) return;
            this.paintPointerGesture();
            const scroller = gesture.scroller;
            if (scroller) {
                const rect = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
                const speed = gesture.y < rect.top + 40 ? -12 : gesture.y > rect.bottom - 40 ? 12 : 0;
                if (speed) {
                    const before = scroller.scrollTop;
                    scroller.scrollTop += speed;
                    if (before !== scroller.scrollTop) this.queuePointerFrame();
                }
            }
        });
    }

    paintPointerGesture() {
        if (this.groupDrag) {
            const drag = this.groupDrag;
            if (!drag.source.isConnected || drag.context !== this.getCollectionContext(drag.scope)) { this.finishPointerGesture(false); return; }
            if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
            if (!drag.active) this.activateRegexDrag(drag);
            const hit = document.elementFromPoint(drag.x, drag.y);
            const scopeTarget = hit?.closest?.(SCOPE_DROP_SELECTOR);
            const scope = scopeTarget && (scopeTarget.dataset.claRegexDropScope || scopeTarget.dataset.claRegexScopeActions
                || scopeTarget.dataset.claRegexScope || TYPE_BY_LIST_ID[scopeTarget.id] || SCOPE_BY_BLOCK_ID[scopeTarget.id]);
            const targetKey = drag.dropContexts.get(scope);
            drag.transfer = targetKey && targetKey === this.getCollectionContext(scope) ? {
                targetScope: scope, targetKey,
                targetCollection: scopeTarget.dataset.claRegexDropCollection ?? scopeTarget.dataset.claRegexCollection,
            } : null;
            if (drag.transfer) {
                this.setSortTarget(drag, null);
                this.setDropTarget(drag, scopeTarget);
                return;
            }
            if (drag.kind === 'collection') {
                const target = hit?.closest?.('[data-cla-regex-fold]');
                const valid = target?.dataset.claRegexDropScope === drag.scope && target !== drag.header && !target.hidden;
                this.setDropTarget(drag, null);
                this.setSortTarget(drag, valid ? target : null);
                return;
            }
            const target = hit?.closest?.('[data-cla-regex-drop-collection]');
            const valid = target?.dataset.claRegexDropScope === drag.scope ? target : null;
            const row = hit?.closest?.('.regex-script-label');
            const canSort = this.autoCollapseCollections && !this.reorderMode && !row?.hidden
                && row?.dataset.claRegexScope === drag.scope && row.dataset.claRegexCollection === drag.collection
                && !drag.rows.includes(row) && drag.rows.every(member => member.dataset.claRegexCollection === drag.collection);
            this.setSortTarget(drag, canSort && !valid ? row : null);
            this.setDropTarget(drag, valid);
            return;
        }
        const gesture = this.selectionGesture;
        if (!gesture) return;
        const hit = document.elementFromPoint?.(gesture.x, gesture.y);
        const row = hit?.closest?.('.regex-script-label');
        const index = row && !row.hidden ? gesture.visible.indexOf(row) : -1;
        if (index >= 0) {
            // Fill every crossed visual row even if pointer events skip items.
            for (const member of gesture.visible.slice(Math.min(gesture.lastIndex, index), Math.max(gesture.lastIndex, index) + 1)) {
                if (gesture.rows.has(member)) continue;
                gesture.rows.add(member);
                if (this.setRowSelected(member, gesture.selected, { notify: false })) gesture.changed = member;
            }
            gesture.lastIndex = index;
            this.lastSelectedRow = row;
        }
        if (gesture.changed) {
            gesture.changed.querySelector('.regex_bulk_checkbox')?.dispatchEvent(new Event('change', { bubbles: true }));
            gesture.changed = null;
        }
        this.updateOrganizerCount();
    }

    activateRegexDrag(drag) {
        drag.active = true;
        drag.header?.classList.add('cla-regex-group-dragging');
        drag.rows.forEach(row => row.classList.add('cla-regex-group-dragging'));
        if (drag.kind === 'collection' && !drag.dropContexts.size) return;

        const tray = document.createElement('div');
        tray.className = 'cla-regex-drop-tray';
        const label = document.createElement('strong');
        label.textContent = drag.kind === 'collection'
            ? '拖动整个合集' : `拖动 ${drag.rows.length} 条：同组排序，拖到合集归组`;
        tray.append(label);
        for (const [scope, key] of drag.dropContexts) {
            const target = document.createElement('button');
            target.type = 'button';
            target.className = 'cla-regex-drop-scope';
            target.textContent = `移到${SCOPE_NAMES[scope]}`;
            if (scope === 'PRESET') target.title = JSON.parse(key)[2];
            target.dataset.claRegexDropScope = scope;
            tray.append(target);
        }
        if (drag.kind !== 'collection') {
            for (const name of new Set([UNGROUPED_COLLECTION, ...this.getScopeCollections(drag.scope)])) {
                const target = document.createElement('button');
                target.type = 'button';
                target.textContent = name;
                target.dataset.claRegexDropCollection = name;
                target.dataset.claRegexDropScope = drag.scope;
                tray.append(target);
            }
        }
        const bounds = this.regexRoot.getBoundingClientRect();
        const left = Math.max(8, bounds.left);
        // Reserve the source half for sorting headers. A fixed top tray
        // otherwise intercepts the first collection even on desktop.
        const edge = drag.kind === 'collection' && drag.startY < innerHeight / 2 ? 'bottom' : 'top';
        Object.assign(tray.style, { left: `${left}px`, [edge]: '8px', width: `${Math.min(bounds.width, innerWidth - left - 8)}px` });
        document.body.append(tray);
        drag.tray = tray;
    }

    setDropTarget(drag, target) {
        if (drag.target === target) return;
        drag.target?.classList.remove('cla-regex-drop-active');
        drag.target = target;
        target?.classList.add('cla-regex-drop-active');
    }

    setSortTarget(drag, row) {
        const previous = drag.sortTarget;
        const bounds = row?.getBoundingClientRect();
        const after = bounds && drag.y >= bounds.top + bounds.height / 2;
        if ((!row && !previous) || (previous?.row === row && previous.after === after)) return;
        previous?.row.classList.remove('cla-regex-sort-before', 'cla-regex-sort-after');
        if (row) row.classList.add(after ? 'cla-regex-sort-after' : 'cla-regex-sort-before');
        drag.sortTarget = row ? { row, after } : null;
    }

    onPointerEnd(event) {
        const gesture = this.groupDrag || this.selectionGesture;
        if (!gesture || event.pointerId !== gesture.pointerId) return;
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        if (event.type !== 'pointercancel') this.paintPointerGesture();
        this.finishPointerGesture(event.type !== 'pointercancel');
    }

    finishPointerGesture(commit) {
        if (this.pointerFrame !== null) cancelAnimationFrame(this.pointerFrame);
        this.pointerFrame = null;
        const drag = this.groupDrag;
        const selection = this.selectionGesture;
        if (drag || selection) {
            document.removeEventListener('pointermove', this.onPointerMove, true);
            document.removeEventListener('pointerup', this.onPointerEnd, true);
            document.removeEventListener('pointercancel', this.onPointerEnd, true);
            document.removeEventListener('lostpointercapture', this.onLostPointerCapture, true);
        }
        this.groupDrag = null;
        this.selectionGesture = null;
        const source = drag?.source || selection?.source;
        const pointerId = drag?.pointerId ?? selection?.pointerId;
        if (source?.hasPointerCapture?.(pointerId)) source.releasePointerCapture(pointerId);
        if (selection?.changed) selection.changed.querySelector('.regex_bulk_checkbox')?.dispatchEvent(new Event('change', { bubbles: true }));
        if (drag) {
            const name = drag.target?.dataset.claRegexDropCollection;
            const sortTarget = drag.sortTarget;
            sortTarget?.row.classList.remove('cla-regex-sort-before', 'cla-regex-sort-after');
            drag.target?.classList.remove('cla-regex-drop-active');
            drag.rows.forEach(row => row.classList.remove('cla-regex-group-dragging'));
            drag.header?.classList.remove('cla-regex-group-dragging');
            drag.tray?.remove();
            if (commit && drag.active && drag.transfer) {
                const ids = drag.rows.map(row => row.id);
                const collection = drag.kind === 'collection' ? drag.collection : null;
                void this.enqueue(() => this.moveRulesAcrossScopes({
                    sourceScope: drag.scope, sourceKey: drag.context, ids, collection, ...drag.transfer,
                }));
            } else if (commit && drag.active && sortTarget && drag.kind === 'collection') this.runCollectionAction(() => {
                this.moveCollection(drag.scope, drag.collection, sortTarget.row.dataset.claRegexFold, sortTarget.after, drag.context);
            });
            else if (commit && drag.active && sortTarget) {
                this.runCollectionAction(()=>{
                    const preview=this.previewRuleOrder({scope:drag.scope,context:drag.context,collection:drag.collection,
                        sourceIds:drag.rows.map(row=>row.id),targetId:sortTarget.row.id,after:sortTarget.after});
                    if(preview)this.saveRulePreview(preview);
                });
            } else if (commit && drag.active && name) this.runCollectionAction(() => {
                if (drag.context !== this.getCollectionContext(drag.scope)) throw new Error('预设或角色已切换，请重新拖动');
                this.moveRowsToCollection(drag.rows, name);
            });
        }
        this.suppressRowClickUntil = performance.now() + 350;
    }

    lockButton(button) {
        const old = { disabled: button.disabled, busy: button.getAttribute('aria-busy') };
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        let restored=false;
        const restore = () => {
            if(restored)return;
            restored=true;
            button.disabled = old.disabled;
            if (old.busy === null) button.removeAttribute('aria-busy'); else button.setAttribute('aria-busy', old.busy);
            this.pendingRestores.delete(restore);
        };
        this.pendingRestores.add(restore);
        return restore;
    }

    editorDraftKey(context) { return context ? JSON.stringify([context.scopeKey,context.id]) : ''; }

    restoreEditorDraft(entry) {
        const {popupInstance,context,generation}=entry;
        const row=document.getElementById(context.id);
        if(!this.started || generation!==this.generation || context.scopeKey!==this.getCollectionContext(context.typeKey)
            || !row || getTypeKey(row)!==context.typeKey || document.querySelector('.regex_editor, dialog[open]:not([closing])')
            || !popupInstance.dlg || typeof popupInstance.show!=='function')return false;
        popupInstance.dlg.removeAttribute('closing');
        popupInstance.result=popupInstance.value=undefined;
        const popups=this.popupApi.Popup?.util?.popups;
        if(Array.isArray(popups) && !popups.includes(popupInstance))popups.push(popupInstance);
        this.editorContext={...context,opened:true};
        this.failedEditorDrafts.delete(this.editorDraftKey(context));
        void popupInstance.show().catch(error=>{
            if (this.started && generation === this.generation) this.failedEditorDrafts.set(this.editorDraftKey(context),entry);
            console.debug('[CloudMoon · 云月 · 加速] 草稿恢复窗口不可用',error);
        });
        return true;
    }

    detachDeleteRows(labels,contexts) {
        for(const scope of new Set(labels.map(getTypeKey))) {
            if(!this.started || contexts.get(scope)!==this.getCollectionContext(scope))throw new Error('预设或角色已切换，请重新删除');
        }
        const records=new Map(),scopes=new Map(labels.map(row=>[row,getTypeKey(row)]));
        for(const row of labels) {
            if(!row.parentNode)continue;
            const scope=getTypeKey(row),anchor=document.createComment('regex delete');
            row.before(anchor);row.remove();records.set(row,{anchor,scope});
        }
        const commit=rows=>{
            for(const row of rows){records.get(row)?.anchor.remove();records.delete(row);}
        };
        const restore=()=>{
            for(const [row,{anchor,scope}] of records) {
                if(anchor.isConnected && contexts.get(scope)===this.getCollectionContext(scope))anchor.replaceWith(row);
                else anchor.remove();
            }
            records.clear();this.pendingRestores.delete(restore);
            if(this.started)this.scheduleOrganizerRefresh();
        };
        this.pendingRestores.add(restore);
        this.scheduleOrganizerRefresh();
        return {commit,restore,scopes};
    }

    async persistScripts(type, scripts, { allowScope = true, scopeKey = undefined } = {}) {
        const scope = Object.keys(this.engine.SCRIPT_TYPES).find(key => this.engine.SCRIPT_TYPES[key] === type);
        if (scopeKey !== undefined && scopeKey !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新操作');
        const previous = [...(this.engine.getScriptsByType(type) || [])];
        const engine = this.engine;
        const submitted=[...scripts];
        try { await engine.saveScriptsByType(scripts, type); }
        catch (error) {
            // Native preset saving updates memory before awaiting the server.
            // Restore only our own array; never overwrite a newer external edit.
            if (scripts.length===submitted.length && scripts.every((script,index)=>script===submitted[index])) {
                scripts.splice(0, scripts.length, ...previous);
            }
            throw error;
        }
        if (!this.started || this.engine !== engine || (scopeKey !== undefined && scopeKey !== this.getCollectionContext(scope))) return;
        if (allowScope && type === this.engine.SCRIPT_TYPES.SCOPED) {
            this.engine.allowScopedScripts?.(this.scriptApi.characters?.[this.scriptApi.this_chid]);
        } else if (allowScope && type === this.engine.SCRIPT_TYPES.PRESET) {
            this.engine.allowPresetScripts?.(this.engine.getCurrentPresetAPI?.(), this.engine.getCurrentPresetName?.());
        }
        // Native compilation is keyed by the fully expanded findRegex string.
        // Changing a rule does not invalidate every other compiled pattern.
        // GLOBAL already schedules its save. Scoped/preset writes are awaited
        // by the official API; permission helpers save only when they change.
    }

    copyRuleFromAction(button) {
        if (!this.started || !this.collectionsEnabled || button.getAttribute('aria-busy') === 'true') return;
        const row = button.closest('.regex-script-label[id]');
        const scope = getTypeKey(row);
        const context = this.getCollectionContext(scope);
        if (!row || !context) return;
        const restore = this.lockButton(button);
        const generation = this.generation;
        void this.enqueue(async () => {
            const { uuidv4 } = await import('../../../../utils.js');
            if (!this.started || generation !== this.generation || !this.collectionsEnabled) return;
            await this.duplicateRule(scope, row.id, context, uuidv4);
            const expand = row.querySelector('input[name="regex_expand"]');
            if (expand) expand.checked = false;
            globalThis.toastr?.success?.('已复制到下方，副本默认停用', '正则复制');
        }).finally(restore);
    }

    async loadScopeMove() {
        const [{ ContentTransferService, NativeTransferRepository }, presetApi, { uuidv4 }] = await Promise.all([
            import('./transfer-tools.js'),
            import('../../../../preset-manager.js'),
            import('../../../../utils.js'),
        ]);
        const repository = new NativeTransferRepository({
            scriptApi: this.scriptApi, presetApi, extensionSettings: this.extensionSettings, verifyCurrentCharacter: true,
        });
        return { service: new ContentTransferService(repository), uuidv4 };
    }

    async moveRulesAcrossScopes({ sourceScope, sourceKey, targetScope, targetKey, ids, collection = null, targetCollection }) {
        const generation = this.generation;
        const valid = () => this.started && this.collectionsEnabled && this.generation === generation
            && sourceKey === this.getCollectionContext(sourceScope) && targetKey === this.getCollectionContext(targetScope);
        const checkContext = () => {
            if (!sourceKey || !targetKey || sourceScope === targetScope || !valid()) throw new Error('正则范围已变化，请重新拖动');
        };
        checkContext();
        const { service, uuidv4 } = await this.loadScopeMove();
        checkContext();
        const job = await service.prepare('regex', getTransferRef(sourceKey), getTransferRef(targetKey), ids);
        checkContext();
        const selection = new Set(ids);
        const rules = job.sourceData.filter(rule => collection === null ? selection.has(String(rule.id))
            : this.getAssignedCollection(sourceScope, String(rule.id), rule.scriptName) === collection);
        if (collection !== null) job.ids = rules.map(rule => String(rule.id));
        if (!rules.length && (collection === null || !this.getCollectionState(sourceScope).groups.includes(collection))) {
            throw new Error('拖动的正则已不存在，请重新操作');
        }
        const targetGroups = rules.map(rule => collection ?? targetCollection
            ?? this.getAssignedCollection(sourceScope, String(rule.id), rule.scriptName));
        const applyResult = ({ created, moved }) => {
            const targetState = this.getCollectionState(targetScope, targetKey);
            for (const group of new Set(collection === null ? targetGroups : [collection])) {
                if (group !== UNGROUPED_COLLECTION && !targetState.groups.includes(group)) targetState.groups.push(group);
                if (valid()) this.openCollections.add(getRegexCollectionKey(targetScope, group));
            }
            targetState.assignments = { ...targetState.assignments,
                ...Object.fromEntries(created.map((id, index) => [id, targetGroups[index]])) };
            this.saveCollectionState(targetScope, targetState, targetKey);
            if (moved) {
                const sourceState = this.getCollectionState(sourceScope, sourceKey);
                for (const rule of rules) delete sourceState.assignments[String(rule.id)];
                if (collection !== null) {
                    sourceState.groups = sourceState.groups.filter(group => group !== collection);
                    sourceState.order = sourceState.order.filter(group => group !== collection);
                }
                this.saveCollectionState(sourceScope, sourceState, sourceKey);
            }
            this.scriptApi.saveSettingsDebounced?.();
            if (valid()) {
                this.refreshMovedRules(sourceScope, targetScope, rules, created, moved);
                if (created.length) this.onSaved?.();
            }
        };
        if (rules.length) {
            let result;
            try {
                result = await service.execute(job, { move: true, valid, uuid: uuidv4 });
            } catch (error) {
                if (error.created?.length) {
                    applyResult({ created: error.created, moved: false });
                    throw new Error(`目标已保存副本，来源原件保留：${error.message}`);
                }
                throw error;
            }
            applyResult(result);
            globalThis.toastr?.success?.(`已移动 ${result.count} 条到${SCOPE_NAMES[targetScope]}`, '正则分组');
        } else {
            applyResult({ created: [], moved: true });
            globalThis.toastr?.success?.(`已移动空合集到${SCOPE_NAMES[targetScope]}`, '正则分组');
        }
    }

    refreshMovedRules(sourceScope, targetScope, rules, created, moved) {
        const targetList = document.getElementById(Object.keys(TYPE_BY_LIST_ID).find(id => TYPE_BY_LIST_ID[id] === targetScope));
        const sourceRows = new Map(this.getRows().filter(row => getTypeKey(row) === sourceScope).map(row => [row.id, row]));
        const targetIds = new Set([...(targetList?.children || [])].map(row => row.id));
        const removed = [];
        for (let index = 0; index < rules.length; index++) {
            const rule = rules[index];
            const source = sourceRows.get(String(rule.id));
            if (!source) continue;
            if (targetList && !targetIds.has(created[index])) {
                targetList.append(this.createLocalRuleRow(source, { ...rule, id: created[index] }));
            }
            if (moved) removed.push(source);
        }
        this.setRowsSelected(removed, false);
        for (const row of removed) row.remove();
        this.refreshOrganizerRows();
    }

    async duplicateRule(scope, sourceId, scopeKey, createId) {
        if (!scopeKey || scopeKey !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换，请重新操作');
        const generation = this.generation;
        const type = this.getType(scope);
        if (type === undefined) throw new Error('找不到当前正则范围');
        const current = this.engine.getScriptsByType(type) || [];
        const index = current.findIndex(script => String(script.id) === sourceId);
        if (index < 0) throw new Error('找不到原正则');
        const source = current[index];
        const id = createId();
        if (!id || current.some(script => String(script.id) === id)) throw new Error('无法创建副本，请重试');
        const copy = { ...structuredClone(source), id, disabled: true };
        const names = new Set(current.map(script => script.scriptName));
        const copyName = `${source.scriptName}（副本）`;
        copy.scriptName = copyName;
        for (let number = 2; names.has(copy.scriptName); number++) {
            copy.scriptName = `${source.scriptName}（副本 ${number}）`;
        }
        const next = [...current];
        next.splice(index + 1, 0, copy);
        await this.persistScripts(type, next, { allowScope: false, scopeKey });
        const state = this.getCollectionState(scope, scopeKey);
        if (Object.hasOwn(state.assignments, sourceId)) {
            state.assignments = { ...state.assignments, [copy.id]: state.assignments[sourceId] };
            this.saveCollectionState(scope, state, scopeKey);
            this.scriptApi.saveSettingsDebounced?.();
        }
        if (this.started && this.generation === generation && scopeKey === this.getCollectionContext(scope)) {
            this.insertCopiedRow(scope, sourceId, copy);
        }
        return copy;
    }

    insertCopiedRow(scope, sourceId, copy) {
        const listId = Object.keys(TYPE_BY_LIST_ID).find(id => TYPE_BY_LIST_ID[id] === scope);
        const list = document.getElementById(listId);
        const rows = [...(list?.children || [])];
        const source = rows.find(row => row.id === sourceId);
        if (!source || rows.some(row => row.id === copy.id)) return;
        source.after(this.createLocalRuleRow(source, copy));
        this.refreshOrganizerRows();
    }

    createLocalRuleRow(source, script) {
        // Native list rendering replaces these rows on the next scope refresh.
        const row = source.cloneNode(true);
        row.id = script.id;
        row.dataset.claRegexCopyRow = '';
        row.classList.remove('cla-regex-selected');
        const name = row.querySelector('.regex_script_name');
        name.textContent = name.title = script.scriptName;
        row.querySelector('.disable_regex').checked = Boolean(script.disabled);
        row.querySelector('.regex_bulk_checkbox').checked = false;
        row.querySelector('input[name="regex_expand"]').checked = false;
        row.querySelector('.cla-regex-copy')?.remove();
        row.querySelectorAll('.move_to_global, .move_to_preset, .move_to_scoped').forEach(button => button.remove());
        return row;
    }

    async openCopiedRuleEditor(context) {
        const generation = this.generation;
        const { renderExtensionTemplateAsync } = await import('../../../../extensions.js');
        const markup = await renderExtensionTemplateAsync('regex', 'editor');
        if (!this.started || generation !== this.generation || context.scopeKey !== this.getCollectionContext(context.typeKey)) return;
        const type = this.getType(context.typeKey);
        const script = this.engine.getScriptsByType(type)?.find(item => String(item.id) === context.id);
        if (!script) return;
        const template = document.createElement('template');
        template.innerHTML = markup;
        const editor = template.content.querySelector('.regex_editor');
        const fields = {
            '.regex_script_name': script.scriptName,
            '.find_regex': script.findRegex,
            '.regex_replace_string': script.replaceString,
            '.regex_trim_strings': script.trimStrings?.join('\n'),
            'select[name="substitute_regex"]': script.substituteRegex ?? 0,
            'input[name="min_depth"]': script.minDepth,
            'input[name="max_depth"]': script.maxDepth,
        };
        for (const [selector, value] of Object.entries(fields)) editor.querySelector(selector).value = value ?? '';
        for (const [input, property] of Object.entries({
            disabled: 'disabled', only_format_display: 'markdownOnly', only_format_prompt: 'promptOnly', run_on_edit: 'runOnEdit',
        })) editor.querySelector(`input[name="${input}"]`).checked = Boolean(script[property]);
        for (const input of editor.querySelectorAll('input[name="replace_position"]')) {
            input.checked = script.placement?.includes(Number(input.value)) ?? false;
        }
        const testMode = editor.querySelector('#regex_test_mode');
        const updateTest = () => {
            if (!testMode || testMode.classList.contains('displayNone')) return;
            const input = editor.querySelector('#regex_test_input');
            const output = editor.querySelector('#regex_test_output');
            if (!input || !output) return;
            const draft = readEditorDraft(editor, context.id, script);
            output.value = this.engine?.runRegexScript?.({ ...draft, disabled: false }, input.value) || '';
        };
        editor.querySelector('#regex_test_mode_toggle')?.addEventListener('click', () => {
            testMode?.classList.toggle('displayNone');
            updateTest();
        });
        editor.addEventListener('input', updateTest);
        let saving = false;
        this.editorContext = null;
        const popup = new this.popupApi.Popup(editor, this.popupApi.POPUP_TYPE.CONFIRM, '', {
            okButton: '保存',
            cancelButton: '取消',
            allowVerticalScrolling: true,
            onClosing: async instance => {
                if (saving) return false;
                if (instance.result !== (this.popupApi?.POPUP_RESULT?.AFFIRMATIVE ?? 1)) return true;
                if (!this.started || generation !== this.generation || context.scopeKey !== this.getCollectionContext(context.typeKey)) return true;
                const draft = readEditorDraft(editor, context.id, script);
                if (!draft.scriptName) {
                    globalThis.toastr?.error?.('正则名称不能为空', '正则编辑');
                    return false;
                }
                let saved = false;
                saving = true;
                await this.enqueue(async () => {
                    await this.saveExistingEditor({ popupInstance: instance, editor, context, draft, closed: true });
                    saved = true;
                }).finally(() => { saving = false; });
                return saved || !this.started || generation !== this.generation;
            },
        });
        await popup.show();
    }

    async saveExistingEditor({ popupInstance, editor, context, draft: capturedDraft = null, closed = false }) {
        const generation=this.generation;
        const type = this.getType(context.typeKey);
        const scripts = [...(this.engine.getScriptsByType?.(type) || [])];
        const index = scripts.findIndex(script => String(script.id) === String(context.id));
        if (type === undefined || index < 0) throw new Error('找不到正在编辑的正则');
        if (context.scopeKey !== undefined && context.scopeKey !== this.getCollectionContext(context.typeKey)) throw new Error('预设或角色已切换，请重新打开编辑器');
        const draft = capturedDraft || readEditorDraft(editor, context.id, scripts[index]);
        if (!draft.scriptName) {
            globalThis.toastr?.error?.('正则名称不能为空', 'CloudMoon · 云月 · 加速');
            return;
        }
        const changed = JSON.stringify(scripts[index]) !== JSON.stringify(draft);
        const previousScript = scripts[index];
        if (changed) {
            scripts[index] = draft;
            await this.persistScripts(type, scripts, { scopeKey: context.scopeKey });
            // Native row export/move handlers retain their original object.
            Object.assign(previousScript, draft);
        }
        if (!this.started || generation!==this.generation || (context.scopeKey !== undefined && context.scopeKey !== this.getCollectionContext(context.typeKey))) return;
        const labelName = document.getElementById(context.id)?.querySelector('.regex_script_name');
        if (labelName) {
            labelName.textContent = draft.scriptName;
            labelName.title = draft.scriptName;
        }
        const checkbox = document.getElementById(context.id)?.querySelector('.disable_regex');
        if (checkbox) checkbox.checked = Boolean(draft.disabled);
        if (!closed && capturedDraft && JSON.stringify(readEditorDraft(editor, context.id, draft)) !== JSON.stringify(draft)) {
            if (changed) this.onSaved?.();
            globalThis.toastr?.info?.('上一版已保存，窗口中还有新的修改，请再次保存', 'CloudMoon · 云月 · 加速');
            return;
        }
        // Start native closing before scheduling expensive chat impact work.
        const closing = closed ? null : popupInstance.completeCancelled();
        if (this.editorDraftKey(this.editorContext) === this.editorDraftKey(context)) this.editorContext = null;
        if (changed) this.onSaved?.();
        await closing;
    }

    async saveDelete(labels, contexts, optimistic = null) {
        const grouped = new Map();
        for (const label of labels) {
            const scope = optimistic?.scopes?.get(label) ?? getTypeKey(label);
            if (!grouped.has(scope)) grouped.set(scope, []);
            grouped.get(scope).push(label);
        }
        let completed = 0;
        const failures = [];
        for (const [scope, rows] of grouped) {
            try {
                if (!this.started || contexts.get(scope) !== this.getCollectionContext(scope)) throw new Error('预设或角色已切换');
                const type = this.getType(scope);
                const current = this.engine.getScriptsByType(type) || [];
                const ids = new Set(rows.map(row => row.id));
                const next = current.filter(script => !ids.has(String(script.id)));
                if (next.length === current.length) { optimistic?.commit(rows); continue; }
                await this.persistScripts(type, next, { allowScope: false, scopeKey: contexts.get(scope) });
                completed += current.length - next.length;
                if(optimistic)optimistic.commit(rows);
                else if (this.started && contexts.get(scope) === this.getCollectionContext(scope)) rows.forEach(row => row.remove());
            } catch (error) { failures.push(error.message); }
        }
        if (completed && this.started) {
            this.scheduleOrganizerRefresh();
            this.onSaved?.();
        }
        if (failures.length) throw new Error(`已删除 ${completed} 条；未完成的规则已保留：${failures.join('；')}`);
    }

    async saveToggle(element, disabled) {
        const label = element.closest('.regex-script-label[id]');
        const type = this.getType(getTypeKey(element));
        if (!label || type === undefined) return;
        const scripts = [...(this.engine.getScriptsByType?.(type) || [])];
        const index = scripts.findIndex(script => String(script.id) === label.id);
        if (index < 0 || Boolean(scripts[index].disabled) === Boolean(disabled)) return;
        scripts[index] = { ...scripts[index], disabled: Boolean(disabled) };
        await this.persistScripts(type, scripts);
        const checkbox = label.querySelector('.disable_regex');
        if (checkbox) checkbox.checked = Boolean(disabled);
        this.onSaved?.();
    }

    async saveBulkToggle(labels, disabled) {
        const grouped = new Map();
        for (const label of labels) {
            const type = this.getType(getTypeKey(label));
            if (type === undefined) continue;
            if (!grouped.has(type)) grouped.set(type, new Set());
            grouped.get(type).add(label.id);
        }
        let changed = false;
        for (const [type, ids] of grouped) {
            const current = this.engine.getScriptsByType?.(type) || [];
            const scripts = current.map(script => ids.has(String(script.id))
                ? { ...script, disabled: Boolean(disabled) }
                : script);
            if (scripts.some((script, index) => script !== current[index] && Boolean(current[index].disabled) !== Boolean(disabled))) {
                await this.persistScripts(type, scripts);
                changed = true;
            }
        }
        labels.forEach(label => {
            const checkbox = label.querySelector('.disable_regex');
            if (checkbox) checkbox.checked = Boolean(disabled);
        });
        if (changed) this.onSaved?.();
    }

    stop() {
        this.generation += 1;
        if (!this.started) return;
        this.nameSelection?.destroy(); this.nameSelection = null;
        this.clearRowSelection();
        this.cancelSelectionButton?.remove(); this.cancelSelectionButton = null;
        this.started = false;
        this.finishPointerGesture(false);
        for (const restore of [...this.pendingRestores]) restore();
        this.busyEditors = new WeakSet();
        this.deletePending = false;
        for(const preview of this.orderPreviews.values()) {
            if(preview.context===this.getCollectionContext(preview.scope))this.syncRuleRows(preview.scope,this.engine.getScriptsByType(this.getType(preview.scope))||[],{refresh:false});
        }
        this.orderPreviews.clear();
        this.pendingEditorWrites.clear();
        this.failedEditorDrafts.clear();
        document.removeEventListener('click', this.onClick, true);
        this.regexRoot?.removeEventListener('input', this.onInput, true);
        this.regexRoot?.removeEventListener('change', this.onChange, true);
        this.regexRoot?.removeEventListener('pointerdown', this.onPointerDown, true);
        this.regexRoot = null;
        this.observer?.disconnect();
        this.observer = null;
        clearTimeout(this.organizerTimer);
        this.organizerTimer = null;
        this.getRows().forEach(row => {
            row.querySelector('.cla-regex-copy')?.remove();
            row.querySelector('.cla-regex-group-handle')?.remove();
            row.hidden = false;
            row.classList?.remove?.('cla-regex-selected');
            if (row.dataset) {
                delete row.dataset.claRegexCollection;
                delete row.dataset.claRegexScope;
            }
        });
        document.querySelector('#regex_container')?.classList?.remove?.('cla-regex-drag-selecting', 'cla-regex-collections-enabled');
        this.organizerButton?.remove?.();
        document.querySelectorAll('[data-cla-regex-scope-actions]').forEach(actions => actions.remove());
        this.reorderButton?.remove?.();
        this.organizeButton?.remove();
        this.organizeButton = null;
        this.clearCollectionFolds();
        this.organizerRoot?.remove?.();
        this.organizerButton = null;
        this.reorderButton = null;
        this.organizerRoot = null;
        this.organizerOpen = false;
        this.autoCollapseCollections = true;
        this.openCollections = createDefaultOpenCollections();
        this.reorderMode = false;
        this.lastSelectedRow = null;
        this.selectionGesture = null;
        this.editorContext = null;
        this.engine = null;
        this.popupApi = null;
        this.scriptApi = null;
    }
}
