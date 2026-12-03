import { ExportDownloads } from './export-download.js';
import { EXPORT_WORKER_SOURCE } from './export-worker-source.js';

const cancelled = () => new DOMException('已取消导出；原生数据和编辑内容保持原样', 'AbortError');

// Bounded, allocation-light sizing at the explicit export click only. Never
// stringify merely to decide whether a worker would help.
export function needsExportWorker(data) {
    let bytes = 0, nodes = 0;
    const pending = [data];
    while (pending.length) {
        const value = pending.pop();
        if (typeof value === 'string') bytes += value.length * 2;
        else if (value && typeof value === 'object') {
            for (const key in value) if (Object.hasOwn(value, key)) {
                // Complex but small objects must not pay worker startup just
                // for having many keys. If bounded sizing is inconclusive,
                // keep the lightweight native serialization path.
                if (++nodes >= 4096) return false;
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!descriptor || descriptor.get || descriptor.set) return false;
                pending.push(descriptor.value);
            }
        }
        if (bytes >= 1024 * 1024) return true;
    }
    return false;
}

export function serializeWorldInWorker(data, signal, w = globalThis) {
    return new Promise((resolve, reject) => {
        let worker, url;
        const finish = (error, blob) => {
            signal.removeEventListener('abort', abort);
            worker?.terminate();
            if (url) w.URL.revokeObjectURL(url);
            if (error) reject(error); else resolve(blob);
        };
        const abort = () => finish(cancelled());
        try {
            if (signal.aborted) throw cancelled();
            // Structured cloning drops custom prototypes/toJSON behavior.
            // Native editor JSON is plain data; extension-added serializers,
            // accessors, cycles or overly complex graphs must stay native.
            const pending = [data], seen = new WeakSet();
            let fields = 0;
            while (pending.length) {
                const value = pending.pop();
                if (value == null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)) continue;
                if (typeof value !== 'object' || seen.has(value)) throw new Error('需使用原生世界书导出');
                seen.add(value);
                const prototype = Object.getPrototypeOf(value);
                if ((prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) || 'toJSON' in value) throw new Error('需使用原生世界书导出');
                for (const key in value) if (Object.hasOwn(value, key)) {
                    const descriptor = Object.getOwnPropertyDescriptor(value, key);
                    if (++fields > 50000 || !descriptor || descriptor.get || descriptor.set) throw new Error('需使用原生世界书导出');
                    pending.push(descriptor.value);
                }
            }
            url = w.URL.createObjectURL(new w.Blob([EXPORT_WORKER_SOURCE], { type: 'text/javascript' }));
            worker = new w.Worker(url);
            signal.addEventListener('abort', abort, { once: true });
            worker.onmessage = event => {
                const blob = event.data?.blob;
                if (!(blob instanceof w.Blob)) finish(new Error('Worker 无法导出世界书'));
                else finish(null, blob);
            };
            worker.onerror = event => { event.preventDefault?.(); finish(new Error('Worker 不可用')); };
            worker.onmessageerror = () => finish(new Error('Worker 数据传输失败'));
            // One structured clone captures all pages/hidden entries at this
            // instant. Do not pre-clone, stringify or send text back to the UI.
            worker.postMessage(data);
        } catch (error) { finish(error); }
    });
}

export class ExportOptimizer {
    constructor({ scriptApi, getRequestHeaders, windowRef = globalThis, downloads,
        loadWorldApi = () => import('../../../../world-info.js'),
        loadPopup = () => import('../../../../popup.js') }) {
        Object.assign(this, { scriptApi, getRequestHeaders, w: windowRef, loadWorldApi, loadPopup });
        this.downloads = downloads ?? new ExportDownloads({ documentRef: windowRef.document, urlApi: windowRef.URL });
        this.generation = 0;
    }
    start() { this.active = true; }
    selectedAvatar() {
        if (this.scriptApi.menu_type === 'create') return null;
        return this.scriptApi.characters?.[this.scriptApi.this_chid]?.avatar ?? null;
    }
    note(text) { if (this.status) this.status.textContent = text; }
    setBusy(value) { for (const button of this.buttons ?? []) button.disabled = value; }
    async run(kind, identity, operation) {
        if (!this.active || this.job) return false;
        if (!this.downloads.available) { this.note('下载链接正在保留中，稍等一分钟再导出哦。'); return false; }
        const abort = new AbortController();
        const job = this.job = { abort };
        const invalidate = () => abort.abort();
        const source = this.scriptApi.eventSource;
        const events = [...new Set([this.scriptApi.event_types?.CHARACTER_EDITOR_OPENED, this.scriptApi.event_types?.CHAT_CHANGED].filter(Boolean))];
        const form = this.w.document?.getElementById('form_create');
        const select = this.w.document?.getElementById('world_editor_select');
        if (kind === 'character') {
            if (source?.on && source?.removeListener) for (const event of events) source.on(event, invalidate);
            form?.addEventListener('input', invalidate);
            form?.addEventListener('change', invalidate);
        } else select?.addEventListener('change', invalidate);
        const timer = this.w.setTimeout(invalidate, 30000);
        const check = () => {
            if (!this.active || this.job !== job || abort.signal.aborted || !identity()) throw cancelled();
        };
        this.setBusy(true); this.note('正在准备文件，先不要切换或编辑哦…');
        try {
            check();
            await operation(abort.signal, check);
            check();
            return true;
        } catch (error) {
            this.note(error.name === 'AbortError' ? error.message : `导出未完成：${error.message}。可以使用酒馆原生导出。`);
            return false;
        } finally {
            this.w.clearTimeout(timer);
            if (kind === 'character') {
                if (source?.removeListener) for (const event of events) source.removeListener(event, invalidate);
                form?.removeEventListener('input', invalidate);
                form?.removeEventListener('change', invalidate);
            } else select?.removeEventListener('change', invalidate);
            if (this.job === job) this.job = null;
            this.setBusy(false);
        }
    }
    async exportCharacter(format) {
        if (!['png', 'json'].includes(format)) return false;
        const avatar = this.selectedAvatar();
        if (typeof avatar !== 'string' || !avatar) { this.note('请先选中一个已有角色。'); return false; }
        return this.run('character', () => this.selectedAvatar() === avatar, async (signal, check) => {
            // Explicit SAVED-version action. Native export is never replaced:
            // no public dirty/save-queue contract exists in stock SillyTavern.
            const response = await this.w.fetch('/api/characters/export', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
                headers: { ...this.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ format, avatar_url: avatar }),
            });
            check();
            if (!response.ok) throw new Error(`原生角色导出接口返回 ${response.status}`);
            const blob = await response.blob();
            check();
            this.downloads.offer(blob, avatar.replace(/\.png$/i, '') + '.' + format, this.links);
            this.note('已准备服务器已保存版本。未保存或正在保存的修改不包含在内；手机可点下方链接下载。');
        });
    }
    currentWorld(snapshot) {
        const select = this.w.document?.getElementById('world_editor_select');
        let latest;
        try { latest = this.worldApi?.getCloudMoonWorldInfoEditor?.(); } catch { return false; }
        return snapshot?.schema === 1 && typeof snapshot.name === 'string' && snapshot.name.length > 0
            && snapshot.data?.entries && typeof snapshot.data.entries === 'object'
            && latest?.data === snapshot.data && latest?.name === snapshot.name
            && select?.value !== '' && this.worldApi?.world_names?.[select?.value] === snapshot.name;
    }
    nativeWorld() {
        const button = this.w.document?.getElementById('world_popup_export');
        if (!button || button.disabled) { this.note('请先打开世界书编辑器，再使用原生导出。'); return false; }
        button.click();
        this.note('已使用酒馆原生世界书导出，包含编辑器当前完整数据。');
        return true;
    }
    async exportWorld() {
        if (!this.active || this.job) return false;
        // Do not substitute worldInfoCache/loadWorldInfo or visible DOM rows:
        // they cannot prove identity with the native export closure's data.
        let snapshot;
        try { snapshot = this.worldApi?.getCloudMoonWorldInfoEditor?.(); } catch { /* native fallback */ }
        if (!this.currentWorld(snapshot)) return this.nativeWorld();
        return this.run('world', () => this.currentWorld(snapshot), async (signal, check) => {
            let blob;
            if (needsExportWorker(snapshot.data)) {
                try { blob = await serializeWorldInWorker(snapshot.data, signal, this.w); }
                catch (error) {
                    check();
                    // CSP, unavailable Worker or clone failure: let the original
                    // closure export its latest data; do not replay an old copy.
                    this.nativeWorld();
                    return;
                }
            } else blob = new this.w.Blob([JSON.stringify(snapshot.data)], { type: 'application/json' });
            check();
            this.downloads.offer(blob, snapshot.name + '.json', this.links);
            this.note('已准备当前世界书完整数据，包含未落盘修改、隐藏条目和全部分页。');
        });
    }
    async open() {
        if (!this.active || this.opening || this.popup) return;
        const generation = this.generation;
        this.opening = true;
        try {
            const [{ Popup, POPUP_TYPE }, worldApi] = await Promise.all([this.loadPopup(), this.loadWorldApi().catch(() => null)]);
            if (!this.active || generation !== this.generation) return;
            this.worldApi = worldApi;
            const body = this.w.document.createElement('section');
            body.style.textAlign = 'start'; body.dataset.cloudmoonExport = '';
            const add = (tag, text) => { const element = this.w.document.createElement(tag); element.textContent = text; body.append(element); return element; };
            add('h3', 'CloudMoon · 云月 · 加速 · 快速导出');
            add('p', '角色卡：仅导出服务器已保存版本，不包含未保存或正在保存的修改。请先保存并等待完成；需要带上当前修改时，用酒馆原生导出。');
            add('p', `打开窗口时选中的角色：${this.selectedAvatar() ?? '未选择'}。点击导出时会重新确认当前角色，处理中切换或编辑会取消。`);
            this.buttons = [];
            const actions = add('div', ''); actions.className = 'cla-export-actions';
            const button = (label, callback, accessibleLabel = label) => {
                const element = this.w.document.createElement('button'); element.textContent = label;
                element.setAttribute('aria-label', accessibleLabel);
                element.type = 'button'; element.className = 'menu_button cla-export-button'; actions.append(element);
                element.addEventListener('click', () => { void callback(); }); this.buttons.push(element);
            };
            button('导出 PNG', () => this.exportCharacter('png'), '导出已保存角色卡 · PNG');
            button('导出 JSON', () => this.exportCharacter('json'), '导出已保存角色卡 · JSON');
            const compatible = typeof worldApi?.getCloudMoonWorldInfoEditor === 'function';
            const worldNote = add('p', compatible ? '世界书：从当前编辑器读取完整数据，大文件按需使用 Worker。' : '此版本未提供安全的世界书编辑器数据入口，继续使用原生导出。');
            actions.append(worldNote);
            button(compatible ? '导出当前完整世界书' : '使用原生世界书导出', () => this.exportWorld());
            this.status = add('p', '准备好后，点上面的按钮就好。'); this.status.setAttribute('role', 'status');
            this.links = add('div', '');
            const popup = this.popup = new Popup(body, POPUP_TYPE.TEXT, '', { okButton: '关闭', wide: false, leftAlign: true, allowVerticalScrolling: true });
            popup.dlg.classList.add('cla-export-popup');
            void popup.show().finally(() => {
                this.job?.abort.abort();
                if (this.popup === popup) {
                    this.popup = this.status = this.links = null; this.buttons = [];
                    this.downloads.detach();
                }
            });
        } finally { this.opening = false; }
    }
    stop() {
        this.active = false; this.generation++;
        this.job?.abort.abort();
        void this.popup?.completeCancelled();
        this.downloads.detach();
        this.worldApi = null;
    }
}
