import styles from '../resource.css';
import { ResourceClient, backupUrl, entryKey, resourceFileUrl } from '../modules/resource-client.js';
import { inspectResourceCaches, clearResourceCacheSelection } from '../modules/resource-cache.js';
import { mountResourceDiagnostics } from './resource-diagnostics.js';
import { button, check, date, element, icon, note, number, pairs, size, toolbar } from './resource-elements.js';
import { ResourceDetails } from './resource-details.js';
import { prepareNativeDelete, prepareNativeEdit } from '../modules/resource-native.js';
import { copyDiagnosticText } from '../modules/interaction-diagnostics.js';

const TABS = [['overview', '存储概览'], ['files', '文件管理'], ['cache', '缓存清理'], ['memory', '内存诊断']];
const CATEGORIES = {
    cache: '缓存', chats: '聊天', characters: '角色卡', images: '图片', worlds: '世界书', presets: '预设',
    config: '配置', regex: '正则', vectors: '向量', backups: '备份', plugins: '扩展', other: '其他',
};
const RISKS = { safe: '可安全清理', rebuild: '可重建缓存', backup: '用户数据 · 历史备份',
    'user-image': '用户数据 · 上传图片', 'archived-chat': '用户数据 · 压缩聊天', native: '用户数据 · 可管理', vector: '可重建向量索引', user: '用户数据', protected: '受保护', unknown: '未知用途 · 只读' };
const UNAVAILABLE = '当前环境不支持';
const CAN_DELETE = new Set(['safe', 'rebuild', 'backup', 'user-image']);
const CATEGORY_COLORS = ['var(--SmartThemeQuoteColor)', 'var(--SmartThemeEmColor)', 'var(--SmartThemeBodyColor)'];

function select(label, options) {
    const control = element('select', null, 'text_pole');
    control.setAttribute('aria-label', label);
    for (const [value, name] of options) {
        const option = element('option', name);
        option.value = value;
        control.append(option);
    }
    return control;
}
function heading(title) { return element('h3', title); }

export class ResourcePanel {
    constructor(options) {
        this.options = options;
        this.client = options.client ?? new ResourceClient(options);
        this.fileState = { root: 'user', path: '', page: 0, q: '', sort: 'name', direction: 'asc', min: '', category: '' };
        this.selectedFile = null;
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
        titleText.append(element('h2', '存储与资源管理'), element('small', '你的酒馆资源，集中管理'));
        title.append(icon('storage'), titleText);
        const close = button('关闭', () => this.close());
        close.prepend(icon('close'));
        top.append(title, this.restore, close);
        this.tabs = new Map(TABS.map(([id, label]) => {
            const control = button(label, () => this.choose(id));
            control.prepend(icon(({ overview: 'storage', files: 'folder', cache: 'cache', memory: 'memory' })[id]));
            return [id, control];
        }));
        const nav = toolbar(...this.tabs.values());
        nav.classList.add('cla-resource-tabs', 'cla-tabs');
        nav.setAttribute('aria-label', '资源管理功能');
        this.status = element('p', '', 'cla-resource-status');
        this.status.setAttribute('role', 'status');
        this.main = element('section', null, 'cla-resource-content');
        view.append(top, nav, this.status, this.main);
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
        this.selectedFile = null;
        this.anchors.clear();
        this.overview = this.system = this.roots = this.directoryRows = this.fileSummary = null;
    }

    stopTab() {
        if (this.tab === 'files' && this.fileRows) this.rememberScroll();
        this.work?.abort();
        this.work = null;
        this.tabController?.abort();
        this.discardPlan();
        this.tabCleanup?.();
        this.tabCleanup = null;
        this.details = null;
        this.fileRows = this.fileCrumbs = this.fileCount = this.fileTitle = this.fileActions = this.filePaging = this.fileControls = this.fileSummary = null;
        this.renderedFolder = this.pendingAnchor = null;
    }

    discardPlan() {
        if (!this.pendingPlan) return;
        const plan = this.pendingPlan;
        this.pendingPlan = null;
        void this.client.request('/preview/cancel', { body: { plan }, keepalive: true }).catch(() => {});
    }

    removeConfirmation() {
        this.main?.querySelector('.cla-resource-confirm')?.remove();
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
        this.main.scrollTop = 0;
        this.report('');
        if (id === 'overview') this.mountOverview();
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
        output.replaceChildren();
        const strip = element('div', null, 'cla-resource-storage-strip');
        this.renderStorageSummary(strip);
        output.append(strip);
        const result = this.overview;
        if (result) {
            const summary = element('div', null, 'cla-resource-overview-grid');
            const storage = element('section'), breakdown = element('section');
            storage.append(heading('目录占用'),
                note(`扫描时间 ${date(result.at)}${result.partial || !result.done ? ' · 部分结果' : ''} · 跳过 ${number(result.skipped)} 项。容量按普通文件统计。`),
                pairs(Object.entries(result.totals).map(([id, value]) => [this.rootName(id), `${size(value.size)} 逻辑大小 · ${size(value.allocated)} 分配块`])),
                pairs([['可安全清理估计', `${number(result.safe.files)} 项 · ${size(result.safe.size)} 逻辑大小`]]));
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
            for (const [title, entries, directories] of [['大文件', result.files, false], ['大目录', result.directories, true]]) {
                const details = element('details', null, 'cla-advanced');
                details.append(element('summary', title));
                const list = element('div', null, 'cla-resource-rank');
                for (const item of entries) {
                    const control = button(`${item.displayName ? item.displayName + ' · ' : ''}${this.rootName(item.root)}/${item.path} · ${size(item.size)}`, () => {
                        this.fileState = { ...this.fileState, root: item.root,
                            path: directories ? item.path : item.path.split('/').slice(0, -1).join('/'),
                            q: directories ? '' : item.path.split('/').at(-1), min: '', category: '', page: 0 };
                        this.choose('files');
                    });
                    list.append(control);
                }
                details.append(list);
                output.append(details);
            }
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

    renderStorageSummary(target) {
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
        const scan = button(result ? '更新统计' : '扫描存储', () => this.scanStorage(() => this.renderStorageSummary(target)));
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
        const nav = this.fileControls.collections;
        nav.replaceChildren();
        nav.setAttribute('aria-label', '资源分类');
        const all = button('全部文件', () => this.showFolder('', this.fileState.root));
        all.prepend(icon('folder'));
        all.setAttribute('aria-current', String(!this.fileState.path));
        nav.append(all);
        const directories = this.directoryRows?.get(this.fileState.root) ?? [];
        const open = path => {
            this.fileState.category = this.fileState.min = '';
            this.fileControls.category.value = this.fileControls.minimum.value = '';
            this.showFolder(path, this.fileState.root);
        };
        for (const key of ['characters', 'worlds', 'presets', 'chats', 'vectors', 'images', 'backups']) {
            let entries = directories.filter(item => item.directory && item.category === key);
            const collection = this.fileState.root === 'user' && access.collections?.[key];
            if (collection && !entries.some(item => item.path === collection)) entries = [{ path: collection, name: CATEGORIES[key] }, ...entries];
            const group = element('div', null, 'cla-resource-nav-group');
            const current = entries.some(item => this.fileState.path === item.path || this.fileState.path.startsWith(item.path + '/'));
            const control = button(CATEGORIES[key], () => open(entries[0].path));
            control.prepend(icon(key));
            control.disabled = !entries.length;
            control.setAttribute('aria-current', String(current));
            if (!entries.length) control.title = '当前目录范围未提供此分类';
            group.append(control);
            if (entries.length > 1) {
                const more = element('details');
                more.append(element('summary', '选择目录'));
                for (const entry of entries) more.append(button(entry.name, () => open(entry.path)));
                group.append(more);
            }
            nav.append(group);
        }
    }

    mountFiles() {
        const state = this.fileState;
        const roots = select('目录范围', []);
        const query = element('input', null, 'text_pole');
        query.type = 'search';
        query.placeholder = '搜索当前目录';
        query.setAttribute('aria-label', query.placeholder);
        query.value = state.q;
        const sort = select('排序', [['name', '名称'], ['size', '大小'], ['time', '修改时间']]);
        sort.value = state.sort;
        const order = select('排序方向', [['asc', '升序'], ['desc', '降序']]);
        order.value = state.direction;
        const minimum = select('文件大小筛选', [['', '全部大小'], ['10', '> 10 MiB'], ['100', '> 100 MiB'], ['1024', '> 1 GiB']]);
        minimum.value = state.min;
        const category = select('文件类型', [['', '全部类型'], ...Object.entries(CATEGORIES)]);
        category.value = state.category;
        const reload = () => this.loadFiles(roots);
        const change = (key, value) => { this.fileState[key] = value; this.fileState.page = 0; void reload(); };
        let searchTimer;
        query.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => change('q', query.value), 220);
        });
        this.tabController.signal.addEventListener('abort', () => clearTimeout(searchTimer), { once: true });
        for (const [control, key] of [[sort, 'sort'], [order, 'direction'], [minimum, 'min'], [category, 'category']]) {
            control.addEventListener('change', () => change(key, control.value));
        }
        roots.addEventListener('change', () => {
            this.rememberScroll();
            this.fileState.path = '';
            this.renderedFolder = null;
            this.fileRows.replaceChildren();
            change('root', roots.value);
        });
        this.fileCrumbs = toolbar();
        this.fileCrumbs.classList.add('cla-resource-crumbs');
        this.fileCount = element('p', '', 'cla-resource-note');
        this.fileRows = element('div', null, 'cla-resource-file-list');
        this.fileActions = toolbar();
        this.filePaging = toolbar();
        const detailHost = element('div', null, 'cla-resource-inline-detail');
        detailHost.id = 'cla-resource-inline-detail';
        this.details = new ResourceDetails(this, detailHost);
        const collections = element('aside', null, 'cla-resource-sidebar');
        const workspace = element('div', null, 'cla-resource-workspace');
        const files = element('section', null, 'cla-resource-browser');
        this.fileTitle = element('h3', '文件目录');
        const heading = element('header', null, 'cla-resource-browser-heading');
        heading.append(this.fileTitle, this.fileCount);
        const filters = toolbar(roots, query, sort, order, minimum, category, button('刷新', reload));
        filters.classList.add('cla-resource-filters');
        files.append(this.fileCrumbs, heading, filters, this.fileActions, this.fileRows, this.filePaging);
        workspace.append(collections, files);
        this.fileSummary = element('div', null, 'cla-resource-storage-strip');
        this.renderStorageSummary(this.fileSummary);
        this.main.append(this.fileSummary, workspace);
        this.fileControls = { roots, query, collections, category, minimum };
        void reload();
    }

    rememberScroll() {
        const key = this.renderedFolder;
        if (!key || !this.main) return;
        const scroller = this.main;
        this.anchors.set(key, this.pendingAnchor ?? this.captureAnchor(scroller));
        if (this.anchors.size > 32) this.anchors.delete(this.anchors.keys().next().value);
    }

    captureAnchor(scroller) {
        const top = scroller.getBoundingClientRect().top;
        const row = Array.from(this.fileRows.children).find(item => item.dataset.path && item.getBoundingClientRect().bottom >= top);
        return { scroll: scroller.scrollTop, key: row?.dataset.path, offset: row?.getBoundingClientRect().top - top };
    }

    browseCollection(kind) {
        void this.run(async (signal, current) => {
            const access = await this.getAccess(signal);
            if (!current()) return;
            if (!access.relations || !access.collections?.[kind]) throw new Error('关联管理需要 SillyTavern 1.18.0 或 1.19.0 及当前用户的数据目录');
            this.work = null;
            if (this.tab !== 'files') this.choose('files');
            this.showFolder(access.collections[kind], 'user');
        }, { replace: true });
    }

    showFolder(path, root = this.fileState.root) {
        this.rememberScroll();
        this.pendingAnchor = null;
        this.fileState.root = root;
        this.fileState.path = path;
        this.fileState.page = 0;
        this.fileState.q = '';
        if (this.fileControls) this.fileControls.query.value = '';
        void this.loadFiles(this.fileControls.roots);
    }

    loadFiles(roots, { keepDetails = false } = {}) {
        if (this.work?.writing) return;
        if (!keepDetails) this.details?.close();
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
            this.renderFileNavigation(access);
            this.rememberScroll();
            state.page = result.page;
            this.renderFileRows(result, folderKey);
            this.report('');
        }, { replace: true });
    }

    selectable(item) {
        return !item.directory && (CAN_DELETE.has(item.risk) || this.relations && item.root === 'user'
            && (Boolean(item.native) || ['archived-chat', 'vector'].includes(item.risk)));
    }

    editControl(item, feedback) {
        if (!this.relations || item.root !== 'user' || !(item.edit || item.native)) return null;
        const action = item.edit ?? item.native;
        const label = action.kind === 'preset' ? '打开酒馆预设' : ['chat', 'group-chat'].includes(action.kind) ? '打开酒馆聊天' : '在酒馆编辑';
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

    renderFileRows(result, folderKey) {
        const state = this.fileState;
        const parts = state.path.split('/').filter(Boolean);
        this.fileCrumbs.replaceChildren(button(this.rootName(state.root), () => this.showFolder('')));
        for (const [index, part] of parts.entries()) this.fileCrumbs.append(element('span', '/'), button(part, () => this.showFolder(parts.slice(0, index + 1).join('/'))));
        if (parts.length) this.fileCrumbs.append(button('上一级', () => this.showFolder(parts.slice(0, -1).join('/'))));
        this.fileTitle.textContent = CATEGORIES[result.rows.find(item => !item.directory)?.category] ?? (state.path.split('/').at(-1) || '文件目录');
        this.fileCount.textContent = `${number(result.files)} 个文件 · ${number(result.folders)} 个子目录 · 匹配 ${number(result.total)} 项${result.partial ? ' · 部分结果' : ''}`;
        this.fileActions.replaceChildren(...(parts.length && ['user', 'character-cache'].includes(state.root) ? [button('预览目录内缓存清理', () => {
            void this.scanCleanup({ mode: 'deep', root: state.root, path: state.path }, this.fileRows, null);
        })] : []));
        const fragment = document.createDocumentFragment();
        for (const item of result.rows) {
            const row = element('article', null, 'cla-resource-file');
            row.dataset.path = item.path;
            const protection = item.protection || (!this.relations && item.native ? '此版本的服务端未开放关联管理' : '');
            const data = element('div', null, 'cla-resource-file-meta');
            const feedback = note('');
            feedback.setAttribute('role', 'status');
            feedback.hidden = true;
            const copy = button('复制路径', () => {
                void copyDiagnosticText(`${this.rootName(item.root)}/${item.path}`).then(() => this.report('相对路径已复制'), error => this.report(error.message));
            });
            copy.setAttribute('aria-label', '复制路径');
            copy.title = '复制路径';
            copy.classList.add('cla-resource-icon-button');
            copy.replaceChildren(icon('copy'));
            const actions = toolbar(copy);
            const character = item.category === 'characters' && item.name.endsWith('.png');
            const name = button(item.name, () => {
                if (item.directory) return this.showFolder(item.path, item.root);
                this.selectedFile = this.selectedFile === entryKey(item) ? null : entryKey(item);
                this.updateFileSelection();
            });
            name.classList.add('cla-resource-file-name');
            if (!item.directory) name.setAttribute('aria-pressed', String(this.selectedFile === entryKey(item)));
            row.classList.toggle('is-selected', !item.directory && this.selectedFile === entryKey(item));
            if (this.relations && item.root === 'user' && !item.directory
                && (character || item.category === 'worlds' && item.name.endsWith('.json')
                    || item.category === 'chats' && /\.jsonl(?:\.gz)?$/u.test(item.name))) {
                const open = () => {
                    if (this.details.bindRow(row, toggle)) this.details.open(item);
                };
                const toggle = button(character ? '展开角色' : '预览', open);
                toggle.setAttribute('aria-expanded', 'false');
                toggle.setAttribute('aria-controls', 'cla-resource-inline-detail');
                actions.prepend(toggle);
            }
            const edit = this.editControl(item, feedback);
            if (edit) {
                edit.title = edit.textContent;
                edit.setAttribute('aria-label', edit.textContent);
                edit.replaceChildren(icon('edit'), document.createTextNode('编辑'));
                actions.append(edit);
            }
            if (this.selectable(item)) {
                const remove = button(character ? '删除角色卡' : '删除', () => {
                    feedback.hidden = true;
                    this.confirmFiles([item], row, null, { feedback });
                });
                remove.title = remove.textContent;
                remove.setAttribute('aria-label', remove.textContent);
                remove.classList.add('cla-resource-icon-button', 'cla-resource-danger');
                remove.replaceChildren(icon('trash'));
                actions.append(remove);
            }
            data.append(name, element('small', `${item.directory ? '文件夹' : size(item.size)} · ${CATEGORIES[item.category]} · ${RISKS[item.risk]}`),
                element('small', date(item.modified)));
            if (!this.selectable(item) && protection && !item.directory) data.append(element('small', protection, 'cla-resource-access-note'));
            data.append(feedback);
            const thumbnail = element('div', null, 'cla-resource-file-thumbnail');
            thumbnail.append(icon(item.directory ? 'folder' : item.category));
            const avatar = character && item.root === 'user' && this.relations;
            const picture = !item.directory && item.root === 'user' && item.category === 'images'
                && /\.(?:png|jpe?g|webp|gif|bmp|avif|apng)$/iu.test(item.name);
            if (avatar || picture) {
                const image = element('img');
                image.alt = '';
                image.loading = 'lazy';
                image.decoding = 'async';
                image.src = avatar
                    ? typeof this.options.scriptApi?.getThumbnailUrl === 'function'
                        ? this.options.scriptApi.getThumbnailUrl('avatar', item.name) : resourceFileUrl('avatar', item)
                    : resourceFileUrl('image', item);
                thumbnail.classList.toggle('cla-resource-picture', picture);
                if (picture) {
                    const preview = () => this.details.image(item);
                    const open = button('查看图片', preview);
                    actions.prepend(open);
                    thumbnail.setAttribute('role', 'button');
                    thumbnail.setAttribute('aria-label', '查看图片 ' + item.name);
                    thumbnail.tabIndex = 0;
                    thumbnail.addEventListener('click', preview);
                    thumbnail.addEventListener('keydown', event => {
                        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); preview(); }
                    });
                }
                image.addEventListener('load', () => thumbnail.classList.add('has-image'), { once: true });
                image.addEventListener('error', () => {
                    image.remove();
                    thumbnail.title = '图片暂时无法读取，可刷新目录后重试';
                }, { once: true });
                thumbnail.append(image);
            }
            row.append(thumbnail, data, actions);
            fragment.append(row);
        }
        if (!result.rows.length) fragment.append(note('没有符合条件的文件或文件夹。'));
        this.fileRows.replaceChildren(fragment);
        this.details.restoreRow(this.fileRows);
        this.renderedFolder = folderKey;
        const anchor = this.pendingAnchor ?? this.anchors.get(folderKey);
        this.pendingAnchor = null;
        if (anchor) {
            const row = [...this.fileRows.children].find(item => item.dataset.path === anchor.key);
            this.main.scrollTop = row ? this.main.scrollTop + row.getBoundingClientRect().top - this.main.getBoundingClientRect().top - anchor.offset : anchor.scroll;
        } else this.main.scrollTop = 0;
        const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
        const page = delta => {
            this.anchors.delete(folderKey);
            this.renderedFolder = null;
            this.fileState.page = result.page + delta;
            void this.loadFiles(this.fileControls.roots);
        };
        const previous = button('上一页', () => page(-1));
        previous.disabled = result.page <= 0;
        const next = button('下一页', () => page(1));
        next.disabled = result.page + 1 >= pages;
        this.filePaging.replaceChildren(previous, element('span', `${result.page + 1} / ${pages}`), next);
        this.updateFileSelection();
    }

    updateFileSelection() {
        if (!this.fileRows) return;
        for (const row of this.fileRows.children) {
            if (!row.dataset.path) continue;
            const selected = this.selectedFile === entryKey({ root: this.fileState.root, path: row.dataset.path });
            row.classList.toggle('is-selected', selected);
            row.querySelector('.cla-resource-file-name[aria-pressed]')?.setAttribute('aria-pressed', String(selected));
        }
    }

    confirmFiles(entries, target, refresh, options) {
        const feedback = options?.feedback ?? (target === this.details?.host ? this.details.status : null);
        return this.run(async (signal, current) => {
            if (feedback) { feedback.hidden = false; feedback.textContent = '正在核对文件和删除范围…'; }
            this.client.checkIdle();
            const data = await this.client.request('/preview', {
                body: { entries: entries.map(({ root, path, stamp }) => ({ root, path, stamp })) }, signal,
            });
            if (!current()) return;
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
        this.discardPlan();
        this.pendingPlan = data.plan;
        const box = element('section', null, 'cla-resource-confirm');
        this.main.querySelector('.cla-resource-confirm')?.remove();
        const title = heading('确认删除所选文件');
        const totals = note('');
        const verify = check('确认永久删除所选用户数据');
        const verifyLabel = element('label', ' 我确认永久删除所选用户数据');
        verifyLabel.prepend(verify);
        const selected = new Map();
        const caches = new Map();
        const verifyVector = check('确认清理后需要重建向量索引');
        const vectorLabel = element('label', ' 我确认需要重建所选向量索引，期间相关检索可能不可用');
        vectorLabel.prepend(verifyVector);
        const feedback = note('');
        feedback.setAttribute('role', 'alert');
        feedback.hidden = true;
        const list = element('div', null, 'cla-resource-confirm-list');
        for (const [index, item] of data.entries.entries()) {
            const control = check(`删除 ${item.name}`, true);
            control.disabled = requiredCard && entryKey(item) === entryKey(requiredCard);
            const label = element('label');
            label.append(control, element('span', `${item.displayName ? item.displayName + ' · ' : ''}${this.rootName(item.root)}/${item.path} · ${size(item.size)} · ${RISKS[item.risk]}`));
            const row = element('div', null, 'cla-resource-confirm-row');
            row.append(label);
            if (item.impact) row.append(note(item.impact));
            if (item.cache) {
                const cacheControl = check(`同时清理 ${item.name} 的失效头像缩略图`);
                const cacheLabel = element('label', ` 同时清理失效头像缩略图 · ${size(item.cache.size)}`);
                cacheLabel.prepend(cacheControl);
                row.append(cacheLabel);
                caches.set(entryKey(item), { cache: item.cache, control: cacheControl });
                cacheControl.addEventListener('change', update);
            }
            if (manual) {
                const link = element('a', '下载备份', 'menu_button cla-resource-download');
                link.href = backupUrl(data.plan, index);
                link.download = item.name;
                row.append(link);
            }
            list.append(row);
            selected.set(entryKey(item), { item, control });
            control.addEventListener('change', update);
        }
        const files = () => [...selected.values()].filter(({ control }) => control.checked).map(({ item }) => item);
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
                const result = await this.client.deleteItems(data.plan, entries, {
                    confirmUserData: verify.checked, confirmVectors: verifyVector.checked, linkedCacheKeys, signal, prepareNative,
                    checkDirect: item => {
                        if (item.risk === 'archived-chat' && item.name.slice(0, -9) === this.options.getChatId?.()) {
                            throw new Error('请先切换当前聊天');
                        }
                    },
                });
                if (!current()) return;
                this.pendingPlan = null;
                box.remove();
                this.overview = null;
                if (manual || this.tab === 'files') this.selectedFile = null;
                if (this.tab === 'files') {
                    this.pendingAnchor = this.captureAnchor(this.main);
                    const tab = this.tabController;
                    this.work = null;
                    if (this.fileControls) await this.loadFiles(this.fileControls.roots, { keepDetails: Boolean(refresh) });
                    if (refresh && this.tabController === tab) await refresh();
                    if (this.tabController !== tab || !this.dialog) return;
                }
                if (this.tabController && !signal.aborted) this.renderResults(result, false);
            } finally { update(); }
        }, { writing: true, onError: error => { feedback.hidden = false; feedback.textContent = error.message; } }));
        function update() {
            const entries = files();
            const counted = [...entries];
            const chosen = new Set(entries.map(entryKey));
            for (const [key, { cache, control }] of caches) {
                control.disabled = !chosen.has(key);
                if (control.checked && !control.disabled) counted.push(cache);
            }
            const vectors = entries.some(item => item.risk === 'vector');
            vectorLabel.hidden = !vectors;
            const userData = entries.some(item => item.native || ['backup', 'user-image', 'archived-chat'].includes(item.risk));
            verifyLabel.hidden = !userData;
            deleteButton.disabled = !entries.length || userData && !verify.checked || vectors && !verifyVector.checked;
            const allocated = counted.every(item => item.allocated != null) ? counted.reduce((sum, item) => sum + item.allocated, 0) : null;
            totals.textContent = `选中 ${counted.length} 项 · 逻辑大小 ${size(counted.reduce((sum, item) => sum + item.size, 0))} · 分配块 ${size(allocated)}`;
        }
        verify.addEventListener('change', update);
        verifyVector.addEventListener('change', update);
        box.append(title, note(requiredCard ? '只处理此角色卡和勾选的聊天。可在下方核对分页关联和备份。'
            : data.entries.some(item => item.native || item.risk === 'archived-chat') ? '只处理勾选的文件。用户数据删除后需要从备份恢复。'
                : '可重建缓存下次访问可能重新生成。历史备份和上传图片删除后需要从备份恢复。'),
            list, totals, verifyLabel, vectorLabel, feedback, toolbar(deleteButton, button('取消', () => { box.remove(); this.discardPlan(); this.report('已取消删除'); })));
        update();
        if (target.classList.contains('cla-resource-file')) target.after(box);
        else target.before(box);
        box.scrollIntoView({ block: 'nearest' });
        this.report(data.progress?.partial ? '部分扫描结果。请核对本批文件。' : '请核对所选文件及影响。');
    }

    renderResults(result, browser, target = this.main) {
        const issue = result.issues[0]?.reason;
        this.report(`删除成功 ${result.success} · 失败 ${result.failed} · 跳过 ${result.skipped} · ${browser ? '已知响应长度' : '已删除逻辑大小'} ${size(result.size)}${issue ? ' · ' + issue : ''}`);
        const panel = element('div', null, 'cla-resource-clean-results');
        if (result.allocated !== undefined) panel.append(note(`已删除文件的分配块 ${size(result.allocated)}。`));
        for (const item of result.issues) panel.append(note(`${item.path} · ${item.reason}`));
        this.main.querySelector('.cla-resource-clean-results')?.remove();
        if (target === this.main && this.fileRows) this.fileRows.before(panel);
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
