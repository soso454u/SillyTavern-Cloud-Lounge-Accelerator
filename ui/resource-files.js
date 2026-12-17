import { entryKey, resourceFileUrl } from '../modules/resource-client.js';
import { button, check, date, element, icon, iconButton, note, number, select, selectField, size, toolbar } from './resource-elements.js';
import { ResourceDetails } from './resource-details.js';
import { changeFileView, rememberScroll, restoreAnchor } from './resource-scroll.js';
import { observeThumbnails, releaseThumbnails } from './resource-thumbnails.js';
import { renderBatch, selectable, toggleSelection, updateFileSelection } from './resource-selection.js';
import { copyPath, scanCleanup } from './resource-operations.js';
import { CATEGORIES, heading } from './resource-catalog.js';

const IMAGE = /\.(?:png|jpe?g|webp|gif|bmp|avif|apng)$/iu;

const PRESET_TYPES = [
    ['openai', 'OpenAI Settings', '聊天补全'],
    ['textgenerationwebui', 'TextGen Settings', '文本补全'],
    ['kobold', 'KoboldAI Settings', 'KoboldAI'],
    ['novel', 'NovelAI Settings', 'NovelAI'],
    ['instruct', 'instruct', '指令模板'],
    ['context', 'context', '上下文模板'],
    ['sysprompt', 'sysprompt', '系统提示词'],
    ['reasoning', 'reasoning', '推理格式'],
];

function renderFileNavigation(panel, access) {
    const { collections, roots, navigation, query } = panel.fileControls;
    navigation.replaceChildren();
    const state = panel.fileState;
    const open = path => {
        state.category = state.min = '';
        panel.fileControls.category.value = panel.fileControls.minimum.value = '';
        if (panel.fileWorkspace.classList.contains('show-navigation')) panel.fileControls.navToggle.click();
        showFolder(panel, path, state.root);
    };
    const entryButton = (label, symbol, path, current) => {
        const control = button(label, () => open(path));
        control.prepend(icon(symbol));
        if (current) control.setAttribute('aria-current', 'location');
        return control;
    };
    navigation.append(entryButton('全部文件', 'folder', '', !state.path));
    const directories = panel.directoryRows.get(state.root);
    for (const key of ['characters', 'worlds', 'presets', 'chats', 'vectors', 'images', 'backups']) {
        let entries = directories.filter(item => item.category === key);
        const collection = state.root === 'user' && access.collections?.[key];
        if (collection && !entries.some(item => item.path === collection)) entries.unshift({ path: collection, name: CATEGORIES[key] });
        if (key === 'presets' && state.root === 'user') {
            const preferred = PRESET_TYPES.find(([api]) => api === panel.options.scriptApi?.main_api) ?? PRESET_TYPES[0];
            entries = [preferred, ...PRESET_TYPES.filter(type => type !== preferred)].flatMap(([api, folder, label]) => {
                const path = access.collections?.[api] ?? folder;
                return entries.some(entry => entry.path === path) ? [{ path, name: label }] : [];
            });
        }
        if (!entries.length) continue;
        const matches = path => state.path === path || state.path.startsWith(path + '/');
        const group = element('div', null, 'cla-resource-nav-group');
        group.append(entryButton(CATEGORIES[key], key, entries[0].path, entries.some(entry => matches(entry.path))));
        if (entries.length > 1) {
            const more = element('details');
            more.open = entries.some(entry => matches(entry.path)) || panel.openNavGroups.has(key);
            more.addEventListener('toggle', () => {
                if (more.open) panel.openNavGroups.add(key);
                else panel.openNavGroups.delete(key);
            });
            more.append(element('summary', key === 'presets' ? '预设类型' : '子目录'));
            for (const entry of entries) more.append(entryButton(entry.name, 'folder', entry.path, matches(entry.path)));
            group.append(more);
        }
        navigation.append(group);
    }
    collections.classList.toggle('has-one-root', roots.options.length < 2);
    query.placeholder = inCharacterFolder(panel) ? '搜索角色名或文件名' : '搜索当前目录';
    query.setAttribute('aria-label', query.placeholder);
}

export function mountFiles(panel) {
    panel.openNavGroups = new Set();
    const state = panel.fileState;
    const roots = select('目录范围', []);
    const query = element('input');
    query.type = 'search';
    query.maxLength = 150;
    query.placeholder = '搜索当前目录';
    query.setAttribute('aria-label', query.placeholder);
    query.value = state.q;
    const search = element('div', null, 'cla-resource-search');
    search.append(icon('search'), query);
    const sort = select('排序依据', [['name', '按名称'], ['size', '按大小'], ['time', '按修改时间']]);
    sort.value = state.sort;
    const order = select('排序方向', [['asc', '升序'], ['desc', '降序']]);
    order.value = state.direction;
    const minimum = select('容量筛选', [['', '全部大小'], ['10MB', '大于 10 MB'], ['100MB', '大于 100 MB'], ['1GB', '大于 1 GB']]);
    minimum.value = state.min;
    const category = select('文件类型', [['', '全部类型'], ...Object.entries(CATEGORIES)]);
    category.value = state.category;
    const reload = () => loadFiles(panel, roots, { keepDetails: true });
    const updateOrderLabels = () => {
        const [asc, desc] = sort.value === 'size' ? ['从小到大', '从大到小']
            : sort.value === 'time' ? ['从旧到新', '从新到旧'] : ['升序', '降序'];
        order.options[0].text = asc;
        order.options[1].text = desc;
    };
    updateOrderLabels();
    const change = (key, value) => {
        state[key] = value;
        state.page = 0;
        panel.pendingAnchor = { scroll: 0 };
        return loadFiles(panel, roots);
    };
    const suggestions = element('div', null, 'cla-resource-search-results');
    suggestions.hidden = true;
    search.append(suggestions);
    const suggest = () => suggestCharacters(panel, query, suggestions, avatar => {
        clearTimeout(searchTimer);
        query.value = avatar;
        suggestions.hidden = true;
        const tab = panel.tabController;
        void change('q', avatar).then(() => {
            if (panel.tabController !== tab || state.q !== avatar) return;
            const row = panel.fileResultData?.rows.find(item => item.name === avatar);
            if (row) panel.details.select(row);
        });
    });
    let searchTimer;
    query.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            suggest();
            void change('q', query.value);
        }, 220);
    });
    query.addEventListener('focus', suggest);
    query.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !suggestions.hidden) {
            event.stopPropagation();
            suggestions.hidden = true;
        }
    });
    panel.tabController.signal.addEventListener('abort', () => clearTimeout(searchTimer), { once: true });
    sort.addEventListener('change', () => { updateOrderLabels(); void change('sort', sort.value); });
    for (const [control, key] of [[order, 'direction'], [minimum, 'min'], [category, 'category']]) {
        control.addEventListener('change', () => change(key, control.value));
    }
    roots.addEventListener('change', () => showFolder(panel, '', roots.value));

    const workspace = panel.fileWorkspace = element('div', null, 'cla-resource-workspace');
    const collections = element('aside', null, 'cla-resource-sidebar');
    collections.id = 'cla-resource-navigation';
    const navigation = element('nav');
    navigation.setAttribute('aria-label', '资源分类');
    collections.append(element('h3', '资源库'), selectField(roots), navigation);
    const navToggle = iconButton('资源导航', 'sidebar', () => {
        const open = workspace.classList.toggle('show-navigation');
        navToggle.setAttribute('aria-expanded', String(open));
    });
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.setAttribute('aria-controls', collections.id);
    const collapseNav = iconButton('收起资源导航', 'close', () => { navToggle.click(); navToggle.focus(); });
    collapseNav.classList.add('cla-resource-nav-close');
    collections.prepend(collapseNav);

    panel.fileCrumbs = toolbar();
    panel.fileCrumbs.classList.add('cla-resource-crumbs');
    panel.fileCount = note('');
    panel.fileRows = element('div', null, 'cla-resource-file-list');
    panel.filePaging = toolbar();
    panel.filePaging.classList.add('cla-resource-paging');
    panel.fileBatch = toolbar();
    panel.fileBatch.classList.add('cla-resource-batch');
    panel.fileBatch.hidden = true;
    panel.fileResult = element('div');
    const files = element('section', null, 'cla-resource-browser');
    files.setAttribute('aria-label', '资源浏览');
    const scroll = panel.fileScroll = element('div', null, 'cla-resource-browser-scroll');
    scroll.append(panel.fileResult, panel.fileRows, panel.filePaging);

    panel.fileTitle = element('h3', '文件目录');
    const heading = element('header', null, 'cla-resource-browser-heading');
    const title = element('div', null, 'cla-resource-browser-title');
    title.append(panel.fileTitle, panel.fileCount);
    panel.fileActions = toolbar();
    const fileTools = toolbar(navToggle, title, panel.fileActions);
    fileTools.classList.add('cla-resource-browser-tools');

    const filterMenu = element('details', null, 'cla-resource-filter-menu');
    const filterLabel = element('summary');
    filterLabel.title = '筛选文件';
    filterLabel.setAttribute('aria-label', filterLabel.title);
    filterLabel.append(icon('settings'));
    const filterFields = element('div');
    for (const [label, control] of [['容量筛选', minimum], ['文件类型', category]]) {
        const field = element('label', label);
        field.append(selectField(control));
        filterFields.append(field);
    }
    filterMenu.append(filterLabel, filterFields);
    const searchBar = toolbar(search, filterMenu, iconButton('刷新目录', 'refresh', reload));
    searchBar.classList.add('cla-resource-searchbar');
    const ordering = toolbar(selectField(sort), selectField(order));
    ordering.classList.add('cla-resource-ordering');
    ordering.append(panel.fileCrumbs);
    heading.append(fileTools, searchBar, ordering);
    files.append(heading, scroll, panel.fileBatch);

    const panes = element('div', null, 'cla-resource-panes');
    const detailHost = element('aside', null, 'cla-resource-inspector');
    detailHost.id = 'cla-resource-inspector';
    detailHost.setAttribute('aria-label', '资源详情');
    panel.details = new ResourceDetails(panel, detailHost);
    panel.details.renderEmpty();
    const divider = mountDivider(panel, panes, detailHost);
    panes.append(files, divider, detailHost);
    workspace.append(collections, panes);
    panel.main.append(workspace);
    panel.fileControls = { roots, query, collections, navigation, category, minimum, navToggle, filterMenu };
    const { signal } = panel.tabController;
    const itemFor = control => panel.fileResultData?.rows[control.closest('[data-cla-file-index]')?.dataset.claFileIndex];
    panel.fileRows.addEventListener('change', event => {
        if (!event.target.matches('input[type="checkbox"]')) return;
        const item = itemFor(event.target);
        if (item) toggleSelection(panel, item);
    }, { signal });
    panel.fileRows.addEventListener('click', event => {
        const action = event.target.closest('[data-cla-file-action]');
        if (!action) return;
        const item = itemFor(action);
        if (!item) return;
        if (action.dataset.claFileAction === 'copy') copyPath(panel, item);
        else if (item.directory) showFolder(panel, item.path, item.root);
        else if (panel.selecting && selectable(panel, item)) toggleSelection(panel, item);
        else panel.details.select(item);
    }, { signal });
    document.addEventListener('pointerdown', event => {
        if (!filterMenu.contains(event.target)) filterMenu.open = false;
        if (!search.contains(event.target)) suggestions.hidden = true;
        if (workspace.classList.contains('show-navigation') && !collections.contains(event.target) && !navToggle.contains(event.target)) {
            navToggle.click();
        }
    }, { signal: panel.tabController.signal });
    void reload();
}

function mountDivider(panel, panes, detailHost) {
    const divider = element('div', null, 'cla-resource-divider');
    divider.tabIndex = 0;
    divider.setAttribute('role', 'separator');
    divider.setAttribute('aria-label', '调整详情宽度');
    divider.setAttribute('aria-orientation', 'vertical');
    divider.setAttribute('aria-controls', detailHost.id);
    divider.setAttribute('aria-valuemin', '27');
    divider.setAttribute('aria-valuemax', '72');
    const resize = width => {
        panel.detailShare = Math.round(Math.min(72, Math.max(27, width)));
        panes.style.setProperty('--cla-detail-share', panel.detailShare + '%');
        divider.setAttribute('aria-valuenow', panel.detailShare);
    };
    resize(panel.detailShare);
    const drag = event => {
        const rect = panes.getBoundingClientRect();
        const detailOnLeft = getComputedStyle(panes).direction === 'rtl';
        resize(100 * (detailOnLeft ? event.clientX - rect.left : rect.right - event.clientX) / rect.width);
    };
    divider.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        divider.setPointerCapture(event.pointerId);
        event.preventDefault();
    });
    divider.addEventListener('pointermove', event => {
        if (divider.hasPointerCapture(event.pointerId)) drag(event);
    });
    divider.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const rtl = getComputedStyle(panes).direction === 'rtl';
        resize(event.key === 'Home' ? 27 : event.key === 'End' ? 72
            : panel.detailShare + ((event.key === 'ArrowLeft') !== rtl ? 5 : -5));
    });
    return divider;
}

export function browseCollection(panel, kind) {
    void panel.run(async (signal, current) => {
        const access = await panel.getAccess(signal);
        if (!current()) return;
        if (!access.relations || !access.collections?.[kind]) throw new Error('关联管理需要 SillyTavern 1.18.0 或 1.19.0 及当前用户的数据目录');
        panel.finishWork(signal);
        Object.assign(panel.fileState, { min: '', category: '' });
        if (panel.tab === 'files') {
            panel.fileControls.category.value = panel.fileControls.minimum.value = '';
            showFolder(panel, access.collections[kind], 'user');
        } else {
            Object.assign(panel.fileState, { path: access.collections[kind], root: 'user', q: '', page: 0 });
            panel.choose('files');
        }
    }, { replace: true });
}

function showFolder(panel, path, root = panel.fileState.root) {
    if (panel.work?.writing) return;
    rememberScroll(panel);
    panel.selection.clear();
    panel.selecting = false;
    renderBatch(panel);
    panel.renderedFolder = null;
    panel.pendingAnchor = null;
    panel.fileState.root = root;
    panel.fileState.path = path;
    panel.fileState.page = 0;
    panel.fileState.q = '';
    panel.fileControls.query.value = '';
    panel.fileScroll.scrollTop = 0;
    panel.fileResult.replaceChildren();
    releaseThumbnails(panel);
    panel.fileRows.replaceChildren();
    panel.filePaging.replaceChildren();
    void loadFiles(panel, panel.fileControls.roots);
}

export async function loadFiles(panel, roots, { keepDetails = false } = {}) {
    if (panel.work?.writing) return;
    panel.removeConfirmation();
    if (!keepDetails) panel.details?.close();
    panel.fileControls.filterMenu.open = false;
    return panel.run(async (signal, current) => {
        panel.client.checkIdle();
        const access = await panel.getAccess(signal);
        if (!current()) return;
        const state = panel.fileState;
        if (!access.roots.some(root => root.id === state.root)) Object.assign(state, { root: 'user', path: '', page: 0 });
        if (!roots.options.length) {
            for (const root of access.roots) {
                const option = element('option', root.label);
                option.value = root.id;
                roots.append(option);
            }
        }
        roots.value = state.root;
        panel.report('正在读取目录…');
        const folderKey = entryKey(state);
        panel.directoryRows ??= new Map();
        const rootListing = !state.path && !state.q && !state.category && !state.min;
        const [result, navigation] = await Promise.all([
            panel.client.request('/list', { query: state, signal }),
            !panel.directoryRows.has(state.root) && !rootListing
                ? panel.client.request('/list', { query: { root: state.root, path: '', page: 0, sort: 'name', direction: 'asc' }, signal }).catch(error => { signal.throwIfAborted(); console.debug('[CloudMoon] 目录导航暂不可用', error); return null; }) : null,
        ]);
        if (!current()) return;
        if (rootListing || navigation) panel.directoryRows.set(state.root, (navigation ?? result).rows.filter(item => item.directory));
        if (!panel.directoryRows.has(state.root)) panel.directoryRows.set(state.root, []);
        panel.characterFolder = access.collections?.characters;
        renderFileNavigation(panel, access);
        rememberScroll(panel);
        state.page = result.page;
        renderFileRows(panel, result, folderKey);
        panel.details.restoreSelection(result.rows);
        panel.report('');
    }, { replace: true });
}

function inCharacterFolder(panel) {
    return panel.fileState.root === 'user' && panel.fileState.path === (panel.characterFolder ?? 'characters');
}

function suggestCharacters(panel, query, suggestions, locate) {
    const text = query.value.trim().toLocaleLowerCase();
    suggestions.replaceChildren();
    if (text && inCharacterFolder(panel)) {
        for (const character of panel.options.scriptApi?.characters ?? []) {
            const { name, avatar } = character ?? {};
            if (typeof name !== 'string' || typeof avatar !== 'string' || !avatar.endsWith('.png')) continue;
            if (!name.toLocaleLowerCase().includes(text) || avatar.toLocaleLowerCase().includes(text)) continue;
            const option = button(name, () => locate(avatar));
            option.append(element('small', avatar));
            suggestions.append(option);
            if (suggestions.childElementCount >= 6) break;
        }
    }
    suggestions.hidden = !suggestions.childElementCount;
}

function renderFileRows(panel, result, folderKey) {
    panel.fileResultData = result;
    const state = panel.fileState;
    const parts = state.path.split('/').filter(Boolean);
    panel.fileCrumbs.replaceChildren(button(panel.rootName(state.root), () => showFolder(panel, '')));
    for (const [index, part] of parts.entries()) {
        panel.fileCrumbs.append(icon('chevron'), button(part, () => showFolder(panel, parts.slice(0, index + 1).join('/'))));
    }
    const folder = panel.directoryRows.get(state.root)?.find(item => item.path === state.path);
    const characterFolder = inCharacterFolder(panel);
    const preset = PRESET_TYPES.find(([, directory]) => directory === state.path);
    panel.fileTitle.textContent = preset?.[2] ?? CATEGORIES[folder?.category]
        ?? (characterFolder ? '角色卡' : parts.at(-1) || '全部文件');
    panel.fileCount.textContent = `${number(result.total)} 项${result.partial ? ' · 部分结果' : ''}${result.incompleteSizes ? ' · 部分目录容量未算完' : ''}`;
    panel.fileCount.title = `${number(result.files)} 个文件，${number(result.folders)} 个目录`;
    const gridToggle = iconButton('封面网格', 'grid', () => changeFileView(panel, 'grid'));
    const listToggle = iconButton('文件列表', 'list', () => changeFileView(panel, 'list'));
    for (const [control, mode] of [[gridToggle, 'grid'], [listToggle, 'list']]) {
        control.dataset.characterView = mode;
        control.setAttribute('aria-pressed', String(panel.characterView === mode));
    }
    const selectMode = iconButton(panel.selecting ? '结束多选' : '多选文件', 'select', () => {
        panel.selecting = !panel.selecting;
        if (!panel.selecting) panel.selection.clear();
        selectMode.setAttribute('aria-pressed', String(panel.selecting));
        selectMode.setAttribute('aria-label', panel.selecting ? '结束多选' : '多选文件');
        selectMode.title = selectMode.getAttribute('aria-label');
        updateFileSelection(panel);
    });
    selectMode.setAttribute('aria-pressed', String(panel.selecting));
    selectMode.disabled = !panel.selecting && !result.files;
    const tools = [selectMode];
    if (characterFolder) {
        const views = toolbar(gridToggle, listToggle);
        views.classList.add('cla-resource-views');
        tools.unshift(views);
    }
    if (parts.length && ['user', 'character-cache'].includes(state.root)) {
        tools.push(iconButton('预览目录内缓存清理', 'cache', () => {
            void scanCleanup(panel, { mode: 'deep', root: state.root, path: state.path }, panel.fileRows, null);
        }));
    }
    panel.fileActions.replaceChildren(...tools);
    const fragment = document.createDocumentFragment();
    const thumbs = new Map();
    const names = new Map();
    if (characterFolder) {
        const avatars = new Set(result.rows.filter(item => !item.directory).map(item => item.name));
        for (const character of panel.options.scriptApi?.characters ?? []) {
            if (avatars.has(character?.avatar) && typeof character.name === 'string') names.set(character.avatar, character.name);
        }
    }
    const grid = characterFolder && panel.characterView === 'grid';
    panel.fileRows.classList.toggle('is-grid', grid);
    releaseThumbnails(panel);

    for (const [index, item] of result.rows.entries()) {
        const row = element('article', null, 'cla-resource-file');
        row.dataset.path = item.path;
        row.dataset.claFileIndex = index;
        row.classList.toggle('is-folder', item.directory);
        const character = !item.directory && item.category === 'characters' && item.name.endsWith('.png');
        const title = character ? names.get(item.name) || item.name.slice(0, -4) : item.name;
        const key = entryKey(item);
        if (panel.selection.has(key)) {
            if (panel.selection.get(key).stamp !== item.stamp || !selectable(panel, item)) panel.selection.delete(key);
            else panel.selection.set(key, item);
        }

        const checkbox = check('选择 ' + title, panel.selection.has(key));
        checkbox.disabled = !selectable(panel, item);
        const name = button('');
        name.dataset.claFileAction = 'open';
        name.title = item.name;
        name.setAttribute('aria-label', title);
        name.classList.add('cla-resource-file-name');
        const thumb = element('span', null, 'cla-resource-file-thumbnail');
        thumb.append(icon(item.directory ? 'folder' : item.category));
        const image = !item.directory && item.root === 'user' && item.category === 'images' && IMAGE.test(item.name);
        if (item.root === 'user' && (image || character && panel.relations)) {
            const nativeType = character ? 'avatar' : item.path === 'backgrounds/' + item.name ? 'bg' : item.path === 'User Avatars/' + item.name ? 'persona' : '';
            const native = nativeType && panel.options.scriptApi?.getThumbnailUrl?.(nativeType, item.name);
            thumbs.set(thumb, { primary: native || resourceFileUrl(character ? 'avatar' : 'image', item),
                fallback: native ? resourceFileUrl(character ? 'avatar' : 'image', item) : '' });
        }
        const data = element('span', null, 'cla-resource-file-meta');
        data.append(element('strong', title));
        if (!item.directory) data.append(element('small', size(item.size)), element('time', date(item.modified)));
        else if (Object.hasOwn(item, 'folderBytes')) data.append(element('small', item.folderBytes === null ? '容量未算完' : size(item.folderBytes)));
        name.append(thumb, data);
        row.append(checkbox, name);
        if (item.directory) {
            const copy = iconButton('复制 ' + item.name + ' 路径', 'copy');
            copy.dataset.claFileAction = 'copy';
            row.append(copy);
        }
        fragment.append(row);
    }
    if (!result.rows.length) fragment.append(note('没有符合条件的文件或文件夹。'));
    panel.fileRows.replaceChildren(fragment);
    observeThumbnails(panel, thumbs);
    panel.renderedFolder = folderKey;
    restoreAnchor(panel, panel.pendingAnchor ?? panel.anchors.get(folderKey));
    panel.pendingAnchor = null;

    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    const page = delta => {
        panel.pendingAnchor = { scroll: 0 };
        state.page = result.page + delta;
        void loadFiles(panel, panel.fileControls.roots);
    };
    const previous = iconButton('上一页', 'back', () => page(-1));
    const next = iconButton('下一页', 'chevron', () => page(1));
    previous.disabled = result.page <= 0;
    next.disabled = result.page + 1 >= pages;
    panel.filePaging.hidden = pages < 2;
    panel.filePaging.replaceChildren(previous, element('span', `${result.page + 1} / ${pages}`), next);
    updateFileSelection(panel);
}
