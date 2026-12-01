import styles from '../resource.css';
import { ResourceClient, backupUrl, entryKey, resourceFileUrl } from '../modules/resource-client.js';
import { inspectResourceCaches, clearResourceCacheSelection } from '../modules/resource-cache.js';
import { mountResourceDiagnostics } from './resource-diagnostics.js';
import { button, check, date, element, icon, iconButton, note, number, pairs, select, selectField, size, toolbar } from './resource-elements.js';
import { ResourceDetails } from './resource-details.js';
import { prepareNativeDelete, prepareNativeEdit } from '../modules/resource-native.js';
import { copyDiagnosticText } from '../modules/interaction-diagnostics.js';

const TABS = [['overview', '存储概览'], ['files', '文件管理'], ['cache', '缓存清理'], ['memory', '内存诊断']];
const CATEGORIES = {
    cache: '缓存', chats: '聊天', characters: '角色卡', images: '图片', worlds: '世界书', presets: '酒馆预设',
    config: '配置', regex: '正则', vectors: '向量', backups: '备份', plugins: '扩展', other: '其他',
};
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
const IMAGE = /\.(?:png|jpe?g|webp|gif|bmp|avif|apng)$/iu;
const RISKS = { safe: '可安全清理', rebuild: '可重建缓存', backup: '用户数据 · 历史备份',
    'user-image': '用户数据 · 上传图片', 'archived-chat': '用户数据 · 压缩聊天', native: '用户数据 · 可管理', vector: '可重建向量索引', user: '用户数据', protected: '受保护', unknown: '未知用途 · 只读' };
const UNAVAILABLE = '当前环境不支持';
const CAN_DELETE = new Set(['safe', 'rebuild', 'backup', 'user-image']);
const CATEGORY_COLORS = ['var(--SmartThemeQuoteColor)', 'var(--SmartThemeEmColor)', 'var(--SmartThemeBodyColor)'];

function heading(title) { return element('h3', title); }

export class ResourcePanel {
    constructor(options) {
        this.options = options;
        this.client = options.client ?? new ResourceClient(options);
        this.fileState = { root: 'user', path: '', page: 0, q: '', sort: 'name', direction: 'asc', min: '', category: '' };
        this.selection = new Map();
        this.characterView = 'grid';
        this.detailShare = 37;
        this.anchors = new Map();
    }

    async open(opener, { collection, compactHost } = {}) {
        if (this.dialog) {
            await this.setCompact(false);
            if (collection) this.browseCollection(collection);
            return;
        }
        const revision = this.openRevision = (this.openRevision ?? 0) + 1;
        const api = await (this.options.loadPopup?.() ?? import('../../../../popup.js'));
        if (revision !== this.openRevision) return;
        this.popupApi = api;
        this.opener = opener;
        this.compactHost = compactHost ?? this.options.compactHost ?? opener?.parentElement;
        this.styles = element('style', styles);
        document.head.append(this.styles);
        // Popup owns the only modal dialog and backdrop; this is its content.
        const view = this.dialog = element('section', null, 'cla-resource-dialog');
        const top = element('header', null, 'cla-resource-header');
        this.restore = button('打开面板', () => this.setCompact(false));
        this.restore.hidden = true;
        const title = element('div', null, 'cla-resource-title');
        const titleText = element('div');
        titleText.append(element('h2', '存储与资源管理'));
        title.append(icon('storage'), titleText);
        const close = iconButton('关闭', 'close', () => this.close());
        this.tabs = new Map(TABS.map(([id, label]) => {
            const control = button(label, () => this.choose(id));
            control.prepend(icon(({ overview: 'storage', files: 'folder', cache: 'cache', memory: 'memory' })[id]));
            return [id, control];
        }));
        const nav = toolbar(...this.tabs.values());
        nav.classList.add('cla-resource-tabs');
        top.append(title, nav, this.restore, close);
        nav.setAttribute('aria-label', '资源管理功能');
        this.status = element('p', '', 'cla-resource-status');
        this.status.setAttribute('role', 'status');
        this.main = element('section', null, 'cla-resource-content');
        view.append(top, this.status, this.main);
        try { this.showPopup(); }
        catch (error) { this.close(); throw error; }
        const interrupt = () => {
            if (!this.work) return;
            this.work.abort();
            this.work = null;
            this.report('酒馆开始生成，当前资源管理操作已停止。');
        };
        if (this.options.generationStarted) this.options.eventSource?.on(this.options.generationStarted, interrupt);
        this.removeGenerationListener = () => {
            if (this.options.generationStarted) this.options.eventSource?.removeListener(this.options.generationStarted, interrupt);
        };
        if (collection) this.browseCollection(collection);
        else this.choose('overview');
    }

    showPopup() {
        const { Popup, POPUP_TYPE } = this.popupApi;
        const popup = new Popup(this.dialog, POPUP_TYPE.TEXT, '', {
            wider: true, leftAlign: true, okButton: false, cancelButton: false,
            onClosing: () => { if (this.popup === popup) this.release(); return true; },
            onClose: () => { if (this.popup === popup) this.release(); },
        });
        popup.dlg.classList.add('cla-resource-popup');
        popup.dlg.setAttribute('aria-label', '存储与资源管理');
        this.popup = popup;
        this.popupClosed = popup.show();
    }

    async setCompact(active) {
        // During recording/native editing, use an inline status in the settings
        // entry instead of a second floating dialog or plugin-owned overlay.
        await this.transition;
        const view = this.dialog;
        if (!view || view.classList.contains('cla-resource-compact') === active) return;
        if (active) {
            const popup = this.popup;
            this.popup = null;
            const closed = this.popupClosed;
            this.transition = (async () => {
                await popup?.complete(0);
                await closed;
                if (this.dialog !== view) return;
                view.classList.add('cla-resource-compact');
                this.restore.hidden = false;
                if (this.compactHost?.isConnected) this.compactHost.append(view);
                else this.close();
            })();
            try { await this.transition; } finally { this.transition = null; }
        } else {
            view.classList.remove('cla-resource-compact');
            this.restore.hidden = true;
            this.showPopup();
        }
    }

    close() {
        this.openRevision = (this.openRevision ?? 0) + 1;
        const popup = this.popup;
        const closed = this.popupClosed;
        this.release();
        if (popup) { void popup.complete(0); return closed; }
        return this.transition;
    }

    release() {
        const view = this.dialog;
        if (!view) return;
        const styles = this.styles, closed = this.popupClosed;
        this.dialog = this.popup = this.popupClosed = null;
        this.removeGenerationListener?.();
        this.removeGenerationListener = null;
        this.stopTab();
        this.tabController = this.tab = null;
        view.remove();
        if (closed) void closed.then(() => styles?.remove(), () => styles?.remove());
        else styles?.remove();
        this.styles = this.popupApi = this.compactHost = null;
        this.opener?.focus({ preventScroll: true });
        this.opener = this.main = this.status = this.tabs = this.restore = this.fileControls = null;
        this.renderedFolder = this.pendingAnchor = null;
        this.anchors.clear();
        this.system = this.directoryRows = null;
    }

    stopTab() {
        if (this.tab === 'files' && this.fileRows) this.rememberScroll();
        if (this.tab === 'overview' && this.main) {
            this.overviewScroll = this.main.scrollTop;
            this.openRankings = new Set([...this.main.querySelectorAll('.cla-resource-ranking[open]')].map(details => details.dataset.kind));
        }
        this.work?.abort();
        this.work = null;
        this.tabController?.abort();
        this.removeConfirmation();
        this.tabCleanup?.();
        this.tabCleanup = null;
        this.details?.destroy();
        this.details = null;
        this.selection.clear();
        this.selecting = false;
        this.fileWorkspace = this.fileScroll = this.fileBatch = this.fileResult = this.fileResultData = null;
        this.releaseThumbnails();
        this.fileRows = this.fileCrumbs = this.fileCount = this.fileTitle = this.fileActions = this.filePaging = this.fileControls = null;
        this.renderedFolder = this.pendingAnchor = null;
    }

    discardPlan() {
        if (!this.pendingPlan) return;
        const plan = this.pendingPlan;
        this.pendingPlan = null;
        void this.client.request('/preview/cancel', { body: { plan }, keepalive: true }).catch(() => {});
    }

    removeConfirmation() {
        const confirmation = this.main?.querySelector('.cla-resource-confirm');
        confirmation?.remove();
        if (this.fileWorkspace) this.fileWorkspace.inert = false;
        this.discardPlan();
    }

    choose(id) {
        if (!this.dialog || this.tab === id && this.tabController && !this.tabController.signal.aborted) return;
        this.stopTab();
        this.tabController = new AbortController();
        this.tab = id;
        for (const [name, control] of this.tabs) {
            control.classList.toggle('active', name === id);
            control.setAttribute('aria-pressed', String(name === id));
        }
        this.main.replaceChildren();
        this.main.classList.toggle('has-workspace', id === 'files');
        this.main.scrollTop = 0;
        this.report('');
        if (id === 'overview') {
            this.mountOverview();
            this.main.scrollTop = this.overviewScroll ?? 0;
        }
        else if (id === 'files') this.mountFiles();
        else if (id === 'cache') this.mountCache();
        else this.tabCleanup = mountResourceDiagnostics(this.main, { ...this.options, resourceClient: this.client }, message => this.report(message), () => this.setCompact(true));
    }

    report(message) { if (this.status) this.status.textContent = message; }

    async run(operation, { replace = false, writing = false, onError } = {}) {
        if (!this.dialog) return;
        if (this.work?.writing) { this.report('正在处理已确认的文件，请稍候。'); return; }
        if (this.work && !replace) return;
        this.work?.abort();
        const controller = this.work = new AbortController();
        controller.writing = writing;
        const isCurrent = () => this.work === controller && !controller.signal.aborted;
        try { await operation(controller.signal, isCurrent); }
        catch (error) {
            if (!isCurrent()) return;
            this.report(error.message || '操作未完成');
            onError?.(error);
        }
        finally { if (this.work === controller) this.work = null; }
    }

    async getAccess(signal) {
        const access = await this.client.access(signal);
        signal.throwIfAborted();
        if (!access.available) throw new Error('服务器功能需要安装或更新服务端插件。浏览器缓存及内存诊断可继续使用。');
        this.roots = access.roots;
        this.relations = access.relations === true;
        this.worldDeleteChoices = access.worldDeleteChoices === true;
        return access;
    }

    rootName(id) { return this.roots?.find(root => root.id === id)?.label ?? (id === 'data' ? '其余酒馆数据目录' : id); }

    scanStorage(render) {
        return this.run(async (signal, current) => {
            this.client.checkIdle();
            await this.getAccess(signal);
            this.report('正在扫描文件元数据…');
            await this.client.scan({ mode: 'overview' }, signal, progress => {
                if (!current()) return;
                this.overview = progress;
                this.lastScanAt = progress.at;
                this.report(`${progress.done ? '扫描结束' : '扫描中'} · 已检查 ${number(progress.visited)} 项`);
                if (progress.done) render();
            });
        });
    }

    mountOverview() {
        const output = element('div');
        const scan = button('扫描存储', () => this.scanStorage(() => this.renderOverview(output)));
        const stop = button('停止扫描', () => {
            if (!this.work) return;
            this.work.abort();
            this.work = null;
            if (this.overview && !this.overview.done) this.overview = { ...this.overview, partial: true };
            this.renderOverview(output);
            this.report('已停止，已返回的扫描结果已保留。');
        });
        const system = button('查看服务器资源', () => this.run(async (signal, current) => {
            const access = await this.getAccess(signal);
            if (!access.admin) throw new Error('服务器资源限管理员查看。');
            this.system = await this.client.request('/system', { signal });
            if (current()) { this.renderOverview(output); this.report('服务器资源已更新'); }
        }));
        this.main.append(toolbar(scan, stop, system), output);
        this.renderOverview(output);
    }

    renderOverview(output) {
        const previousRankings = [...output.querySelectorAll('.cla-resource-ranking')];
        const openRankings = previousRankings.length
            ? new Set(previousRankings.filter(details => details.open).map(details => details.dataset.kind)) : this.openRankings;
        output.replaceChildren();
        const strip = element('div', null, 'cla-resource-storage-strip');
        this.renderStorageSummary(strip, () => this.scanStorage(() => this.renderOverview(output)));
        output.append(strip);
        const result = this.overview;
        if (result) {
            const summary = element('div', null, 'cla-resource-overview-grid');
            const storage = element('section'), breakdown = element('section');
            storage.append(heading('目录占用'),
                note(`扫描时间 ${date(result.at)}${result.partial || !result.done ? ' · 部分结果' : ''} · 跳过 ${number(result.skipped)} 项。容量按普通文件统计。`),
                pairs(Object.entries(result.totals).map(([id, value]) => [this.rootName(id), `${size(value.size)} 逻辑大小 · ${size(value.allocated)} 分配块`])),
                pairs([['可安全清理估计', `${number(result.safe.files)} 项 · ${size(result.safe.size)} 逻辑大小`]]));
            if (result.stale) storage.append(note('文件可能已变更，容量仍为上次扫描的数据。'));
            const categories = Object.entries(result.categories).sort(([, a], [, b]) => b.size - a.size);
            const total = categories.reduce((sum, [, value]) => sum + value.size, 0);
            const distribution = element('div', null, 'cla-resource-distribution');
            distribution.setAttribute('aria-label', '文件逻辑大小分布');
            categories.forEach(([key, value], index) => {
                if (!value.size) return;
                const part = element('span');
                part.style.flexGrow = String(value.size / total);
                part.style.background = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
                part.title = `${CATEGORIES[key]} · ${size(value.size)}`;
                distribution.append(part);
            });
            breakdown.append(heading('分类占用'), distribution,
                pairs(categories.map(([key, value]) => [CATEGORIES[key], `${size(value.size)} · 分配块 ${size(value.allocated)}`])));
            summary.append(storage, breakdown);
            output.append(summary);
            const rankings = element('div', null, 'cla-resource-overview-grid cla-resource-rankings');
            for (const [title, entries, directories] of [['大文件', result.files, false], ['大目录', result.directories, true]]) {
                const details = element('details', null, 'cla-resource-ranking');
                details.dataset.kind = directories ? 'folders' : 'files';
                details.open = openRankings?.has(details.dataset.kind) ?? false;
                const toggle = element('summary');
                toggle.append(icon(directories ? 'folder' : 'file'), element('strong', title), icon('chevronDown'));
                details.append(toggle);
                const list = element('div', null, 'cla-resource-rank');
                if (!entries.length) list.append(note(directories ? '暂无目录' : '暂无文件'));
                for (const item of entries) {
                    const name = item.displayName || item.path.split('/').at(-1) || this.rootName(item.root);
                    const location = item.path ? `${this.rootName(item.root)}/${item.path}` : this.rootName(item.root);
                    const control = button('', () => {
                        this.fileState = { ...this.fileState, root: item.root,
                            path: directories ? item.path : item.path.split('/').slice(0, -1).join('/'),
                            q: directories ? '' : item.path.split('/').at(-1), min: '', category: '', page: 0 };
                        this.choose('files');
                    });
                    const description = element('span', null, 'cla-resource-rank-name');
                    description.append(element('strong', name), element('small', location));
                    control.append(description, element('span', size(item.size), 'cla-resource-rank-size'));
                    list.append(control);
                }
                details.append(list);
                rankings.append(details);
            }
            output.append(rankings);
        }
        if (!result && this.lastScanAt) output.append(note(`上次扫描 ${date(this.lastScanAt)}。点击「扫描存储」更新统计。`));
        if (this.system) {
            const { disks, system } = this.system;
            output.append(heading('服务器可见文件系统'));
            if (system.container) output.append(note('检测到容器环境。磁盘数据来自容器可见文件系统，系统内存视图与容器限制分别显示。'));
            for (const disk of disks) {
                const progress = element('progress');
                progress.max = disk.total || 1;
                progress.value = disk.used ?? 0;
                progress.hidden = disk.total == null;
                progress.setAttribute('aria-label', disk.label);
                output.append(pairs([[disk.label, `总计 ${size(disk.total)} · 已用 ${size(disk.used)} · 可用 ${size(disk.available)}${disk.total ? ' · ' + Math.round(disk.used / disk.total * 100) + '%' : ''}`]]), progress);
            }
            output.append(heading('服务器与 Node.js 进程'), pairs([
                ['CPU 核心 / 进程可用并行度', `${number(system.cores)} / ${number(system.availableCores)}`],
                ['系统负载 1 / 5 / 15 分钟', system.load?.map(value => value.toFixed(2)).join(' / ') ?? UNAVAILABLE],
                ['物理内存 总计 / 已用 / 可用', [system.memory.total, system.memory.used, system.memory.available].map(size).join(' / ')],
                ['Swap 已用 / 总计', [system.swap.used, system.swap.total].map(size).join(' / ')],
                ...(system.container ? [['容器内存 已用 / 限制', [system.cgroup.used, system.cgroup.limit].map(size).join(' / ')]] : []),
                ['Node.js RSS', size(system.process.rss)],
                ['Node.js Heap Used / Total', `${size(system.process.heapUsed)} / ${size(system.process.heapTotal)}`],
                ['Node.js External / ArrayBuffers', `${size(system.process.external)} / ${size(system.process.arrayBuffers)}`],
                ['服务运行时间', `${number(Math.floor(system.process.uptime / 60))} 分钟`],
            ]));
        }
    }

    renderStorageSummary(target, scanStorage) {
        target.replaceChildren();
        const result = this.overview;
        const categories = Object.entries(result?.categories ?? {}).sort(([, a], [, b]) => b.size - a.size);
        const total = categories.reduce((sum, [, value]) => sum + value.size, 0);
        const usage = element('section', null, 'cla-resource-usage');
        const title = toolbar(element('strong', '存储使用情况'), element('span', result ? `${size(total)}${result.done ? '' : ' · 部分'}` : '尚未扫描'));
        const distribution = element('div', null, 'cla-resource-distribution');
        distribution.setAttribute('aria-label', '扫描文件容量分布');
        for (const [index, [key, value]] of categories.entries()) {
            if (!value.size) continue;
            const part = element('span');
            part.style.flexGrow = String(value.size / (total || 1));
            part.style.background = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
            part.title = `${CATEGORIES[key]} · ${size(value.size)}`;
            distribution.append(part);
        }
        const legend = element('div', null, 'cla-resource-legend');
        if (result) {
            for (const [key, value] of categories.slice(0, 4)) legend.append(element('small', `${CATEGORIES[key]} ${size(value.size)}`));
            legend.title = `扫描时间 ${date(result.at)}${result.done ? '' : ' · 部分结果'}`;
        } else legend.append(element('small', '按需扫描，查看真实容量分布'));
        const scan = button(result ? '更新统计' : '扫描存储', scanStorage);
        title.append(scan);
        usage.append(title, distribution, legend);
        target.append(usage);
        for (const key of ['images', 'chats', 'characters', 'worlds']) {
            const metric = element('section', null, 'cla-resource-metric');
            const label = element('span');
            label.append(icon(key), document.createTextNode(CATEGORIES[key]));
            metric.append(label, element('strong', result ? size(result.categories?.[key]?.size ?? 0) : '—'));
            target.append(metric);
        }
    }

    renderFileNavigation(access) {
        const { collections, roots, navigation, query } = this.fileControls;
        navigation.replaceChildren();
        const state = this.fileState;
        const open = path => {
            state.category = state.min = '';
            this.fileControls.category.value = this.fileControls.minimum.value = '';
            if (this.fileWorkspace.classList.contains('show-navigation')) this.fileControls.navToggle.click();
            this.showFolder(path, state.root);
        };
        const entryButton = (label, symbol, path, current) => {
            const control = button(label, () => open(path));
            control.prepend(icon(symbol));
            if (current) control.setAttribute('aria-current', 'location');
            return control;
        };
        navigation.append(entryButton('全部文件', 'folder', '', !state.path));
        const directories = this.directoryRows.get(state.root);
        for (const key of ['characters', 'worlds', 'presets', 'chats', 'vectors', 'images', 'backups']) {
            let entries = directories.filter(item => item.category === key);
            const collection = state.root === 'user' && access.collections?.[key];
            if (collection && !entries.some(item => item.path === collection)) entries.unshift({ path: collection, name: CATEGORIES[key] });
            if (key === 'presets' && state.root === 'user') {
                const preferred = PRESET_TYPES.find(([api]) => api === this.options.scriptApi?.main_api) ?? PRESET_TYPES[0];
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
                more.open = entries.some(entry => matches(entry.path)) || this.openNavGroups.has(key);
                more.addEventListener('toggle', () => {
                    if (more.open) this.openNavGroups.add(key);
                    else this.openNavGroups.delete(key);
                });
                more.append(element('summary', key === 'presets' ? '预设类型' : '子目录'));
                for (const entry of entries) more.append(entryButton(entry.name, 'folder', entry.path, matches(entry.path)));
                group.append(more);
            }
            navigation.append(group);
        }
        collections.classList.toggle('has-one-root', roots.options.length < 2);
        query.placeholder = this.inCharacterFolder() ? '搜索角色名或文件名' : '搜索当前目录';
        query.setAttribute('aria-label', query.placeholder);
    }

    mountFiles() {
        this.openNavGroups = new Set();
        const state = this.fileState;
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
        const reload = () => this.loadFiles(roots, { keepDetails: true });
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
            this.pendingAnchor = { scroll: 0 };
            return this.loadFiles(roots);
        };
        const suggestions = element('div', null, 'cla-resource-search-results');
        suggestions.hidden = true;
        search.append(suggestions);
        const suggest = () => this.suggestCharacters(query, suggestions, avatar => {
            clearTimeout(searchTimer);
            query.value = avatar;
            suggestions.hidden = true;
            const tab = this.tabController;
            void change('q', avatar).then(() => {
                if (this.tabController !== tab || state.q !== avatar) return;
                const row = this.fileResultData?.rows.find(item => item.name === avatar);
                if (row) this.details.select(row);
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
        this.tabController.signal.addEventListener('abort', () => clearTimeout(searchTimer), { once: true });
        sort.addEventListener('change', () => { updateOrderLabels(); void change('sort', sort.value); });
        for (const [control, key] of [[order, 'direction'], [minimum, 'min'], [category, 'category']]) {
            control.addEventListener('change', () => change(key, control.value));
        }
        roots.addEventListener('change', () => this.showFolder('', roots.value));

        const workspace = this.fileWorkspace = element('div', null, 'cla-resource-workspace');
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

        this.fileCrumbs = toolbar();
        this.fileCrumbs.classList.add('cla-resource-crumbs');
        this.fileCount = note('');
        this.fileRows = element('div', null, 'cla-resource-file-list');
        this.filePaging = toolbar();
        this.filePaging.classList.add('cla-resource-paging');
        this.fileBatch = toolbar();
        this.fileBatch.classList.add('cla-resource-batch');
        this.fileBatch.hidden = true;
        this.fileResult = element('div');
        const files = element('section', null, 'cla-resource-browser');
        files.setAttribute('aria-label', '资源浏览');
        const scroll = this.fileScroll = element('div', null, 'cla-resource-browser-scroll');
        scroll.append(this.fileResult, this.fileRows, this.filePaging);

        this.fileTitle = element('h3', '文件目录');
        const heading = element('header', null, 'cla-resource-browser-heading');
        const title = element('div', null, 'cla-resource-browser-title');
        title.append(this.fileTitle, this.fileCount);
        this.fileActions = toolbar();
        const fileTools = toolbar(navToggle, title, this.fileActions);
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
        ordering.append(this.fileCrumbs);
        heading.append(fileTools, searchBar, ordering);
        files.append(heading, scroll, this.fileBatch);

        const panes = element('div', null, 'cla-resource-panes');
        const detailHost = element('aside', null, 'cla-resource-inspector');
        detailHost.id = 'cla-resource-inspector';
        detailHost.setAttribute('aria-label', '资源详情');
        this.details = new ResourceDetails(this, detailHost);
        this.details.renderEmpty();
        const divider = this.mountDivider(panes, detailHost);
        panes.append(files, divider, detailHost);
        workspace.append(collections, panes);
        this.main.append(workspace);
        this.fileControls = { roots, query, collections, navigation, category, minimum, navToggle, filterMenu };
        const { signal } = this.tabController;
        const itemFor = control => this.fileResultData?.rows[control.closest('[data-cla-file-index]')?.dataset.claFileIndex];
        this.fileRows.addEventListener('change', event => {
            if (!event.target.matches('input[type="checkbox"]')) return;
            const item = itemFor(event.target);
            if (item) this.toggleSelection(item);
        }, { signal });
        this.fileRows.addEventListener('click', event => {
            const action = event.target.closest('[data-cla-file-action]');
            if (!action) return;
            const item = itemFor(action);
            if (!item) return;
            if (action.dataset.claFileAction === 'copy') this.copyPath(item);
            else if (item.directory) this.showFolder(item.path, item.root);
            else if (this.selecting && this.selectable(item)) this.toggleSelection(item);
            else this.details.select(item);
        }, { signal });
        document.addEventListener('pointerdown', event => {
            if (!filterMenu.contains(event.target)) filterMenu.open = false;
            if (!search.contains(event.target)) suggestions.hidden = true;
            if (workspace.classList.contains('show-navigation') && !collections.contains(event.target) && !navToggle.contains(event.target)) {
                navToggle.click();
            }
        }, { signal: this.tabController.signal });
        void reload();
    }

    mountDivider(panes, detailHost) {
        const divider = element('div', null, 'cla-resource-divider');
        divider.tabIndex = 0;
        divider.setAttribute('role', 'separator');
        divider.setAttribute('aria-label', '调整详情宽度');
        divider.setAttribute('aria-orientation', 'vertical');
        divider.setAttribute('aria-controls', detailHost.id);
        divider.setAttribute('aria-valuemin', '27');
        divider.setAttribute('aria-valuemax', '72');
        const resize = width => {
            this.detailShare = Math.round(Math.min(72, Math.max(27, width)));
            panes.style.setProperty('--cla-detail-share', this.detailShare + '%');
            divider.setAttribute('aria-valuenow', this.detailShare);
        };
        resize(this.detailShare);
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
                : this.detailShare + ((event.key === 'ArrowLeft') !== rtl ? 5 : -5));
        });
        return divider;
    }

    rememberScroll() {
        const key = this.renderedFolder;
        if (!key || !this.fileScroll) return;
        this.anchors.set(key, this.pendingAnchor ?? this.captureAnchor());
        if (this.anchors.size > 32) this.anchors.delete(this.anchors.keys().next().value);
    }

    captureAnchor() {
        const scroller = this.fileScroll;
        const top = scroller.getBoundingClientRect().top;
        const row = Array.from(this.fileRows.children).find(item => item.dataset.path && item.getBoundingClientRect().bottom >= top);
        return { scroll: scroller.scrollTop, key: row?.dataset.path, offset: row?.getBoundingClientRect().top - top };
    }

    restoreAnchor(anchor) {
        const scroller = this.fileScroll;
        const row = [...this.fileRows.children].find(item => item.dataset.path === anchor?.key);
        scroller.scrollTop = row ? scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
            : anchor?.scroll ?? 0;
    }

    browseCollection(kind) {
        void this.run(async (signal, current) => {
            const access = await this.getAccess(signal);
            if (!current()) return;
            if (!access.relations || !access.collections?.[kind]) throw new Error('关联管理需要 SillyTavern 1.18.0 或 1.19.0 及当前用户的数据目录');
            this.work = null;
            Object.assign(this.fileState, { min: '', category: '' });
            if (this.tab === 'files') {
                this.fileControls.category.value = this.fileControls.minimum.value = '';
                this.showFolder(access.collections[kind], 'user');
            } else {
                Object.assign(this.fileState, { path: access.collections[kind], root: 'user', q: '', page: 0 });
                this.choose('files');
            }
        }, { replace: true });
    }

    showFolder(path, root = this.fileState.root) {
        if (this.work?.writing) return;
        this.rememberScroll();
        this.selection.clear();
        this.selecting = false;
        this.renderBatch();
        this.renderedFolder = null;
        this.pendingAnchor = null;
        this.fileState.root = root;
        this.fileState.path = path;
        this.fileState.page = 0;
        this.fileState.q = '';
        this.fileControls.query.value = '';
        this.fileScroll.scrollTop = 0;
        this.fileResult.replaceChildren();
        this.releaseThumbnails();
        this.fileRows.replaceChildren();
        this.filePaging.replaceChildren();
        void this.loadFiles(this.fileControls.roots);
    }

    async loadFiles(roots, { keepDetails = false } = {}) {
        if (this.work?.writing) return;
        this.removeConfirmation();
        if (!keepDetails) this.details?.close();
        this.fileControls.filterMenu.open = false;
        return this.run(async (signal, current) => {
            this.client.checkIdle();
            const access = await this.getAccess(signal);
            if (!current()) return;
            const state = this.fileState;
            if (!access.roots.some(root => root.id === state.root)) Object.assign(state, { root: 'user', path: '', page: 0 });
            if (!roots.options.length) {
                for (const root of access.roots) {
                    const option = element('option', root.label);
                    option.value = root.id;
                    roots.append(option);
                }
            }
            roots.value = state.root;
            this.report('正在读取目录…');
            const folderKey = entryKey(state);
            this.directoryRows ??= new Map();
            const rootListing = !state.path && !state.q && !state.category && !state.min;
            const [result, navigation] = await Promise.all([
                this.client.request('/list', { query: state, signal }),
                !this.directoryRows.has(state.root) && !rootListing
                    ? this.client.request('/list', { query: { root: state.root, path: '', page: 0, sort: 'name', direction: 'asc' }, signal }).catch(() => { signal.throwIfAborted(); return null; }) : null,
            ]);
            if (!current()) return;
            if (rootListing || navigation) this.directoryRows.set(state.root, (navigation ?? result).rows.filter(item => item.directory));
            if (!this.directoryRows.has(state.root)) this.directoryRows.set(state.root, []);
            this.characterFolder = access.collections?.characters;
            this.renderFileNavigation(access);
            this.rememberScroll();
            state.page = result.page;
            this.renderFileRows(result, folderKey);
            this.details.restoreSelection(result.rows);
            this.report('');
        }, { replace: true });
    }

    inCharacterFolder() {
        return this.fileState.root === 'user' && this.fileState.path === (this.characterFolder ?? 'characters');
    }

    suggestCharacters(query, suggestions, locate) {
        const text = query.value.trim().toLocaleLowerCase();
        suggestions.replaceChildren();
        if (text && this.inCharacterFolder()) {
            for (const character of this.options.scriptApi?.characters ?? []) {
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

    selectable(item) {
        return !item.directory && (CAN_DELETE.has(item.risk) || this.relations && item.root === 'user'
            && (Boolean(item.native) || ['archived-chat', 'vector'].includes(item.risk)));
    }

    editControl(item, feedback) {
        if (!this.relations || item.root !== 'user' || !(item.edit || item.native)) return null;
        const action = item.edit ?? item.native;
        const label = { preset: '打开酒馆预设', character: '打开酒馆角色卡', chat: '打开酒馆聊天', 'group-chat': '打开酒馆聊天' }[action.kind] ?? '在酒馆编辑';
        return button(label, () => this.run(async (signal, current) => {
            if (feedback) { feedback.hidden = false; feedback.textContent = '正在打开酒馆编辑界面…'; }
            const perform = await prepareNativeEdit(action, {
                scriptApi: this.options.scriptApi, checkIdle: () => this.client.checkIdle(),
            });
            signal.throwIfAborted();
            await this.setCompact(true);
            signal.throwIfAborted();
            try {
                await perform();
                if (current()) this.close();
            } catch (error) {
                if (current()) await this.setCompact(false);
                throw error;
            }
        }, { replace: true, onError: error => {
            if (feedback) { feedback.hidden = false; feedback.textContent = error.message || '编辑入口暂不可用'; }
        } }));
    }

    copyPath(item) {
        return copyDiagnosticText(`${this.rootName(item.root)}/${item.path}`).then(() => this.report('相对路径已复制'), error => this.report(error.message));
    }

    hideInspector(hidden) {
        this.fileWorkspace.classList.toggle('hide-inspector', hidden);
        if (hidden) this.fileWorkspace.classList.remove('focus-inspector');
    }

    selectFolder() {
        const { root, path, sort, direction } = this.fileState;
        return this.run(async (signal, current) => {
            this.client.checkIdle();
            this.report('正在核对当前文件夹的可选文件…');
            const result = await this.client.request('/list', { query: { root, path, sort, direction, wholeFolder: 1 }, signal });
            if (!current()) return;
            if (!this.selecting) { this.report(''); return; }
            if (result.wholeFolder !== true) throw new Error('全选当前文件夹需要更新服务端插件');
            if (result.partial) throw new Error('文件夹超出全选扫描范围，请分批选择');
            const files = result.rows.filter(item => this.selectable(item));
            this.selection = new Map(files.map(item => [entryKey(item), item]));
            this.updateFileSelection();
            this.report(files.length ? `已选当前文件夹内 ${number(files.length)} 个可管理文件` : '当前文件夹没有可管理文件');
        }, { replace: true });
    }

    renderBatch() {
        if (!this.fileBatch) return;
        const total = this.selection.size;
        this.fileBatch.hidden = !this.selecting;
        const selectPage = button('全选本页', () => {
            for (const item of this.fileResultData.rows) {
                if (this.selectable(item)) this.selection.set(entryKey(item), item);
            }
            this.updateFileSelection();
        });
        selectPage.disabled = !this.fileResultData?.rows.some(item => this.selectable(item) && !this.selection.has(entryKey(item)));
        const selectFolder = button('全选当前文件夹', () => this.selectFolder());
        selectFolder.disabled = !this.fileResultData?.files;
        const remove = button('删除选中', () => this.confirmFiles([...this.selection.values()], this.fileBatch));
        remove.classList.add('cla-resource-danger');
        remove.disabled = !total;
        this.fileBatch.replaceChildren(element('strong', `已选 ${total} 项`), selectPage, selectFolder, remove);
    }

    renderFileRows(result, folderKey) {
        this.fileResultData = result;
        const state = this.fileState;
        const parts = state.path.split('/').filter(Boolean);
        this.fileCrumbs.replaceChildren(button(this.rootName(state.root), () => this.showFolder('')));
        for (const [index, part] of parts.entries()) {
            this.fileCrumbs.append(icon('chevron'), button(part, () => this.showFolder(parts.slice(0, index + 1).join('/'))));
        }
        const folder = this.directoryRows.get(state.root)?.find(item => item.path === state.path);
        const characterFolder = this.inCharacterFolder();
        const preset = PRESET_TYPES.find(([, directory]) => directory === state.path);
        this.fileTitle.textContent = preset?.[2] ?? CATEGORIES[folder?.category]
            ?? (characterFolder ? '角色卡' : parts.at(-1) || '全部文件');
        this.fileCount.textContent = `${number(result.total)} 项${result.partial ? ' · 部分结果' : ''}${result.incompleteSizes ? ' · 部分目录容量未算完' : ''}`;
        this.fileCount.title = `${number(result.files)} 个文件，${number(result.folders)} 个目录`;
        const gridToggle = iconButton('封面网格', 'grid', () => this.changeFileView('grid'));
        const listToggle = iconButton('文件列表', 'list', () => this.changeFileView('list'));
        for (const [control, mode] of [[gridToggle, 'grid'], [listToggle, 'list']]) {
            control.dataset.characterView = mode;
            control.setAttribute('aria-pressed', String(this.characterView === mode));
        }
        const selectMode = iconButton(this.selecting ? '结束多选' : '多选文件', 'select', () => {
            this.selecting = !this.selecting;
            if (!this.selecting) this.selection.clear();
            selectMode.setAttribute('aria-pressed', String(this.selecting));
            selectMode.setAttribute('aria-label', this.selecting ? '结束多选' : '多选文件');
            selectMode.title = selectMode.getAttribute('aria-label');
            this.updateFileSelection();
        });
        selectMode.setAttribute('aria-pressed', String(this.selecting));
        selectMode.disabled = !this.selecting && !result.files;
        const tools = [selectMode];
        if (characterFolder) {
            const views = toolbar(gridToggle, listToggle);
            views.classList.add('cla-resource-views');
            tools.unshift(views);
        }
        if (parts.length && ['user', 'character-cache'].includes(state.root)) {
            tools.push(iconButton('预览目录内缓存清理', 'cache', () => {
                void this.scanCleanup({ mode: 'deep', root: state.root, path: state.path }, this.fileRows, null);
            }));
        }
        this.fileActions.replaceChildren(...tools);
        const fragment = document.createDocumentFragment();
        const thumbs = new Map();
        const names = new Map();
        if (characterFolder) {
            const avatars = new Set(result.rows.filter(item => !item.directory).map(item => item.name));
            for (const character of this.options.scriptApi?.characters ?? []) {
                if (avatars.has(character?.avatar) && typeof character.name === 'string') names.set(character.avatar, character.name);
            }
        }
        const grid = characterFolder && this.characterView === 'grid';
        this.fileRows.classList.toggle('is-grid', grid);
        this.releaseThumbnails();

        for (const [index, item] of result.rows.entries()) {
            const row = element('article', null, 'cla-resource-file');
            row.dataset.path = item.path;
            row.dataset.claFileIndex = index;
            row.classList.toggle('is-folder', item.directory);
            const character = !item.directory && item.category === 'characters' && item.name.endsWith('.png');
            const title = character ? names.get(item.name) || item.name.slice(0, -4) : item.name;
            const key = entryKey(item);
            if (this.selection.has(key)) {
                if (this.selection.get(key).stamp !== item.stamp || !this.selectable(item)) this.selection.delete(key);
                else this.selection.set(key, item);
            }

            const checkbox = check('选择 ' + title, this.selection.has(key));
            checkbox.disabled = !this.selectable(item);
            const name = button('');
            name.dataset.claFileAction = 'open';
            name.title = item.name;
            name.setAttribute('aria-label', title);
            name.classList.add('cla-resource-file-name');
            const thumb = element('span', null, 'cla-resource-file-thumbnail');
            thumb.append(icon(item.directory ? 'folder' : item.category));
            const image = !item.directory && item.root === 'user' && item.category === 'images' && IMAGE.test(item.name);
            if (item.root === 'user' && (image || character && this.relations)) {
                const nativeType = character ? 'avatar' : item.path === 'backgrounds/' + item.name ? 'bg' : item.path === 'User Avatars/' + item.name ? 'persona' : '';
                const native = nativeType && this.options.scriptApi?.getThumbnailUrl?.(nativeType, item.name);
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
        this.fileRows.replaceChildren(fragment);
        this.observeThumbnails(thumbs);
        this.renderedFolder = folderKey;
        this.restoreAnchor(this.pendingAnchor ?? this.anchors.get(folderKey));
        this.pendingAnchor = null;

        const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
        const page = delta => {
            this.pendingAnchor = { scroll: 0 };
            state.page = result.page + delta;
            void this.loadFiles(this.fileControls.roots);
        };
        const previous = iconButton('上一页', 'back', () => page(-1));
        const next = iconButton('下一页', 'chevron', () => page(1));
        previous.disabled = result.page <= 0;
        next.disabled = result.page + 1 >= pages;
        this.filePaging.hidden = pages < 2;
        this.filePaging.replaceChildren(previous, element('span', `${result.page + 1} / ${pages}`), next);
        this.updateFileSelection();
    }

    releaseThumbnails() {
        this.thumbnailCleanup?.();
        this.thumbnailCleanup = null;
    }

    observeThumbnails(sources) {
        if (!sources.size) return;
        const queue = new Set(), loading = new Set();
        let disposed = false;
        const load = () => {
            if (disposed || !this.fileRows?.isConnected) return;
            for (const thumb of queue) {
                if (loading.size >= 2) break;
                queue.delete(thumb);
                observer.unobserve(thumb);
                const { primary, fallback } = sources.get(thumb);
                sources.delete(thumb);
                const image = element('img');
                image.alt = '';
                image.decoding = 'async';
                loading.add(image);
                const finish = () => {
                    image.onload = image.onerror = null;
                    loading.delete(image);
                    load();
                };
                image.onload = () => {
                    thumb.classList.add('has-image');
                    finish();
                };
                image.onerror = () => {
                    if (fallback && image.getAttribute('src') !== fallback) {
                        image.src = fallback;
                        return;
                    }
                    image.remove();
                    finish();
                };
                thumb.append(image);
                image.src = primary;
            }
        };
        const observer = new IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
                if (isIntersecting && sources.has(target)) queue.add(target);
                else queue.delete(target);
            }
            load();
        }, { root: this.fileScroll, rootMargin: '60px 0px' });
        this.thumbnailCleanup = () => {
            disposed = true;
            observer.disconnect();
            for (const image of loading) {
                image.onload = image.onerror = null;
                image.removeAttribute('src');
            }
            loading.clear();
            queue.clear();
            sources.clear();
        };
        for (const thumb of sources.keys()) observer.observe(thumb);
    }

    changeFileView(view) {
        if (this.characterView === view) return;
        const anchor = this.captureAnchor();
        this.characterView = view;
        this.fileRows.classList.toggle('is-grid', view === 'grid');
        for (const control of this.fileActions.querySelectorAll('[data-character-view]')) {
            const selected = control.dataset.characterView === view;
            control.setAttribute('aria-pressed', String(selected));
            if (selected) control.focus({ preventScroll: true });
        }
        this.restoreAnchor(anchor);
    }

    toggleSelection(item) {
        const key = entryKey(item);
        if (!this.selection.delete(key)) this.selection.set(key, item);
        this.updateFileSelection();
    }

    updateFileSelection() {
        this.fileRows.classList.toggle('is-selecting', this.selecting);
        for (const row of this.fileRows.children) {
            if (!row.dataset.path) continue;
            const key = entryKey({ root: this.fileState.root, path: row.dataset.path });
            const inspected = this.details.item && entryKey(this.details.item) === key;
            const checkbox = row.querySelector('input');
            checkbox.checked = this.selection.has(key);
            row.classList.toggle('is-selected', Boolean(inspected || checkbox.checked));
            if (!row.classList.contains('is-folder')) row.querySelector('button').setAttribute('aria-pressed', String(Boolean(inspected || checkbox.checked)));
        }
        this.renderBatch();
    }

    confirmFiles(entries, target, refresh, options) {
        const feedback = options?.feedback ?? (target === this.details?.host ? this.details.status : null);
        return this.run(async (signal, current) => {
            if (feedback) { feedback.hidden = false; feedback.textContent = '正在核对文件和删除范围…'; }
            this.client.checkIdle();
            const usesWorldChoices = entries.some(item => ['character', 'world'].includes(item.native?.kind));
            const updateBackend = '请更新服务端插件并重启酒馆，再使用新版删除确认框';
            if (usesWorldChoices && !this.worldDeleteChoices) throw new Error(updateBackend);
            const data = await this.client.request('/preview', {
                body: { entries: entries.map(({ root, path, stamp }) => ({ root, path, stamp })), includeLinkedWorlds: true, worldDeleteChoices: true }, signal,
            });
            if (!current()) return;
            if (usesWorldChoices && data.worldDeleteChoices !== true) {
                if (data.plan) void this.client.request('/preview/cancel', { body: { plan: data.plan }, keepalive: true }).catch(() => {});
                throw new Error(updateBackend);
            }
            if (feedback) feedback.hidden = true;
            this.showServerConfirmation(data, target, refresh, true, options);
        }, { replace: true, onError: error => {
            if (feedback) { feedback.hidden = false; feedback.textContent = error.message || '无法预览删除'; }
        } });
    }

    scanCleanup(options, target, refresh) {
        return this.run(async (signal, current) => {
            this.client.checkIdle();
            await this.getAccess(signal);
            this.report('正在扫描可清理缓存…');
            const response = await this.client.scan(options, signal, progress => {
                if (current()) this.report(`已检查 ${number(progress.visited)} 项${progress.partial ? ' · 部分结果' : ''}`);
            });
            if (current()) {
                this.showServerConfirmation(response, target, refresh, false);
                if (!response.plan && response.progress.partial) this.report('本批扫描未发现可清理文件，结果为部分扫描。');
            }
        });
    }

    showServerConfirmation(data, target, refresh, manual, { requiredCard } = {}) {
        if (!data.plan || !data.entries.length) {
            this.report('本次扫描未发现符合条件的文件。');
            return;
        }
        this.removeConfirmation();
        this.pendingPlan = data.plan;
        const box = element('section', null, 'cla-resource-confirm');
        const title = heading('确认删除所选文件');
        const totals = note('');
        const selected = new Map();
        const caches = new Map();
        const embedded = new Map();
        const verifyVector = check('确认清理后需要重建向量索引');
        const vectorLabel = element('label', ' 我确认需要重建所选向量索引，期间相关检索可能不可用');
        vectorLabel.prepend(verifyVector);
        const feedback = note('');
        feedback.setAttribute('role', 'alert');
        feedback.hidden = true;
        const list = element('div', null, 'cla-resource-confirm-list');
        for (const [index, item] of data.entries.entries()) {
            const labelText = item.linkedCards ? '同时删除主绑定世界书' : item.worldReferences === 'unknown' ? '仍要删除' : '删除';
            const control = check(`${labelText} ${item.name}`, !item.linkedCards && !['unknown', 'referenced'].includes(item.worldReferences));
            control.disabled = item.worldReferences === 'referenced' || Boolean(requiredCard && entryKey(item) === entryKey(requiredCard));
            const label = element('label');
            const prefix = labelText !== '删除' ? labelText + ' · ' : item.displayName ? item.displayName + ' · ' : '';
            label.append(control, element('span', `${prefix}${this.rootName(item.root)}/${item.path} · ${size(item.size)} · ${RISKS[item.risk]}`));
            const row = element('div', null, 'cla-resource-confirm-row');
            row.append(label);
            if (item.impact) row.append(note(item.impact));
            if (item.embeddedWorld) {
                const discard = check(`随卡删除 ${item.name} 的内嵌世界书`);
                const option = element('label', ` 随卡删除内嵌世界书 · ${item.embeddedWorld.count} 条`);
                option.prepend(discard);
                row.append(option, note('默认在世界书目录另存一份内嵌世界书。'));
                embedded.set(entryKey(item), discard);
            }
            if (item.cache) {
                const cacheControl = check(`同时清理 ${item.name} 的失效头像缩略图`);
                const cacheLabel = element('label', ` 同时清理失效头像缩略图 · ${size(item.cache.size)}`);
                cacheLabel.prepend(cacheControl);
                row.append(cacheLabel);
                caches.set(entryKey(item), { cache: item.cache, control: cacheControl });
                cacheControl.addEventListener('change', update);
            }
            if (manual) {
                const link = element('a', '下载备份', 'cla-resource-button cla-resource-download');
                link.href = backupUrl(data.plan, index);
                link.download = item.name;
                row.append(link);
            }
            list.append(row);
            selected.set(entryKey(item), { item, control });
            control.addEventListener('change', update);
        }
        const files = () => [...selected.values()]
            .filter(({ item, control }) => control.checked && (!item.linkedCards || !control.disabled))
            .map(({ item }) => item);
        const deleteButton = button('确认删除', () => this.run(async (signal, current) => {
            feedback.hidden = true;
            this.client.checkIdle();
            deleteButton.disabled = true;
            try {
                const entries = files();
                const prepareNative = (action, context) => prepareNativeDelete(action, {
                    ...context, scriptApi: this.options.scriptApi, checkIdle: () => this.client.checkIdle(),
                    getRequestHeaders: this.options.getRequestHeaders,
                });
                // Check the card can be removed before deleting any selected history.
                if (requiredCard && entries.length > 1) await prepareNative(requiredCard.native);
                const linkedCacheKeys = new Set(entries.map(entryKey).filter(key => caches.get(key)?.control.checked));
                const discardEmbeddedKeys = new Set(entries.map(entryKey).filter(key => embedded.get(key)?.checked));
                if (this.overview) this.overview.stale = true;
                const result = await this.client.deleteItems(data.plan, entries, {
                    confirmUserData: true, confirmVectors: verifyVector.checked, linkedCacheKeys, discardEmbeddedKeys, signal, prepareNative,
                    checkDirect: item => {
                        if (item.risk === 'archived-chat' && item.name.slice(0, -9) === this.options.getChatId?.()) {
                            throw new Error('请先切换当前聊天');
                        }
                    },
                });
                if (!current()) return;
                this.pendingPlan = null;
                box.remove();
                if (this.overview && result.removed?.length) {
                    const removed = new Set(result.removed);
                    this.overview.files = this.overview.files.filter(item => !removed.has(entryKey(item)));
                }
                if (this.fileWorkspace) this.fileWorkspace.inert = false;
                if (manual) this.selection.clear();
                if (this.tab === 'files') {
                    this.pendingAnchor = this.captureAnchor();
                    const tab = this.tabController;
                    this.work = null;
                    if (this.fileControls) await this.loadFiles(this.fileControls.roots, { keepDetails: Boolean(refresh) });
                    if (refresh && this.tabController === tab) await refresh();
                    if (this.tabController === tab) this.fileActions.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
                    if (this.tabController !== tab || !this.dialog) return;
                }
                if (this.tabController && !signal.aborted) this.renderResults(result, false);
            } finally { update(); }
        }, { writing: true, onError: error => { feedback.hidden = false; feedback.textContent = error.message; } }));
        function update() {
            for (const { item, control } of selected.values()) {
                if (item.linkedCards) {
                    control.disabled = !item.linkedCards.some(key => selected.get(key)?.control.checked);
                    if (control.disabled) control.checked = false;
                }
            }
            const entries = files();
            const counted = [...entries];
            const chosen = new Set(entries.map(entryKey));
            for (const [key, control] of embedded) {
                control.disabled = !chosen.has(key);
                if (control.disabled) control.checked = false;
            }
            for (const [key, { cache, control }] of caches) {
                control.disabled = !chosen.has(key);
                if (control.checked && !control.disabled) counted.push(cache);
            }
            const vectors = entries.some(item => item.risk === 'vector');
            vectorLabel.hidden = !vectors;
            deleteButton.disabled = !entries.length || vectors && !verifyVector.checked;
            const allocated = counted.every(item => item.allocated != null) ? counted.reduce((sum, item) => sum + item.allocated, 0) : null;
            totals.textContent = `选中 ${counted.length} 项 · 逻辑大小 ${size(counted.reduce((sum, item) => sum + item.size, 0))} · 分配块 ${size(allocated)}`;
        }
        verifyVector.addEventListener('change', update);
        const origin = document.activeElement;
        const cancel = button('取消', () => {
            if (this.work?.writing) return;
            this.removeConfirmation();
            if (origin?.isConnected) origin.focus({ preventScroll: true });
            this.report('已取消删除');
        });
        deleteButton.classList.add('cla-resource-danger');
        box.append(title, note(manual && data.entries.some(item => item.native || ['backup', 'user-image', 'archived-chat'].includes(item.risk))
            ? '勾选的用户数据将永久删除，可先下载备份。'
                : '可重建缓存下次访问可能重新生成。历史备份和上传图片删除后需要从备份恢复。'),
            list, totals, vectorLabel, feedback, toolbar(cancel, deleteButton));
        update();
        if (this.fileWorkspace) {
            this.fileWorkspace.inert = true;
            box.setAttribute('aria-labelledby', 'cla-resource-confirm-title');
            box.setAttribute('role', 'dialog');
            title.id = 'cla-resource-confirm-title';
            this.main.append(box);
            cancel.focus({ preventScroll: true });
            box.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    cancel.click();
                }
            });
        } else {
            target.before(box);
            box.scrollIntoView({ block: 'nearest' });
        }
        this.report(data.progress?.partial ? '部分扫描结果。请核对本批文件。' : '请核对所选文件及影响。');
    }

    renderResults(result, browser, target = this.main) {
        const issue = result.issues[0]?.reason;
        this.report(`删除成功 ${result.success} · 失败 ${result.failed} · 跳过 ${result.skipped} · ${browser ? '已知响应长度' : '已删除逻辑大小'} ${size(result.size)}${issue ? ' · ' + issue : ''}`);
        const panel = element('div', null, 'cla-resource-clean-results');
        if (result.allocated !== undefined) panel.append(note(`已删除文件的分配块 ${size(result.allocated)}。`));
        for (const name of new Set(result.savedEmbeddedWorlds ?? [])) panel.append(note(`已在世界书目录另存「${name}」。`));
        for (const item of result.issues) panel.append(note(`${item.path} · ${item.reason}`));
        this.main.querySelector('.cla-resource-clean-results')?.remove();
        if (target === this.main && this.fileResult) this.fileResult.replaceChildren(panel);
        else target.append(panel);
    }

    mountCache() {
        const browser = element('div', null, 'cla-resource-cache');
        const server = element('div');
        const inspect = () => this.run(async (signal, current) => {
            this.client.checkIdle();
            this.report('正在读取浏览器缓存元数据…');
            const data = await inspectResourceCaches(this.options.cacheController, signal);
            if (current()) { this.renderBrowserCache(browser, data); this.report('浏览器存储信息已更新'); }
        });
        const cancel = button('取消当前操作', () => {
            if (!this.work) return;
            this.work.abort();
            this.work = null;
            this.report('已停止处理。已删除的项目会反映在下次读取中。');
        });
        browser.append(button('读取浏览器缓存', inspect));
        server.append(toolbar(button('一键安全清理预览', () => this.scanCleanup({ mode: 'safe' }, server, null)),
            button('深度缓存清理预览', () => this.scanCleanup({ mode: 'deep' }, server, null))));
        const browserSection = element('section', null, 'cla-resource-section');
        const serverSection = element('section', null, 'cla-resource-section');
        browserSection.append(heading('浏览器缓存'), note('HTTP 磁盘缓存由浏览器管理。站点存储估计包含该站点的其他数据。'), browser);
        serverSection.append(heading('服务器缓存'), note('安全清理仅预览失效缩略图。深度清理可选择重建缓存。实际删除前都会显示候选项目。'), server);
        const review = element('details');
        review.append(element('summary', '残留与闲置文件'), note('按所选角色卡或世界书检查重复内容和绑定。未查到绑定的世界书标记为疑似闲置。'),
            toolbar(button('检查角色卡与关联聊天', () => this.browseCollection('characters')), button('检查世界书与引用', () => this.browseCollection('worlds'))));
        const sections = element('div', null, 'cla-resource-cache-grid');
        sections.append(browserSection, serverSection);
        this.main.append(toolbar(cancel), sections, review);
    }

    renderBrowserCache(target, data) {
        const inspect = () => this.run(async (signal, current) => {
            this.client.checkIdle();
            const fresh = await inspectResourceCaches(this.options.cacheController, signal);
            if (current()) this.renderBrowserCache(target, fresh);
        });
        target.replaceChildren(toolbar(button('刷新浏览器缓存', inspect)),
            pairs([['站点使用量估计', size(data.estimate?.usage)], ['站点配额估计', size(data.estimate?.quota)]]));
        if (!data.supported) { target.append(note('当前环境无法读取 Cache Storage。')); return; }
        if (!data.groups.length) { target.append(note('加速器暂无静态资源缓存。')); return; }
        if (data.partial) target.append(note('达到读取上限，显示部分结果。'));
        const rows = element('div', null, 'cla-resource-confirm-list');
        const choices = data.groups.map(group => {
            const label = element('label');
            const control = check(`${group.version} ${group.type}`);
            label.append(control, element('span', `${group.version} · ${group.current ? '当前版本' : group.obsolete ? '失效版本' : '使用中版本'} · ${group.type} · ${group.count} 项 · ${group.sized ? size(group.size) + '（' + group.sized + ' 项有容量）' : '容量未知'}`));
            rows.append(label);
            return { group, control };
        });
        const clear = obsoleteOnly => {
            const groups = obsoleteOnly ? data.groups.filter(group => group.obsolete) : choices.filter(item => item.control.checked).map(item => item.group);
            if (!groups.length) { this.report('没有符合条件的缓存。'); return; }
            target.querySelector('.cla-resource-confirm')?.remove();
            const box = element('section', null, 'cla-resource-confirm');
            const count = groups.reduce((sum, item) => sum + item.count, 0);
            const known = groups.reduce((sum, item) => sum + item.size, 0);
            box.append(heading('确认清理浏览器缓存'),
                note(`${count} 项 · 已知响应长度 ${size(known)}。仍在使用的静态资源会在后续访问时重新下载。`),
                toolbar(button('确认清理', () => this.run(async (signal, current) => {
                    this.client.checkIdle();
                    const result = await clearResourceCacheSelection(this.options.cacheController, groups, signal, { obsoleteOnly });
                    if (!current()) return;
                    const fresh = await inspectResourceCaches(this.options.cacheController, signal);
                    if (!current()) return;
                    this.renderBrowserCache(target, fresh);
                    this.renderResults(result, true, target);
                }, { writing: true })), button('取消', () => box.remove())));
            target.append(box);
        };
        target.append(rows, toolbar(button('清理选中缓存', () => clear(false)), button('清理失效版本', () => clear(true))));
    }
}
