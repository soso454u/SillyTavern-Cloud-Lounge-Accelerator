import styles from '../resource.css';
import { ResourceClient } from '../modules/resource-client.js';
import { mountResourceDiagnostics } from './resource-diagnostics.js';
import { button, element, icon, iconButton, toolbar } from './resource-elements.js';
import { mountPresetArchive } from './preset-archive.js';
import { mountOverview } from './resource-overview.js';
import { browseCollection, loadFiles, mountFiles } from './resource-files.js';
import { rememberScroll } from './resource-scroll.js';
import { releaseThumbnails } from './resource-thumbnails.js';
import { mountCache } from './resource-cache-panel.js';

const TABS = [['overview', '存储概览'], ['files', '文件管理'], ['cache', '缓存清理'], ['memory', '内存诊断']];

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
            const view = this.dialog;
            await this.setCompact(false);
            if (this.dialog !== view) return;
            if (collection && this.dialog) browseCollection(this, collection);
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
            this.cancelWork();
            this.report('酒馆开始生成，当前资源管理操作已停止。');
        };
        if (this.options.generationStarted) this.options.eventSource?.on(this.options.generationStarted, interrupt);
        this.removeGenerationListener = () => {
            if (this.options.generationStarted) this.options.eventSource?.removeListener(this.options.generationStarted, interrupt);
        };
        if (collection && this.dialog) browseCollection(this, collection);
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
        if (this.tab === 'files' && this.fileRows) rememberScroll(this);
        if (this.tab === 'overview' && this.main) {
            this.overviewScroll = this.main.scrollTop;
            this.openRankings = new Set([...this.main.querySelectorAll('.cla-resource-ranking[open]')].map(details => details.dataset.kind));
        }
        this.cancelWork();
        this.tabController?.abort();
        this.removeConfirmation();
        this.tabCleanup?.();
        this.tabCleanup = null;
        this.details?.destroy();
        this.details = null;
        this.selection.clear();
        this.selecting = false;
        this.fileWorkspace = this.fileScroll = this.fileBatch = this.fileResult = this.fileResultData = null;
        releaseThumbnails(this);
        this.fileRows = this.fileCrumbs = this.fileCount = this.fileTitle = this.fileActions = this.filePaging = this.fileControls = null;
        this.renderedFolder = this.pendingAnchor = null;
    }

    // Hand the slot to the next read after a successful write or navigation.
    finishWork(signal) {
        if (this.work?.signal === signal) this.work = null;
    }

    cancelWork() {
        this.work?.abort();
        this.work = null;
    }

    reloadFiles(options) {
        if (this.fileControls) return loadFiles(this, this.fileControls.roots, options);
    }

    cancelPlan(plan) {
        void this.client.request('/preview/cancel', { body: { plan }, keepalive: true })
            .catch(error => console.warn('[CloudMoon] 无法取消清理预览', error));
    }

    discardPlan() {
        if (!this.pendingPlan) return;
        const plan = this.pendingPlan;
        this.pendingPlan = null;
        this.cancelPlan(plan);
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
            mountOverview(this);
            this.main.scrollTop = this.overviewScroll ?? 0;
        }
        else if (id === 'presets') mountPresetArchive(this);
        else if (id === 'files') mountFiles(this);
        else if (id === 'cache') mountCache(this);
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
}
