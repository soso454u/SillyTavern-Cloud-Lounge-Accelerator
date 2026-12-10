export { default as transferStyles } from '../transfer.css';
import { WORLD_FILTERS, PRESET_FILTERS, entryStatus, countReaderTokens, readerCopy } from '../utils/transfer-reader-stats.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { mountTransferEditorStyles } from '../utils/transfer-editor-style.js';
import { PressSweepSelection } from '../utils/press-sweep-selection.js';
import { TransferDrag } from '../utils/transfer-drag.js';
import { TransferListFilter, transferPage } from '../utils/transfer-list-model.js';
import { ContentTransferService, NativeTransferRepository, fingerprint, editTransferEntry, deleteTransferEntries, transferItems, transferCollection, transferScopeKey, reorderPresetPrompts } from './content-transfer.js';

const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
};
const button = (text, action) => {
    const element = node('button', text, 'menu_button');
    element.type = 'button';
    element.dataset.claTransferAction = action;
    return element;
};

const toolbarIcons = {
    reader: 'M3 4h5a4 4 0 0 1 4 4v13a4 4 0 0 0-4-4H3zm18 0h-5a4 4 0 0 0-4 4v13a4 4 0 0 1 4-4h5z',
    all: 'M3 7l2 2 4-4m-6 9 2 2 4-4m3-5h9m-9 7h9m-9 5h9',
    clear: 'M3 7h7m4 0h7M3 14h7m4 0h7m-12 5h12',
    reload: 'M20 8a8 8 0 1 0 0 8m0-13v5h-5',
    execute: 'M4 12h15m-6-6 6 6-6 6',
    delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
    'delete-world': 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
    refresh: 'M4 4h16v13H4zm4 17h8m-4-4v4',
};

function describeControl(control, title) {
    control.title = title;
    control.setAttribute('aria-label', title);
}

function iconButton(action, title) {
    const control = button('', action);
    control.classList.add('cla-transfer-icon');
    describeControl(control, title);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({
        viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8',
        'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
    })) svg.setAttribute(name, value);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', toolbarIcons[action]);
    svg.append(path);
    control.append(svg);
    return control;
}

function pagination(onPage) {
    const element = node('nav', undefined, 'cla-transfer-pagination');
    element.setAttribute('aria-label', '条目分页');
    const previous = node('button', '‹', 'menu_button'), next = node('button', '›', 'menu_button');
    previous.type = next.type = 'button';
    describeControl(previous, '上一页'); describeControl(next, '下一页');
    const range = node('small');
    previous.addEventListener('click', () => onPage(-1));
    next.addEventListener('click', () => onPage(1));
    element.append(previous, range, next);
    return { element, update(page, locked = false) {
        element.hidden = page.pages <= 1;
        previous.disabled = locked || page.index === 0;
        next.disabled = locked || page.index === page.pages - 1;
        range.textContent = `${page.total ? page.start + 1 : 0}–${page.end} / ${page.total}`;
    } };
}

const itemName = ({ value, id }) => value.comment || value.scriptName || value.name || `条目 ${id}`;
const isRegex = kind => kind === 'character' || kind === 'preset';
const oppositeSide = side => side === 'source' ? 'target' : 'source';

const worldStatusText = {
    blue: '蓝灯 · 常驻',
    green: '绿灯 · 关键词触发',
    vector: '向量触发',
    disabled: '未启用',
};

function worldIndicator(status) {
    const dot = node('span', undefined, 'cla-transfer-entry-dot');
    dot.dataset.status = status;
    dot.title = worldStatusText[status];
    dot.setAttribute('aria-hidden', 'true');
    return dot;
}

// Theme tints may be translucent. The expanded editor always uses an opaque
// surface, including themes that make every native popup transparent.
function editorSurface(element) {
    const style = getComputedStyle(element), canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const sample = color => {
        context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data;
    };
    const text = sample(style.color), tint = sample(style.getPropertyValue('--SmartThemeBlurTintColor').trim() || 'transparent');
    if (tint[3] > 0) return `rgb(${tint[0]}, ${tint[1]}, ${tint[2]})`;
    return text[0] * 0.299 + text[1] * 0.587 + text[2] * 0.114 > 128 ? '#20242c' : '#edf1f5';
}

const expandIcon = (collapse = false) => {
    const control = node('button', undefined, 'cla-transfer-expand'); control.type = 'button';
    control.title = collapse ? '收起编辑' : '放大编辑'; control.setAttribute('aria-label', control.title);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', collapse ? 'M3 9h6V3m12 6h-6V3M3 15h6v6m12-6h-6v6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6');
    svg.append(path); control.append(svg); return control;
};

const backdropUsers = new WeakMap();

export class TransferTools {
    constructor({ scriptApi, extensionSettings = {}, isGenerating = () => false, onRegexSaved = () => {}, loadApis = () => Promise.all([
        import('../../../../world-info.js'), import('../../../../preset-manager.js'), import('../../../../popup.js'), import('../../../../openai.js').catch(() => null),
    ]), loadTokenizer = () => import('../../../../tokenizers.js') } = {}) {
        Object.assign(this, { scriptApi, extensionSettings, isGenerating, onRegexSaved, loadApis, loadTokenizer });
        this.started = true;
        this.generation = 0;
        this.busy = false;
    }

    preparePopup(popup, resize = true) {
        if (resize) popup.dlg?.classList.add('cla-transfer-dialog');
        // Native Popup dialogs are body siblings in the top layer. Keep one
        // native backdrop while this child is open; restore lower layers exactly.
        const lower = [...document.querySelectorAll('dialog[open]')].filter(dialog => dialog !== popup.dlg);
        for (const dialog of lower) {
            const state = backdropUsers.get(dialog) ?? { count: 0, original: dialog.classList.contains('cla-transfer-underlay') };
            state.count++;
            backdropUsers.set(dialog, state);
            dialog.classList.add('cla-transfer-underlay');
        }
        const onClose = popup.onClose;
        popup.onClose = async (...args) => {
            try { await onClose?.(...args); }
            finally {
                for (const dialog of lower) {
                    const state = backdropUsers.get(dialog);
                    if (state && --state.count === 0) {
                        if (!state.original) dialog.classList.remove('cla-transfer-underlay');
                        backdropUsers.delete(dialog);
                    }
                }
            }
        };
    }

    async open() {
        if (!this.started || this.opening || this.view) return;
        this.opening = true;
        const generation = this.generation;
        try {
            const [worldApi, presetApi, popupApi, openaiApi] = await this.loadApis();
            if (!this.started || generation !== this.generation) return;
            this.popupApi = popupApi;
            this.repository = new NativeTransferRepository({ scriptApi: this.scriptApi, worldApi, presetApi, openaiApi });
            this.service = new ContentTransferService(this.repository);
            this.createView();
            const popup = new popupApi.Popup(this.view, popupApi.POPUP_TYPE.TEXT, '', {
                wide: true, large: true, leftAlign: true, okButton: '关闭',
                onClose: () => { this.popup = null; this.nameSelection?.destroy(); this.nameSelection = null; this.dragger?.destroy(); this.dragger = null; this.generation++; this.view = null; this.loadSequence++; this.targetLoadSequence++; },
            });
            this.preparePopup(popup);
            if (popup.buttonControls) this.view.querySelector('.cla-transfer-heading').append(popup.buttonControls);
            this.popup = popup;
            this.chooseKind();
            this.windowClosed = popup.show();
            await this.windowClosed;
        } catch (error) {
            if (this.started) globalThis.toastr?.error?.(error.message || '转移工具暂时不可用', 'CloudMoon · 云月 · 加速');
        } finally {
            await this.stop();
        }
    }

    createView() {
        this.selected = new Set(); this.targetSelected = new Set(); this.activeSide = 'source'; this.items = []; this.targetItems = []; this.loadSequence = 0; this.targetLoadSequence = 0; this.needsReview = false; this.groupOpen = new Map();
        this.filters = { source: new TransferListFilter(), target: new TransferListFilter() };
        this.pagers = new Map(); this.pagedLists = new Map();
        this.renderedRows = {};
        this.renderedGroups = {};
        this.appliedSelection = {};
        this.controlsDirty = true;
        const view = node('div', undefined, 'cla-transfer-tool');
        this.view = view;
        const heading = node('header', undefined, 'cla-transfer-heading');
        heading.append(node('h3', '世界书 / 正则 / 预设转移'));
        const field = (title, name, options = []) => {
            const select = node('select', undefined, 'text_pole');
            select.dataset.claTransferField = name;
            select.setAttribute('aria-label', title);
            for (const [value, text] of options) {
                const option = node('option', text);
                option.value = value;
                select.append(option);
            }
            return select;
        };
        this.kind = field('左侧类型', 'kind', [['world', '世界书'], ['character', '角色正则'], ['preset', '预设正则'], ['prompt', '预设条目']]);
        this.targetKind = field('右侧类型', 'target-kind');
        this.source = field('左侧内容', 'source');
        this.target = field('右侧内容', 'target');
        this.operation = field('转移方式', 'operation', [['copy', '复制'], ['move', '移动']]);
        this.insertionMode = field('目标预设的插入位置', 'insert-mode', [
            ['end', '插到末尾'], ['start', '插到开头'], ['before', '指定条目前'], ['after', '指定条目后'],
        ]);
        this.insertionAnchor = field('目标预设中的参照条目', 'insert-anchor');
        this.insertionMode.addEventListener('change', () => { this.cancelGestures(); this.updateControls(); });
        this.insertionAnchor.addEventListener('change', () => { this.cancelGestures(); this.updateControls(); });

        const searchField = (side, label) => {
            const input = node('input', undefined, 'text_pole');
            input.type = 'search';
            input.placeholder = '搜索条目';
            input.setAttribute('aria-label', `搜索${label}条目（更改搜索会清空该侧选择）`);
            input.setAttribute(`data-cla-transfer-${side}-search`, '');
            return input;
        };
        this.search = searchField('source', '左侧');
        this.targetSearch = searchField('target', '右侧');
        this.sourceCount = node('small', '', 'cla-transfer-count');
        this.targetCount = node('small', '', 'cla-transfer-count');
        this.list = node('div', undefined, 'cla-transfer-list cla-transfer-source-list');
        this.targetList = node('div', undefined, 'cla-transfer-list cla-transfer-target-list cla-transfer-dropzone');

        this.sideButtons = new Map();
        this.readButtons = new Map();
        this.statusFilters = new Map();
        const pane = (side, label, kind, endpoint, search, count, list) => {
            const section = node('section', undefined, 'cla-transfer-pane');
            section.dataset.claTransferPane = side;
            section.setAttribute('aria-label', label);
            list.setAttribute('aria-label', `${label}条目`);
            list.tabIndex = 0;
            const bar = node('div', undefined, 'cla-transfer-pane-bar');
            const activate = button(label, 'activate');
            activate.title = `对${label}条目使用底部工具栏`;
            activate.addEventListener('click', () => { this.activeSide = side; this.updateSelectionChecks(); });
            this.sideButtons.set(side, activate);
            const read = iconButton('reader', `查看${label}全部内容`);
            read.addEventListener('click', () => void this.openReader(side));
            this.readButtons.set(side, read);
            bar.append(activate, count, read);
            const filters = node('div', undefined, 'cla-transfer-filters');
            const status = field(`${label}条目状态`, `${side}-status`);
            this.statusFilters.set(side, status);
            status.addEventListener('change', () => {
                this.cancelGestures();
                const shown = new Set(this.filtered(side).map(item => item.id));
                const selection = this.selectionFor(side);
                for (const id of selection) if (!shown.has(id)) selection.delete(id);
                if (side === 'source') this.renderItems();
                else { this.renderTarget(); this.updateSelectionChecks(); }
            });
            filters.append(kind, endpoint, search, status);
            const pager = pagination(delta => this.changePage(side, delta));
            pager.element.hidden = true;
            this.pagers.set(side, pager);
            section.append(bar, filters, list, pager.element);
            return section;
        };
        this.leftPane = pane('source', '左侧', this.kind, this.source, this.search, this.sourceCount, this.list);
        this.rightPane = pane('target', '右侧', this.targetKind, this.target, this.targetSearch, this.targetCount, this.targetList);
        const columns = node('div', undefined, 'cla-transfer-columns');
        columns.append(this.leftPane, this.rightPane);

        this.executeButton = iconButton('execute', '复制到右侧');
        this.reloadButton = iconButton('reload', '重新加载两侧');
        this.refreshButton = iconButton('refresh', '刷新酒馆');
        this.refreshButton.hidden = true;
        this.deleteButton = iconButton('delete', '删除所选');
        this.deleteWorldButton = iconButton('delete-world', '删除整本世界书');
        this.deleteWorldButton.append(document.createTextNode('删整本'));
        this.actionCount = node('small', '0', 'cla-transfer-action-count');
        this.executeButton.append(this.actionCount);
        const selectionActions = node('div', undefined, 'cla-transfer-selection-actions');
        selectionActions.append(iconButton('all', '全选当前结果'), iconButton('clear', '清空选择'), this.reloadButton, this.deleteWorldButton, this.refreshButton);
        const transferActions = node('div', undefined, 'cla-transfer-primary-actions');
        transferActions.append(this.operation, this.insertionMode, this.insertionAnchor, this.executeButton, this.deleteButton);
        const actions = node('div', undefined, 'cla-transfer-actions');
        actions.append(selectionActions, transferActions);
        this.status = node('p', '', 'cla-transfer-status');
        this.status.setAttribute('role', 'status');
        view.append(heading, columns, actions, this.status);
        this.dragger = new TransferDrag({
            root: view,
            getZones: side => this.dragZones(side),
            valid: () => this.started && this.view === view && view.isConnected && !this.busy && !this.loading
                && !this.targetLoading && !this.editing && !this.previewLoading && !this.needsReview,
            getIds: (id, handle) => {
                const side = handle.dataset.claTransferSide;
                return handle.dataset.claTransferGroup !== undefined
                    ? this.filtered(side).filter(item => this.groupName(item, side) === handle.dataset.claTransferGroup).map(item => item.id)
                    : this.selectionFor(side).has(id) ? [...this.selectionFor(side)] : [id];
            },
            onDrop: ({ ids, side, targetSide, position }) => {
                this.activeSide = side;
                if (side === targetSide) {
                    void this.reorderPreset(side, ids, position);
                    return;
                }
                const selection = this.selectionFor(side);
                selection.clear();
                for (const id of ids) selection.add(id);
                this.updateSelectionChecks();
                void this.execute(position);
            },
        });
        this.nameSelection = new PressSweepSelection({ root: view,
            nameSelector: '.cla-transfer-item-name', rowSelector: '.cla-transfer-item',
            getRows: row => [...(row.dataset.claTransferSide === 'source' ? this.list : this.targetList).querySelectorAll('.cla-transfer-item')].filter(row => row.checkVisibility?.() !== false),
            valid: () => this.started && this.view === view && !this.busy && !this.loading && !this.targetLoading && !this.previewLoading && !this.editing,
            context: row => JSON.stringify([row.dataset.claTransferSide, this.kind.value, this.source.value, this.target.value, this.loadSequence, this.targetLoadSequence]),
            onStart: row => { this.activeSide = row.dataset.claTransferSide; },
            isSelected: row => this.selectionFor(row.dataset.claTransferSide).has(row.dataset.claTransferId),
            setSelected: (row, selected) => { const selection = this.selectionFor(row.dataset.claTransferSide), id = row.dataset.claTransferId; if (selected) selection.add(id); else selection.delete(id); },
            onChange: () => this.updateSelectionChecks(),
        });
        view.addEventListener('keydown', event => {
            const row = event.target.closest('.cla-transfer-item');
            if (event.target !== row || ![' ', 'Enter'].includes(event.key) || this.busy || this.editing || this.previewLoading || this.loading || this.targetLoading) return;
            event.preventDefault(); this.activeSide = row.dataset.claTransferSide;
            const selection = this.selectionFor(this.activeSide), id = row.dataset.claTransferId;
            if (selection.has(id)) selection.delete(id); else selection.add(id);
            this.updateSelectionChecks();
        });
        this.targetKind.addEventListener('change', () => { this.cancelGestures(); this.populateTargets(); void this.loadTarget(); });
        this.kind.addEventListener('change', () => this.chooseKind());
        this.source.addEventListener('change', () => { this.cancelGestures(); this.excludeSource(); void this.reloadPanels(); });
        this.target.addEventListener('change', () => { this.cancelGestures(); void this.loadTarget(); });
        this.operation.addEventListener('change', () => { this.cancelGestures(); this.updateControls(); });
        for (const [side, input] of [['source', this.search], ['target', this.targetSearch]]) {
            input.addEventListener('input', event => { if (!event.isComposing) this.searchChanged(side); });
            input.addEventListener('compositionend', () => this.searchChanged(side));
        }
        view.addEventListener('click', event => {
            const eye = event.target.closest('[data-cla-transfer-view]');
            if (eye) { event.preventDefault(); event.stopPropagation(); void this.openEntry(eye.dataset.claTransferSide, eye.dataset.claTransferView); return; }
            const action = event.target.closest('[data-cla-transfer-action]')?.dataset.claTransferAction;
            if (!action || this.busy) return;
            if (action === 'delete') { void this.deleteSelected(); return; }
            if (action === 'delete-world') { void this.deleteWorldBook(); return; }
            if (action === 'activate' || action === 'reader') return;
            if (action === 'execute') { void this.execute(); return; }
            if (action === 'reload') { void this.reloadPanels(); return; }
            if (action === 'refresh') { globalThis.location.reload(); return; }
            if (action === 'all') for (const item of this.filtered(this.activeSide)) this.selectionFor(this.activeSide).add(item.id);
            if (action === 'clear') this.selectionFor(this.activeSide).clear();
            this.updateSelectionChecks();
        });
    }

    cancelGestures() { this.nameSelection?.cancel(); this.dragger?.cancel(); }
    searchChanged(side) {
        this.cancelGestures(); this.selectionFor(side).clear();
        if (side === 'source') this.renderItems();
        else { this.renderTarget(); this.updateSelectionChecks(); }
    }
    selectionFor(side) { return side === 'source' ? this.selected : this.targetSelected; }
    dataFor(side) { return side === 'source' ? this.sourceData : this.targetData; }
    itemsFor(side) { return side === 'source' ? this.items : this.targetItems; }
    listFor(side) { return side === 'source' ? this.list : this.targetList; }

    canTransfer() {
        const left = this.refFor('source'), right = this.refFor('target');
        return Boolean(left && right && this.sourceData && this.targetData && (left.kind !== right.kind || left.id !== right.id));
    }

    dragZones(side) {
        const zones = [];
        if (this.refFor(side)?.kind === 'prompt' && this.dataFor(side)) zones.push(side);
        if (this.canTransfer()) zones.push(oppositeSide(side));
        return zones.map(side => {
            const list = this.listFor(side);
            return { side, list, rows: this.refFor(side)?.kind === 'prompt' ? [...list.querySelectorAll('[data-cla-transfer-order-anchor]')] : null };
        });
    }

    updateInsertionControls(locked) {
        const other = oppositeSide(this.activeSide);
        const prompt = this.refFor(other)?.kind === 'prompt' && this.refFor(this.activeSide)?.kind === 'prompt';
        const needsAnchor = prompt && ['before', 'after'].includes(this.insertionMode.value);
        this.insertionMode.hidden = !prompt;
        this.insertionMode.disabled = locked || !this.canTransfer();
        this.insertionAnchor.hidden = !needsAnchor;
        if (!needsAnchor) return;
        const items = this.itemsFor(other);
        const target = this.refFor(other)?.id;
        if (this.positionItems !== items || this.positionTarget !== target) {
            const previous = this.positionTarget === target ? this.insertionAnchor.value : '';
            this.positionItems = items;
            this.positionTarget = target;
            const placeholder = node('option', '选择目标条目');
            placeholder.value = '';
            const options = document.createDocumentFragment();
            options.append(placeholder);
            for (const [index, item] of items.entries()) {
                if (!item.inOrder) continue;
                const option = node('option', `${index + 1}. ${itemName(item)}`);
                option.value = item.id;
                options.append(option);
            }
            this.insertionAnchor.replaceChildren(options);
            this.insertionAnchor.value = previous;
            if (this.insertionAnchor.selectedIndex < 0) this.insertionAnchor.selectedIndex = 0;
        }
        this.insertionAnchor.disabled = locked || !this.canTransfer() || this.insertionAnchor.options.length < 2;
    }

    selectedInsertionPosition() {
        if (this.insertionMode.hidden || this.insertionMode.value === 'end') return null;
        if (this.insertionMode.value === 'start') return { edge: 'start' };
        if (!this.insertionAnchor.value) return undefined;
        return { anchorId: this.insertionAnchor.value, before: this.insertionMode.value === 'before' };
    }

    positionLabel(position, side) {
        if (!position || position.edge === 'end') return '插到末尾';
        if (position.edge === 'start') return '插到开头';
        const item = this.itemsFor(side).find(item => item.id === position.anchorId && item.inOrder);
        if (!item) throw new Error('插入位置已变化，请重新选择');
        return `插到“${itemName(item)}”${position.before ? '前' : '后'}`;
    }
    refsFor(side) { return side === 'source' ? this.sourceRefs : this.targetRefs; }
    refFor(side) { return this.refsFor(side)?.find(ref => ref.id === (side === 'source' ? this.source.value : this.target.value)); }
    populateTargets() {
        const previous = this.target.value;
        this.targetRefs = this.repository.list(this.targetKind.value);
        this.target.replaceChildren();
        for (const ref of this.targetRefs) { const option = node('option', ref.label); option.value = ref.id; this.target.append(option); }
        if (this.targetRefs.some(ref => ref.id === previous)) this.target.value = previous;
        this.excludeSource();
    }
    chooseKind() {
        if (!this.view || this.busy) return;
        this.cancelGestures();
        this.sourceRefs = this.repository.list(this.kind.value);
        this.source.replaceChildren();
        for (const ref of this.sourceRefs) { const option = node('option', ref.label); option.value = ref.id; this.source.append(option); }
        const current = this.kind.value === 'character' ? this.scriptApi.characters?.[this.scriptApi.this_chid]?.avatar
            : this.kind.value === 'world' ? this.repository.worldApi.world_names?.[Number(document.getElementById('world_editor_select')?.value)]
            : this.kind.value === 'prompt' ? JSON.stringify(['openai', this.repository.presetApi.getPresetManager('openai')?.getSelectedPresetName()])
                : JSON.stringify([this.scriptApi.main_api === 'koboldhorde' ? 'kobold' : this.scriptApi.main_api,
                    this.repository.presetApi.getPresetManager()?.getSelectedPresetName()]);
        if (this.sourceRefs.some(ref => ref.id === current)) this.source.value = current;
        const previous = this.targetKind.value;
        this.targetKind.replaceChildren();
        const compatible = {
            world: [['world', '世界书']],
            prompt: [['prompt', '预设条目']],
        }[this.kind.value] || [['character', '角色正则'], ['preset', '预设正则']];
        for (const [value, title] of compatible) {
            const option = node('option', title); option.value = value; this.targetKind.append(option);
        }
        this.targetKind.value = compatible.some(([type]) => type === previous) ? previous : this.kind.value;
        this.syncStatusFilters();
        this.populateTargets(); this.refreshButton.hidden = true;
        return this.reloadPanels();
    }
    syncStatusFilters() {
        const sets = { world: WORLD_FILTERS, prompt: PRESET_FILTERS };
        for (const [side, control] of this.statusFilters) {
            const kind = (side === 'source' ? this.kind : this.targetKind).value;
            if (control.dataset.kind === kind) continue;
            control.dataset.kind = kind;
            control.hidden = !sets[kind];
            control.replaceChildren();
            for (const [value, text] of sets[kind] || []) {
                const option = node('option', value === 'all' ? '全部状态' : text);
                option.value = value;
                control.append(option);
            }
        }
    }

    excludeSource() {
        for (const option of this.target.options) option.disabled = this.kind.value === this.targetKind.value && option.value === this.source.value;
        if (this.kind.value === this.targetKind.value && this.target.value === this.source.value) this.target.value = this.targetRefs.find(ref => ref.id !== this.source.value)?.id || '';
    }
    async reloadPanels(message = '', preserveSelection = false) {
        await Promise.all([this.loadSource(message, preserveSelection), this.loadTarget(preserveSelection)]);
    }

    async loadTarget(preserveSelection = false) {
        if (!this.view || this.busy) return;
        const sequence = ++this.targetLoadSequence, view = this.view;
        const previousSelection = preserveSelection ? new Set(this.targetSelected) : new Set();
        const previousSearch = preserveSelection ? this.targetSearch.value : '';
        this.targetSelected.clear();
        this.targetData = null; this.targetItems = []; this.targetLoading = true;
        this.targetSearch.value = ''; this.renderTarget(); this.updateControls();
        const ref = this.refFor('target');
        try {
            if (!ref) return;
            const data = await this.repository.read(ref);
            if (sequence !== this.targetLoadSequence || view !== this.view) return;
            this.targetData = data;
            this.targetItems = transferItems(ref.kind, data).filter(item => !item.protected);
            if (new Set(this.targetItems.map(item => item.id)).size !== this.targetItems.length || this.targetItems.some(item => !item.id || item.id === 'undefined')) { this.targetData = null; this.targetItems = []; throw new Error('目标含缺失或重复 ID，请先在原生编辑器修复'); }
            this.targetSearch.value = previousSearch;
            this.targetSelected = new Set(this.filtered('target').filter(item => previousSelection.has(item.id)).map(item => item.id));
            return true;
        } catch (error) {
            if (sequence === this.targetLoadSequence && view === this.view) this.status.textContent = error.message;
        } finally {
            if (sequence === this.targetLoadSequence && view === this.view) {
                this.targetLoading = false; this.renderTarget(); this.updateSelectionChecks();
            }
        }
    }

    groupName(item, side) { return transferCollection(this.refFor(side), item.value, this.extensionSettings); }
    renderItem(item, side) {
        const { id } = item;
        const row = node('div', undefined, 'cla-transfer-item'); row.dataset.claTransferId = id;
        if (side === 'target') row.dataset.claTransferTargetId = id;
        row.dataset.claTransferSide = side; row.tabIndex = 0; row.setAttribute('role', 'checkbox');
        const selected = this.selectionFor(side).has(id);
        row.classList.toggle('cla-transfer-selected', selected); row.setAttribute('aria-checked', String(selected));
        this.renderedRows[side].set(id, row);
        const name = node('span', itemName(item), 'cla-transfer-item-name');
        name.title = name.textContent;
        if ((side === 'source' ? this.kind : this.targetKind).value === 'world') {
            const status = entryStatus('world', item);
            name.prepend(worldIndicator(status));
            name.title = `${name.textContent} · ${worldStatusText[status]}`;
            name.setAttribute('aria-label', name.title);
        }
        if (item.inOrder) row.dataset.claTransferOrderAnchor = '';
        if (item.enabled !== undefined) {
            const state = item.enabled ? '已启用' : '未启用';
            name.title = `${name.textContent} · ${state}`;
            name.setAttribute('aria-label', name.title);
            if (!item.enabled) row.classList.add('cla-transfer-prompt-off');
        }
        const handle = button('⠿'); delete handle.dataset.claTransferAction;
        handle.className = 'cla-transfer-drag-handle'; handle.dataset.claTransferDrag = id; handle.dataset.claTransferSide = side;
        describeControl(handle, item.inOrder ? `拖动${name.textContent}排序或插到另一侧` : `拖动${name.textContent}到另一侧`);
        row.append(handle);
        row.append(name);
        const eye = button('', undefined); delete eye.dataset.claTransferAction;
        eye.className = 'cla-transfer-eye'; eye.dataset.claTransferView = id; eye.dataset.claTransferSide = side;
        eye.title = '查看 / 编辑内容'; eye.setAttribute('aria-label', `${eye.title}：${name.textContent}`);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
        const outline = document.createElementNS(svg.namespaceURI, 'path');
        outline.setAttribute('d', 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z');
        const pupil = document.createElementNS(svg.namespaceURI, 'circle');
        pupil.setAttribute('cx', '12'); pupil.setAttribute('cy', '12'); pupil.setAttribute('r', '3');
        svg.append(outline, pupil); eye.append(svg); row.append(eye);
        return row;
    }
    resetRenderedList(side) {
        this.renderedRows[side] = new Map();
        this.renderedGroups[side] = new Map();
        this.appliedSelection[side] = new Set(this.selectionFor(side));
        this.controlsDirty = true;
    }

    renderList(list, items, side) {
        if (this.refFor(side)?.kind === 'world') {
            const previous = this.pagedLists.get(side);
            this.renderWorldPage(side, items, previous?.items === items ? previous.index : 0);
            return;
        }
        this.pagedLists.delete(side);
        this.pagers.get(side).element.hidden = true;
        this.resetRenderedList(side);
        const fragment = document.createDocumentFragment();
        const ref = this.refFor(side);
        if (!isRegex(ref?.kind)) {
            for (const item of items) fragment.append(this.renderItem(item, side));
            list.replaceChildren(fragment);
            return;
        }
        const groups = new Map();
        for (const item of items) {
            const name = transferCollection(ref, item.value, this.extensionSettings);
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name).push(item);
        }
        for (const [name, members] of groups) {
            const details = node('details', undefined, 'cla-transfer-group'); details.dataset.claTransferCollection = name;
            const key = JSON.stringify([side, this.refFor(side)?.id, name]); details.open = this.groupOpen.get(key) !== false;
            const summary = node('summary');
            const disclosure = node('span', '', 'cla-transfer-disclosure'); disclosure.setAttribute('aria-hidden', 'true');
            summary.prepend(disclosure);
            const groupName = node('span', name, 'cla-transfer-group-name'); groupName.title = name;
            const count = node('small', '', 'cla-transfer-group-count');
            summary.append(groupName, count);
            const selection = this.selectionFor(side);
            const group = { summary, count, total: members.length, selected: 0 };
            for (const item of members) {
                this.renderedGroups[side].set(item.id, group);
                if (selection.has(item.id)) group.selected++;
            }
            this.updateGroupCount(group);
            groupName.addEventListener('click', event => {
                event.preventDefault();
                if (this.busy || this.loading || this.targetLoading || this.previewLoading || this.editing) return;
                this.activeSide = side;
                const selection = this.selectionFor(side), select = !members.every(item => selection.has(item.id));
                for (const item of members) { if (select) selection.add(item.id); else selection.delete(item.id); }
                this.updateSelectionChecks();
            });
            const handle = button('⠿'); delete handle.dataset.claTransferAction; handle.className = 'cla-transfer-drag-handle';
            handle.dataset.claTransferDrag = ''; handle.dataset.claTransferGroup = name; handle.dataset.claTransferSide = side;
            handle.setAttribute('aria-label', `拖动整个分组：${name}`); summary.append(handle);
            details.append(summary);
            const renderMembers = () => {
                const rows = document.createDocumentFragment();
                for (const item of members) rows.append(this.renderItem(item, side));
                details.append(rows);
            };
            if (details.open) renderMembers();
            details.addEventListener('toggle', () => {
                if (!this.view || details.parentElement !== list) return;
                this.groupOpen.set(key, details.open);
                if (details.open) {
                    if (details.childElementCount === 1) renderMembers();
                } else {
                    for (const { id } of members) this.renderedRows[side].delete(id);
                    while (details.lastElementChild !== summary) details.lastElementChild.remove();
                }
            });
            fragment.append(details);
        }
        list.replaceChildren(fragment);
    }
    renderWorldPage(side, items, index) {
        const page = transferPage(items, index);
        this.pagedLists.set(side, { ...page, items });
        this.resetRenderedList(side);
        const fragment = document.createDocumentFragment();
        for (const item of page.items) fragment.append(this.renderItem(item, side));
        this.listFor(side).replaceChildren(fragment);
        this.pagers.get(side).update(page, this.busy || this.editing || this.previewLoading);
    }
    changePage(side, delta) {
        const current = this.pagedLists.get(side);
        if (!current || this.busy || this.editing || this.previewLoading || this.loading || this.targetLoading) return;
        this.cancelGestures();
        this.activeSide = side;
        this.renderWorldPage(side, current.items, current.index + delta);
        this.listFor(side).scrollTop = 0;
        this.updateSelectionChecks();
    }
    updateGroupCount({ summary, count, total, selected }) {
        summary.classList.toggle('cla-transfer-selected', selected > 0);
        count.textContent = selected ? `${selected} / ${total} 条` : `${total} 条`;
    }

    updateSelectionChecks() {
        if (!this.view) return;
        for (const side of ['source', 'target']) {
            const previous = this.appliedSelection[side];
            if (!previous) continue;
            const selected = this.selectionFor(side);
            const changedGroups = new Set();
            const apply = (id, checked) => {
                const row = this.renderedRows[side].get(id);
                if (row) {
                    row.classList.toggle('cla-transfer-selected', checked);
                    row.setAttribute('aria-checked', String(checked));
                }
                const group = this.renderedGroups[side].get(id);
                if (group) {
                    group.selected += checked ? 1 : -1;
                    changedGroups.add(group);
                }
            };
            for (const id of previous) if (!selected.has(id)) { apply(id, false); previous.delete(id); }
            for (const id of selected) if (!previous.has(id)) { apply(id, true); previous.add(id); }
            for (const group of changedGroups) this.updateGroupCount(group);
        }
        this.updateControls();
    }
    renderTarget() {
        const query = this.targetSearch.value.toLocaleLowerCase().trim();
        this.targetCount.textContent = this.targetLoading ? '正在读取…' : `${this.targetItems.length} 项 · 已选 ${this.targetSelected.size}`;
        const status = this.statusFilters.get('target').value;
        const previous = this.targetRendered;
        if (previous?.items === this.targetItems && previous.query === query && previous.status === status && previous.loading === this.targetLoading
            && previous.ready === Boolean(this.targetData) && previous.list === this.targetList) return;
        this.targetRendered = { items: this.targetItems, query, status, loading: this.targetLoading, ready: Boolean(this.targetData), list: this.targetList };
        const visible = this.filtered('target');
        this.renderList(this.targetList, visible, 'target');
        if (!visible.length && this.targetItems.length) this.targetList.append(node('p', '没有符合筛选的条目。'));
        if (!this.targetItems.length && !this.targetLoading) this.targetList.append(node('p', this.targetData ? '目标为空，可以拖入条目' : '请选择其他目标'));
    }

    async loadSource(message = '', preserveSelection = false) {
        if (!this.view || this.busy) return;
        const sequence = ++this.loadSequence, view = this.view;
        const previousSelection = preserveSelection ? new Set(this.selected) : new Set();
        const previousSearch = preserveSelection ? this.search.value : '';
        this.selected.clear(); this.items = []; this.sourceData = null; this.needsReview = false;
        this.search.value = ''; this.loading = true; this.renderItems(); this.status.textContent = '正在读取来源…';
        const ref = this.refFor('source');
        try {
            if (!ref) throw new Error('没有可用来源，请先创建世界书、角色或预设');
            const data = await this.repository.read(ref);
            if (sequence !== this.loadSequence || view !== this.view) return;
            this.sourceData = data;
            this.items = transferItems(ref.kind, data).filter(item => !item.protected);
            if (new Set(this.items.map(item => item.id)).size !== this.items.length || this.items.some(item => !item.id || item.id === 'undefined')) throw new Error('来源含缺失或重复 ID，请先在原生编辑器修复');
            this.search.value = previousSearch;
            this.selected = new Set(this.filtered('source').filter(item => previousSelection.has(item.id)).map(item => item.id));
            this.status.textContent = message;
        } catch (error) {
            if (sequence !== this.loadSequence || view !== this.view) return;
            this.sourceData = null; this.items = [];
            this.status.textContent = error.message;
        } finally {
            if (sequence === this.loadSequence && view === this.view) { this.loading = false; this.renderItems(); }
        }
    }

    filtered(side = 'source') {
        const query = (side === 'source' ? this.search : this.targetSearch).value.toLocaleLowerCase().trim();
        const kind = (side === 'source' ? this.kind : this.targetKind).value;
        const status = this.statusFilters.get(side)?.value;
        return this.filters[side].filter(this.itemsFor(side), kind, query, status);
    }

    renderItems() {
        const visible = this.filtered();
        const previous = this.sourceRendered;
        if (previous?.items !== visible || previous.loading !== this.loading || previous.list !== this.list) {
            this.sourceRendered = { items: visible, loading: this.loading, list: this.list };
            this.renderList(this.list, visible, 'source');
            if (!visible.length && this.items.length) this.list.append(node('p', '没有符合筛选的条目。'));
            if (!this.items.length && !this.loading) this.list.append(node('p', '此来源没有可转移的内容。'));
        }
        this.updateSelectionChecks();
    }

    updateControls() {
        if (!this.view) return;
        const ready = this.canTransfer();
        const locked = this.busy || this.editing || this.previewLoading;
        const controlsDirty = this.controlsDirty || this.controlsLocked !== locked;
        if (controlsDirty) {
            for (const input of this.view.querySelectorAll('button, select, input')) {
                if (!input.closest('.cla-transfer-heading')) input.disabled = locked;
            }
            this.controlsLocked = locked;
        }
        const selected = this.selectionFor(this.activeSide);
        this.leftPane.classList.toggle('cla-transfer-pane-active', this.activeSide === 'source');
        this.rightPane.classList.toggle('cla-transfer-pane-active', this.activeSide === 'target');
        for (const [side, control] of this.sideButtons) control.setAttribute('aria-pressed', String(side === this.activeSide));
        const right = this.activeSide === 'source';
        this.executeButton.classList.toggle('cla-transfer-reverse', !right);
        this.actionCount.textContent = String(selected.size);
        describeControl(this.executeButton, `${this.operation.value === 'move' ? '移动' : '复制'}到${right ? '右侧' : '左侧'}（${selected.size} 项）`);
        this.updateInsertionControls(locked);
        this.executeButton.disabled = locked || this.loading || this.targetLoading || this.needsReview || !ready || !selected.size
            || this.selectedInsertionPosition() === undefined;
        describeControl(this.deleteButton, `删除${right ? '左侧' : '右侧'}所选（${selected.size} 项）`);
        for (const [side, control] of this.readButtons) {
            const kind = this.refFor(side)?.kind;
            control.hidden = Boolean(kind && isRegex(kind));
            control.disabled = locked || !kind || (side === 'source' ? this.loading : this.targetLoading);
        }
        this.targetKind.disabled = locked || this.targetKind.options.length < 2;
        this.deleteButton.disabled = locked || this.loading || this.targetLoading || this.needsReview || !selected.size;
        const activeRef = this.refFor(this.activeSide);
        this.deleteWorldButton.hidden = activeRef?.kind !== 'world';
        this.deleteWorldButton.disabled = locked || this.loading || this.targetLoading || this.needsReview || !this.dataFor(this.activeSide)
            || typeof this.repository.worldApi.deleteWorldInfo !== 'function' || this.isGenerating();
        describeControl(this.deleteWorldButton, `删除${right ? '左侧' : '右侧'}整本世界书：${activeRef?.label || ''}`);
        for (const [side, page] of this.pagedLists) this.pagers.get(side).update(page, locked || this.loading || this.targetLoading);
        this.reloadButton.disabled = locked || !this.source.value;
        this.sourceCount.textContent = `共 ${this.items.length} 项 · 已选 ${this.selected.size}`;
        this.targetCount.textContent = this.targetLoading ? '正在读取…' : `${this.targetItems.length} 项 · 已选 ${this.targetSelected.size}`;
        const dragLocked = locked || this.loading || this.targetLoading || this.needsReview;
        if (controlsDirty || this.dragLocked !== dragLocked || this.dragReady !== ready) {
            for (const handle of this.view.querySelectorAll('[data-cla-transfer-drag]')) {
                const canSort = Boolean(this.dataFor(handle.dataset.claTransferSide) && handle.closest('[data-cla-transfer-order-anchor]'));
                handle.disabled = dragLocked || (!ready && !canSort);
            }
            this.dragLocked = dragLocked;
            this.dragReady = ready;
        }
        this.controlsDirty = false;
    }

    saveTransferGroups(job, result) {
        if (!isRegex(job.kind)) return;
        const key = transferScopeKey(job.target);
        const states = this.extensionSettings.cloud_lounge_accelerator_regex_collections || {};
        const sourceAssignments = states[transferScopeKey(job.source)]?.assignments || {};
        const selected = new Set(job.ids);
        const originals = job.sourceData.filter(item => selected.has(String(item.id)));
        const assignments = {};
        for (let i = 0; i < originals.length; i++) if (Object.hasOwn(sourceAssignments, originals[i].id)) {
            Object.defineProperty(assignments, result.created[i], { value: transferCollection(job.source, originals[i], this.extensionSettings), enumerable: true });
        }
        if (!Object.keys(assignments).length) return;
        const previous = states[key] || {};
        this.extensionSettings.cloud_lounge_accelerator_regex_collections = { ...states, [key]: {
            ...previous, groups: [...new Set([...(previous.groups || []), ...Object.values(assignments).filter(name => name !== '未分类')])],
            assignments: { ...previous.assignments, ...assignments },
        } };
        this.scriptApi.saveSettingsDebounced?.();
    }

    async openReader(side) {
        const ref = this.refFor(side);
        if (!ref || isRegex(ref.kind) || !this.view || this.busy || this.editing || this.previewLoading) return;
        this.cancelGestures();
        const view = this.view;
        this.previewLoading = true;
        this.updateControls();
        try {
            const data = await this.repository.read(ref);
            if (view !== this.view) return;
            const items = transferItems(ref.kind, data);
            if (ref.kind === 'world') items.sort((a, b) => (a.value.displayIndex ?? 0) - (b.value.displayIndex ?? 0));
            const reader = node('div', undefined, 'cla-transfer-reader');
            const heading = node('header', undefined, 'cla-transfer-heading');
            const title = node('h3', ref.label);
            title.title = ref.label;
            heading.append(title);
            const meta = node('div', undefined, 'cla-transfer-reader-meta');
            const total = node('small');
            const definitions = ref.kind === 'world' ? WORLD_FILTERS : PRESET_FILTERS;
            let filter = ref.kind === 'prompt' ? 'enabled' : 'all', pageIndex = 0;
            const filters = node('div', undefined, 'cla-transfer-reader-filters');
            filters.setAttribute('role', 'group');
            filters.setAttribute('aria-label', '按条目状态筛选');
            filters.title = '使用酒馆分词器统计原始正文，全部为各分项之和。';
            const controls = new Map();
            for (const [key, text] of definitions) {
                const control = button('', 'reader-filter');
                control.dataset.filter = key;
                if (ref.kind === 'world' && key !== 'all') control.append(worldIndicator(key));
                control.append(text);
                const tokens = node('small', '…');
                tokens.dataset.claReaderTokens = key;
                control.append(tokens);
                controls.set(key, { control, tokens });
                control.addEventListener('click', () => {
                    if (filter === key) return;
                    filter = key;
                    pageIndex = 0;
                    render();
                });
                filters.append(control);
            }
            const unit = node('small', '正文 Token', 'cla-transfer-reader-unit');
            const copy = button('复制筛选内容', 'reader-copy');
            const copyStatus = node('small');
            copyStatus.setAttribute('role', 'status');
            copy.addEventListener('click', async () => {
                const snapshot = readerCopy(items, ref.kind, filter);
                if (!snapshot.count) { copyStatus.textContent = '没有符合筛选的条目'; return; }
                copy.disabled = true;
                try {
                    await copyDiagnosticText(snapshot.text);
                    if (active()) copyStatus.textContent = `已复制 ${snapshot.count} 项`;
                } catch (error) { if (active()) copyStatus.textContent = error.message || '复制失败'; }
                finally { if (active()) copy.disabled = false; }
            });
            filters.append(copy, copyStatus);
            meta.append(total, filters, unit);
            const list = node('div', undefined, 'cla-transfer-reader-list');
            list.tabIndex = 0;
            list.setAttribute('aria-label', '条目正文');
            const pager = pagination(delta => { pageIndex += delta; render(); list.scrollTop = 0; });
            const render = () => {
                const visible = filter === 'all' ? items : items.filter(item => entryStatus(ref.kind, item) === filter);
                const page = transferPage(visible, pageIndex, ref.kind === 'world' ? 20 : Math.max(1, visible.length));
                pageIndex = page.index;
                total.textContent = filter === 'all' ? `共 ${items.length} 项`
                    : `${definitions.find(([key]) => key === filter)[1]} ${visible.length} / ${items.length} 项`;
                for (const [key, { control }] of controls) control.setAttribute('aria-pressed', String(filter === key));
                const fragment = document.createDocumentFragment();
                for (const item of page.items) {
                    const section = node('article');
                    const status = entryStatus(ref.kind, item);
                    const header = node('header');
                    if (ref.kind === 'world') header.append(worldIndicator(status));
                    header.append(node('h4', itemName(item)));
                    if (status === 'disabled') header.append(node('small', '未启用'));
                    const content = item.value.marker ? '运行时由酒馆填充' : item.value.content || '（无正文）';
                    section.append(header, node('div', content, 'cla-transfer-reader-content'));
                    fragment.append(section);
                }
                list.replaceChildren(fragment);
                pager.update(page);
                if (!visible.length) list.append(node('p', '没有符合筛选的条目。'));
                list.scrollTop = 0;
            };
            render();
            reader.append(heading, meta, list, pager.element);
            const popup = new this.popupApi.Popup(reader, this.popupApi.POPUP_TYPE.TEXT, '', {
                wide: true, large: true, leftAlign: true, okButton: '关闭',
                onClose: () => { if (this.readerPopup === popup) this.readerPopup = null; },
            });
            this.preparePopup(popup);
            if (popup.buttonControls) heading.append(popup.buttonControls);
            this.readerPopup = popup;
            const closed = this.readerClosed = popup.show();
            const active = () => this.started && this.view === view && this.readerPopup === popup;
            void Promise.resolve().then(() => this.loadTokenizer()).then(({ getTokenCountAsync }) => {
                return countReaderTokens(ref.kind, items, getTokenCountAsync, active);
            }).catch(() => new Map()).then(counts => {
                if (!active()) return;
                for (const [key, { tokens }] of controls) tokens.textContent = counts.get(key) ?? '—';
            });
            await closed;
        } catch (error) {
            if (view === this.view) this.status.textContent = error.message;
        } finally {
            this.previewLoading = false;
            if (view === this.view) this.updateControls();
        }
    }

    async openEntry(side, id) {
        if (!this.view || this.busy || this.editing || this.previewLoading) return;
        this.cancelGestures();
        const view = this.view, generation = this.generation, ref = this.refFor(side);
        if (!ref) return;
        const valid = () => this.started && this.view === view && this.generation === generation
            && this.refFor(side)?.kind === ref.kind && this.refFor(side)?.id === ref.id;
        this.previewLoading = true; this.updateControls();
        let editorStyle;
        try {
            const data = await this.repository.read(ref);
            if (!valid()) return;
            const entry = transferItems(ref.kind, data).find(item => item.id === id && !item.protected)?.value;
            if (!entry) throw new Error('条目已不存在，请重新加载两侧');
            const editor = node('div', undefined, 'cla-transfer-editor'); editor.id = 'cla-transfer-editor';
            editor.append(node('h3', '查看 / 编辑内容'), node('small', `${side === 'source' ? '来源' : '目标'}：${ref.label}`));
            const field = (title, name, value, multiline = false) => {
                const label = node('label'), heading = node('span', undefined, 'cla-transfer-field-heading'), input = node(multiline ? 'textarea' : 'input', undefined, 'text_pole');
                input.dataset.claTransferEdit = name; input.value = value ?? '';
                if (multiline) input.rows = name === 'content' || name === 'replaceString' ? 12 : 4;
                heading.append(node('span', title)); label.append(heading, input); editor.append(label);
                if (multiline && !['key', 'keysecondary'].includes(name)) {
                    const expand = expandIcon(); heading.append(expand);
                    expand.addEventListener('click', event => { event.preventDefault(); this.expandEditor(input, title, expand); });
                }
                return input;
            };
            const name = field('条目名称', 'name', entry.comment ?? entry.scriptName ?? entry.name ?? '');
            const worldFields = {}, initialWorldValues = {};
            if (ref.kind === 'world') {
                const grid = node('div', undefined, 'cla-transfer-world-fields'); editor.append(grid);
                const optionField = (title, key, value, options) => {
                    const label = node('label', title), input = node('select', undefined, 'text_pole');
                    input.dataset.claTransferEdit = key;
                    for (const [id, text] of options) { const option = node('option', text); option.value = id; input.append(option); }
                    input.value = String(value); label.append(input); grid.append(label); worldFields[key] = input; return input;
                };
                optionField('状态', 'disable', !!entry.disable, [['false','启用'],['true','停用']]);
                optionField('触发策略', 'strategy', entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'normal', [['normal','🟢 关键词触发'],['constant','🔵 常驻'],['vectorized','🔗 向量触发']]);
                const position = optionField('插入位置', 'position', entry.position ?? 0, [[0,'角色定义之前'],[1,'角色定义之后'],[2,'作者注释之前'],[3,'作者注释之后'],[4,'插入深度 @D'],[5,'示例消息之前'],[6,'示例消息之后'],[7,'Outlet']]);
                position.parentElement.classList.add('cla-transfer-position');
                const role = optionField('消息角色', 'role', entry.role ?? 0, [[0,'系统'],[1,'用户'],[2,'助手']]);
                for (const [title, key, value, max] of [['深度','depth',entry.depth ?? 4,10000],['顺序','order',entry.order ?? 100,Number.MAX_SAFE_INTEGER],['触发概率 %','probability',entry.probability ?? 100,100]]) {
                    const input = field(title, key, value); input.type = 'number'; input.min = 0; input.max = max; input.step = 1; grid.append(input.parentElement); worldFields[key] = input;
                }
                optionField('概率开关', 'useProbability', entry.useProbability ?? true, [['true','启用'],['false','停用']]);
                worldFields.outletName = field('Outlet 名称', 'outletName', entry.outletName ?? '');
                const syncPosition = () => { role.parentElement.hidden = worldFields.depth.parentElement.hidden = position.value !== '4'; worldFields.outletName.parentElement.hidden = position.value !== '7'; };
                position.addEventListener('change', syncPosition); syncPosition();
                const keywords = node('div', undefined, 'cla-transfer-keywords'); editor.append(keywords);
                worldFields.key = field('主要关键字', 'key', (entry.key || []).join(', '), true); worldFields.key.rows = 2;
                worldFields.key.placeholder = '逗号分隔列表';
                const logic = optionField('逻辑', 'selectiveLogic', entry.selectiveLogic ?? 0, [[0,'与任意'],[1,'非全部'],[2,'非任意'],[3,'与全部']]);
                worldFields.keysecondary = field('可选过滤器', 'keysecondary', (entry.keysecondary || []).join(', '), true); worldFields.keysecondary.rows = 2;
                worldFields.keysecondary.placeholder = '逗号分隔列表（如果为空则忽略）';
                keywords.append(worldFields.key.parentElement, logic.parentElement, worldFields.keysecondary.parentElement);
                for (const [key, input] of Object.entries(worldFields)) initialWorldValues[key] = input.value;
            }
            const content = !isRegex(ref.kind) ? field('条目内容', 'content', entry.content, true) : null;
            const find = isRegex(ref.kind) ? field('查找正则', 'findRegex', entry.findRegex, true) : null;
            const replace = isRegex(ref.kind) ? field('替换内容', 'replaceString', entry.replaceString, true) : null;
            const status = node('p', '', 'cla-transfer-status'); status.setAttribute('role', 'status'); editor.append(status);
            let saved = false, saving = false;
            this.editing = true;
            const popup = new this.popupApi.Popup(editor, this.popupApi.POPUP_TYPE.CONFIRM, '', {
                wide: true, large: true, okButton: '保存', cancelButton: '取消',
                onClosing: async popup => {
                    if (saving) return false;
                    if (popup.result !== (this.popupApi.POPUP_RESULT?.AFFIRMATIVE ?? 1)) return true;
                    if (!valid()) return true;
                    if (this.isGenerating()) { status.textContent = '请等待生成结束后再保存'; return false; }
                    let next;
                    try {
                        const patch = { name: name.value };
                        if (content) {
                            patch.content = content.value;
                            for (const [key, input] of Object.entries(worldFields)) {
                                if (input.value === initialWorldValues[key]) continue;
                                patch[key] = ['disable', 'useProbability'].includes(key) ? input.value === 'true'
                                    : ['key', 'keysecondary'].includes(key) ? this.repository.worldApi.splitKeywordsAndRegexes(input.value) : input.value;
                            }
                        } else Object.assign(patch, { findRegex: find.value, replaceString: replace.value });
                        next = editTransferEntry(ref.kind, data, id, patch);
                    }
                    catch (error) { status.textContent = error.message; return false; }
                    if (fingerprint(next) === fingerprint(data)) return true;
                    saving = true; status.textContent = '正在保存…';
                    try {
                        if (fingerprint(await this.repository.read(ref)) !== fingerprint(data)) throw new Error('内容已在其他位置更改，请取消后重新打开；本次草稿仍保留');
                        if (!valid()) return true;
                        await this.repository.beforeWrite({ kind: ref.kind });
                        if (!valid()) return true;
                        await this.repository.write(ref, next, data);
                        saved = true; return true;
                    } catch (error) { status.textContent = `保存未完成或未确认：${error.message}`; return !valid(); }
                    finally { saving = false; }
                },
                onClose: async () => {
                    this.closeExpandedEditor?.();
                    this.editorPopup = null; this.editing = false;
                    if (!valid()) return;
                    if (saved) {
                        if (isRegex(ref.kind)) { this.onRegexSaved(); this.refreshButton.hidden = false; }
                        await this.reloadPanels('内容已保存，选择状态保留。', true);
                    }
                    this.updateControls();
                },
            });
            this.preparePopup(popup, false);
            this.editorPopup = popup; this.updateControls();
            editorStyle = mountTransferEditorStyles();
            this.editorClosed = popup.show();
            await this.editorClosed;
        } catch (error) { if (valid()) this.status.textContent = error.message; }
        finally {
            editorStyle?.remove();
            this.previewLoading = false;
            if (this.view === view) this.updateControls();
        }
    }

    expandEditor(input, title, trigger) {
        if (this.closeExpandedEditor) return;
        const expandedInput = input.cloneNode(true), name = input.dataset.claTransferEdit;
        expandedInput.value = input.value; delete input.dataset.claTransferEdit;
        const dialog = node('dialog', undefined, 'cla-transfer-expanded');
        dialog.id = 'cla-transfer-expanded-editor'; dialog.setAttribute('aria-label', title);
        dialog.style.setProperty('--cla-editor-surface', editorSurface(input));
        dialog.style.setProperty('--cla-editor-text', getComputedStyle(input).color);
        const heading = node('div', undefined, 'cla-transfer-field-heading');
        const collapse = expandIcon(true); heading.append(node('span', title), collapse); dialog.append(heading, expandedInput);
        document.body.append(dialog);
        const close = () => {
            if (this.closeExpandedEditor !== close) return;
            this.closeExpandedEditor = null;
            input.value = expandedInput.value; input.dataset.claTransferEdit = name;
            dialog.close(); dialog.remove(); trigger.focus();
        };
        this.closeExpandedEditor = close;
        collapse.addEventListener('click', close);
        dialog.addEventListener('cancel', event => { event.preventDefault(); event.stopPropagation(); close(); });
        dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
        dialog.showModal(); expandedInput.focus(); expandedInput.scrollTop = input.scrollTop;
    }

    async deleteWorldBook() {
        if (!this.view || this.deleteWorldButton.disabled || this.deleteWorldButton.hidden) return;
        if (this.isGenerating()) { this.status.textContent = '请等待生成结束后再删除世界书'; return; }
        this.cancelGestures();
        const view = this.view, generation = this.generation, side = this.activeSide, ref = this.refFor(side), expected = this.dataFor(side);
        if (ref?.kind !== 'world' || !expected) return;
        const valid = () => this.started && this.view === view && view.isConnected && this.generation === generation
            && this.refFor(side)?.kind === 'world' && this.refFor(side)?.id === ref.id && !this.isGenerating();
        this.busy = true; this.updateControls();
        try {
            const content = node('p', `确定删除整本世界书“${ref.name}”吗？\n包含全部 ${this.itemsFor(side).length} 条条目，不只是当前页或勾选项。\n删除后无法在此撤销；启用与关联由酒馆原生删除流程处理。`);
            content.style.whiteSpace = 'pre-wrap';
            const confirmed = await this.popupApi.Popup.show.confirm(null, content, { okButton: '删除整本世界书', cancelButton: '取消' });
            if (confirmed !== (this.popupApi.POPUP_RESULT?.AFFIRMATIVE ?? 1) || !valid()) return;
            this.status.textContent = '正在检查并删除世界书…';
            await this.repository.deleteWorld(ref, expected, { valid });
            const message = `已删除整本世界书“${ref.name}”。`;
            if (this.view === view) {
                this.busy = false;
                await this.chooseKind();
                if (this.view === view) this.status.textContent = message;
            } else globalThis.toastr?.success?.(message, 'CloudMoon · 云月 · 加速');
        } catch (error) {
            if (this.view === view) { this.status.textContent = `世界书删除未完成或未确认：${error.message}`; this.needsReview = true; }
        } finally { this.busy = false; if (this.view === view) this.updateControls(); }
    }

    async deleteSelected() {
        if (!this.view || this.deleteButton.disabled) return;
        if (this.isGenerating()) { this.status.textContent = '请等待生成结束后再删除'; return; }
        this.cancelGestures();
        const view = this.view, generation = this.generation, side = this.activeSide, ref = this.refFor(side), ids = [...this.selectionFor(side)];
        const expected = side === 'source' ? this.sourceData : this.targetData;
        const valid = () => this.started && this.view === view && this.generation === generation && !this.isGenerating();
        this.busy = true; this.updateControls();
        try {
            const confirmed = await this.popupApi.Popup.show.confirm(null, node('p', `确定从“${ref.label}”删除选中的 ${ids.length} 项？删除后无法在此撤销。`), { okButton: '删除所选', cancelButton: '取消' });
            if (confirmed !== (this.popupApi.POPUP_RESULT?.AFFIRMATIVE ?? 1) || !valid()) return;
            const data = await this.repository.read(ref);
            if (fingerprint(data) !== fingerprint(expected)) throw new Error('内容已更改，请重新加载后选择');
            const next = deleteTransferEntries(ref.kind, data, ids);
            await this.repository.beforeWrite({ kind: ref.kind });
            if (!valid()) return;
            await this.repository.write(ref, next, data);
            if (isRegex(ref.kind)) this.onRegexSaved();
            if (this.view === view) {
                this.selectionFor(side).clear();
                if (isRegex(ref.kind)) this.refreshButton.hidden = false;
            }
            if (valid()) { this.busy = false; await this.reloadPanels(`已删除 ${ids.length} 项。`); }
        } catch (error) { if (this.view === view) { this.status.textContent = `删除未完成或未确认：${error.message}`; this.needsReview = true; } }
        finally { this.busy = false; if (this.view === view) this.updateControls(); }
    }

    async reorderPreset(side, ids, position) {
        const view = this.view, ref = this.refFor(side), expected = this.dataFor(side);
        if (!view || this.busy || this.needsReview || ref?.kind !== 'prompt' || !expected) return;
        if (this.isGenerating()) { this.status.textContent = '请等待生成结束后再排序'; return; }
        let next;
        try {
            next = reorderPresetPrompts(expected, ids, position);
        } catch (error) {
            this.status.textContent = error.message;
            return;
        }
        if (!next) return;
        const generation = this.generation;
        const current = () => this.started && this.view === view && this.generation === generation
            && this.refFor(side)?.id === ref.id && this.refFor(side)?.kind === ref.kind;
        const list = this.listFor(side);
        const scrollTop = list.scrollTop;
        this.busy = true;
        this.updateControls();
        this.status.textContent = '正在保存条目顺序…';
        try {
            const data = await this.repository.read(ref);
            if (fingerprint(data) !== fingerprint(expected)) throw new Error('预设已变化，请重新加载后排序');
            if (!current()) return;
            if (this.isGenerating()) { this.status.textContent = '请等待生成结束后再排序'; return; }
            await this.repository.write(ref, next, expected);
            if (!current()) return;
            const items = transferItems('prompt', next).filter(item => !item.protected);
            if (side === 'source') {
                this.sourceData = next;
                this.items = items;
                this.renderItems();
            } else {
                this.targetData = next;
                this.targetItems = items;
                this.renderTarget();
            }
            list.scrollTop = scrollTop;
            this.status.textContent = `已保存“${ref.label}”的条目顺序。`;
        } catch (error) {
            if (this.view === view) {
                this.status.textContent = `排序未完成或未确认：${error.message}`;
                this.needsReview = true;
            }
        } finally {
            this.busy = false;
            if (this.view === view) this.updateSelectionChecks();
        }
    }

    async execute(position = this.selectedInsertionPosition()) {
        if (!this.view || this.busy || this.editing || this.previewLoading || this.loading || this.targetLoading || this.needsReview
            || !this.canTransfer() || !this.selectionFor(this.activeSide).size || position === undefined) return;
        if (this.isGenerating()) { this.status.textContent = '请等待生成结束后再转移'; return; }
        const view = this.view, generation = this.generation, side = this.activeSide, other = oppositeSide(side);
        const source = this.refFor(side), target = this.refFor(other), kind = source.kind;
        const move = this.operation.value === 'move';
        const valid = () => this.started && this.view === view && view.isConnected && this.generation === generation
            && this.refFor(side)?.id === source.id && this.refFor(side)?.kind === source.kind
            && this.refFor(other)?.id === target.id && this.refFor(other)?.kind === target.kind && !this.isGenerating();
        this.busy = true; this.updateControls();
        this.status.textContent = '正在检查来源与目标…';
        try {
            const job = await this.service.prepare(kind, source, target, [...this.selectionFor(side)]);
            if (!valid()) return;
            if (job.sourceHash !== fingerprint(side === 'source' ? this.sourceData : this.targetData)) throw new Error('来源已更改，请重新加载后选择');
            if (job.targetHash !== fingerprint(side === 'source' ? this.targetData : this.sourceData)) throw new Error('目标已更改，请重新加载两侧后操作');
            const positionText = kind === 'prompt' ? this.positionLabel(position, other) : '';
            const placement = positionText ? `\n${positionText}。` : '';
            const content = node('p', `将选中的 ${job.ids.length} 项${move ? '移动' : '复制'}：\n来源：${source.label}\n目标：${target.label}${placement}\n${move ? '目标保存成功后才移除来源。' : '来源内容保留。'}目标已有内容不会被覆盖。`);
            content.style.whiteSpace = 'pre-wrap';
            const confirmed = await this.popupApi.Popup.show.confirm(null, content, { okButton: move ? '移动所选' : '复制所选', cancelButton: '取消' });
            if (confirmed !== (this.popupApi.POPUP_RESULT?.AFFIRMATIVE ?? 1)) {
                if (this.view === view) this.status.textContent = '已取消，所选内容保留。';
                return;
            }
            const result = await this.service.execute(job, { move, valid, position });
            this.saveTransferGroups(job, result);
            if (isRegex(kind)) this.onRegexSaved();
            if (this.view === view) {
                this.selectionFor(side).clear();
                if (isRegex(kind)) this.refreshButton.hidden = false;
            }
            const message = `已${result.moved ? '移动' : '复制'} ${result.count} 项到“${target.label}”。`
                + (positionText ? `${positionText}。` : '')
                + (isRegex(kind) ? '正则启用权限沿用目标设置；刷新酒馆可更新原生正则列表显示。' : '');
            if (valid()) {
                this.busy = false;
                const scroll = [this.list.scrollTop, this.targetList.scrollTop];
                if (move) await this.reloadPanels(message, true);
                else if (other === 'source') await this.loadSource(message, true);
                else {
                    const loaded = await this.loadTarget(true);
                    if (loaded && valid()) this.status.textContent = message;
                }
                if (valid()) {
                    this.list.scrollTop = scroll[0];
                    this.targetList.scrollTop = scroll[1];
                    this.updateSelectionChecks();
                }
            }
            else globalThis.toastr?.success?.(message, 'CloudMoon · 云月 · 加速');
        } catch (error) {
            const message = error.targetSaved ? `目标已经保存。来源移除未完成或未确认，请检查来源后再操作：${error.message}`
                : `操作未完成，来源未主动移除；目标若有网络异常请先检查再重试：${error.message}`;
            if (this.view === view) {
                this.status.textContent = message;
                this.needsReview = true;
                if (error.targetSaved) this.selectionFor(side).clear();
            } else globalThis.toastr?.warning?.(message, 'CloudMoon · 云月 · 加速');
        } finally {
            this.busy = false;
            if (this.view === view) this.updateControls();
        }
    }

    stop() {
        if (!this.started) return this.closing;
        this.started = false; this.generation++;
        this.nameSelection?.destroy(); this.nameSelection = null;
        this.dragger?.destroy(); this.dragger = null;
        this.closeExpandedEditor?.();
        const popups = [
            [this.readerPopup, this.readerClosed],
            [this.editorPopup, this.editorClosed],
            [this.popup, this.windowClosed],
        ];
        this.view?.remove(); this.view = null;
        this.list?.replaceChildren();
        this.targetList?.replaceChildren();
        this.renderedRows = this.renderedGroups = this.appliedSelection = null;
        this.selected?.clear(); this.targetSelected?.clear(); this.groupOpen?.clear();
        this.positionItems = this.positionTarget = null;
        for (const filter of Object.values(this.filters || {})) filter.clear();
        this.pagedLists?.clear(); this.pagers?.clear();
        this.sourceRendered = this.targetRendered = null;
        this.sourceData = this.targetData = null; this.items = []; this.targetItems = [];
        this.popup = null;
        this.closing = Promise.allSettled(popups.map(([popup, closed]) =>
            popup?.dlg?.hasAttribute('closing') ? closed : popup?.complete?.(0)));
        return this.closing;
    }
}

export { ContentTransferService, NativeTransferRepository };
