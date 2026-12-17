import { isIosFamily } from '../utils/device-profile.js';

const TITLE = 'CloudMoon · 云月';
const BODY = '当前回复已生成，点击返回酒馆。';
const WORKER_URL = new URL('../dist/notification-worker.js', import.meta.url).href;

export class GenerationNotification {
    constructor({ windowRef = globalThis, workerUrl = WORKER_URL, ownsWorker = () => false } = {}) {
        this.ownsWorker = ownsWorker;
        this.w = windowRef; this.workerUrl = workerUrl;
        this.tag = `cloudmoon-generation-${Math.random().toString(36).slice(2)}`;
        this.epoch = 0; this.enabled = false;
        this.cancellations = new Set();
        this.sequence = 0;
        this.persistentWorkers = new Map();
    }
    environment() {
        const w = this.w, nav = w.navigator;
        const ios = isIosFamily(nav ?? {});
        if (!w.isSecureContext) return '需要 HTTPS 或 localhost 安全上下文。';
        if (ios && !(nav?.standalone || w.matchMedia?.('(display-mode: standalone)')?.matches)) {
            return 'iPhone／iPad 需 iOS／iPadOS 16.4 或更新版本，并添加到主屏幕作为 Web App 打开；普通标签页不支持。';
        }
        if (this.mobile && !nav?.serviceWorker) return '手机通知需要可用的 Service Worker。';
        return '';
    }
    get mobile() {
        return isIosFamily(this.w.navigator ?? {}) || /Android|Mobile/i.test(this.w.navigator?.userAgent ?? '');
    }
    status() {
        const detail = this.environment();
        if (detail) return { state: 'environment', label: '当前环境不满足条件', detail };
        const Notification = this.w.Notification;
        if (!Notification || typeof Notification.requestPermission !== 'function') {
            return { state: 'unsupported', label: '浏览器不支持', detail: '此浏览器未提供系统通知 API。' };
        }
        const permission = Notification.permission;
        if (permission === 'denied') return { state: 'denied', label: '已拒绝', detail: '请在浏览器站点设置中允许通知，再返回此页面。' };
        const state = permission === 'granted' ? 'granted' : 'default';
        return { state, label: state === 'granted' ? '已允许' : '尚未授权', detail: this.error || '' };
    }
    // Called only by the explicit permission button, before any await.
    async requestPermission() {
        if (this.status().state !== 'default') return this.status();
        try { await this.w.Notification.requestPermission(); this.error = ''; }
        catch { this.error = '浏览器未能请求权限，请检查站点设置或系统通知设置。'; }
        return this.status();
    }
    setEnabled(enabled) {
        if (enabled === this.enabled) return;
        this.stop(); this.enabled = enabled;
    }
    background() {
        return this.w.document.hidden || this.w.document.hasFocus?.() === false;
    }
    current(epoch, test) { return epoch === this.epoch && this.enabled && (test || this.background()); }

    async registration(epoch) {
        if (this.registrationCache?.active && (this.ownsWorker(this.registrationCache, this.w.location.href)
            || this.registrationCache.active.scriptURL === this.workerUrl)) return this.registrationCache;
        this.registrationCache = null;
        const sw = this.w.navigator?.serviceWorker;
        if (!sw) return null;
        const registrations = await sw.getRegistrations();
        if (epoch !== this.epoch || !this.enabled) return null;
        const rootScope = new URL('/', this.w.location.href).href;
        const own = registrations.find(item => item.scope === rootScope && this.ownsWorker(item, this.w.location.href) && item.active);
        // An older cache worker has no click handler. A bounded capability
        // message avoids assuming that equal version strings imply new code.
        if (own && await this.supportsClick(own.active, epoch)) return this.registrationCache = own;
        if (epoch !== this.epoch || !this.enabled) return null;
        const url = new URL(this.workerUrl), scope = new URL('./cloudmoon-notifications/', url).href;
        if (url.origin !== this.w.location.origin) throw new Error('通知 Worker 必须与酒馆同源。');
        const existing = registrations.find(item => item.scope === scope);
        if (existing && ![existing.active, existing.waiting, existing.installing].filter(Boolean)
            .every(worker => worker.scriptURL === url.href)) throw new Error('通知独立作用域已有其他 Worker，未覆盖。');
        // This child scope never controls the SillyTavern page or a root SW.
        const registration = existing ?? await sw.register(url.href, { scope, type: 'module', updateViaCache: 'none' });
        if (epoch !== this.epoch || !this.enabled) return null;
        if (!registration.active) await this.waitForActivation(registration, epoch);
        return registration.active ? (this.registrationCache = registration) : null;
    }
    supportsClick(worker, epoch, push = false) {
        if (!this.w.MessageChannel) return Promise.resolve(false);
        return new Promise(resolve => {
            const channel = new this.w.MessageChannel();
            let timer;
            const finish = value => {
                this.w.clearTimeout(timer); channel.port1.close(); channel.port2.close();
                this.cancellations.delete(cancel); resolve(value && epoch === this.epoch);
            };
            const cancel = () => finish(false);
            this.cancellations.add(cancel);
            channel.port1.onmessage = event => finish(event.data?.cloudmoonNotifications === true && (!push || event.data.cloudmoonPush === 1));
            timer = this.w.setTimeout(cancel, 800);
            try { worker.postMessage({ type: 'CLOUDMOON_NOTIFICATION_CAPABILITY' }, [channel.port2]); }
            catch { cancel(); }
        });
    }
    waitForActivation(registration, epoch) {
        const worker = registration.installing || registration.waiting;
        if (!worker) return Promise.resolve();
        return new Promise(resolve => {
            let timer;
            const finish = () => {
                this.w.clearTimeout(timer); worker.removeEventListener('statechange', changed);
                this.cancellations.delete(finish); resolve();
            };
            const changed = () => {
                if (epoch !== this.epoch || worker.state === 'activated' || worker.state === 'redundant') finish();
            };
            this.cancellations.add(finish);
            worker.addEventListener('statechange', changed);
            timer = this.w.setTimeout(finish, 8000); changed();
        });
    }
    async show({ test = false, isValid = () => true } = {}) {
        const epoch = this.epoch;
        if (!this.enabled) return { ok: false, detail: '请先开启「生成完成系统通知」。' };
        const status = this.status();
        if (status.state !== 'granted') return { ok: false, detail: `${status.label}。${status.detail}` };
        if (!(this.current(epoch, test) && isValid())) return { ok: false, detail: '生成完成通知仅在页面处于后台或窗口失焦时发送。' };
        const url = new URL(this.w.location.href);
        // No role name, message text, query parameters or fragment in payload.
        const options = { body: BODY, tag: `${this.tag}-${epoch}-${++this.sequence}`, silent: true,
            data: { cloudmoon: true, url: url.origin + url.pathname } };
        try {
            if (!this.mobile) {
                try {
                    this.closeDesktop();
                    const result = await this.showDesktop(options, () => this.current(epoch, test) && isValid());
                    // A timeout is ambiguous. Only a confirmed error permits another display attempt.
                    if (!result.displayFailed || !this.w.navigator?.serviceWorker) return result;
                } catch { /* Some browsers require persistent SW notifications. */ }
                if (!this.current(epoch, test) || !isValid() || this.status().state !== 'granted') {
                    return { ok: false, detail: '通知已取消。' };
                }
            }
            if (!this.registrationPromise) {
                const pending = this.registration(epoch).finally(() => {
                    if (this.registrationPromise === pending) this.registrationPromise = null;
                });
                this.registrationPromise = pending;
            }
            const registration = await this.registrationPromise;
            if (!(this.current(epoch, test) && isValid())) return { ok: false, detail: '通知已取消。' };
            if (!registration || typeof registration.showNotification !== 'function') throw new Error('当前环境无法启用系统通知 Worker，请检查浏览器支持、CSP 和站点设置。');
            await registration.showNotification(TITLE, options);
            if (!(this.current(epoch, test) && isValid())) { await this.closePersistent(registration, { tag: options.tag }); return { ok: false, detail: '通知已取消。' }; }
            this.persistentWorkers.set(registration.scope, registration);
            this.error = ''; return { ok: true };
        } catch (error) {
            if (epoch !== this.epoch) return { ok: false, detail: '通知已取消。' };
            this.error = `系统通知未发送：${error.message || String(error)}`;
            return { ok: false, detail: this.error };
        }
    }
    showDesktop(options, isCurrent) {
        const notification = this.desktop = new this.w.Notification(TITLE, options);
        return new Promise(resolve => {
            let timer;
            const finish = result => {
                this.w.clearTimeout(timer); this.cancellations.delete(cancel);
                notification.onshow = notification.onerror = null;
                if (this.desktopPending === cancel) this.desktopPending = null;
                resolve(result);
            };
            const cancel = () => finish({ ok: false, detail: '通知已取消。' });
            this.desktopPending = cancel; this.cancellations.add(cancel);
            notification.onclick = () => { this.w.focus(); this.closeDesktop(); };
            notification.onclose = () => { if (this.desktop === notification) this.closeDesktop(); };
            notification.onshow = () => {
                if (!isCurrent()) { this.closeDesktop(); return; }
                this.error = ''; finish({ ok: true });
            };
            notification.onerror = () => {
                this.error = '系统通知未显示，请检查浏览器和系统通知设置。';
                finish({ ok: false, displayFailed: true, detail: this.error }); this.closeDesktop();
            };
            timer = this.w.setTimeout(() => {
                this.error = '浏览器未确认通知显示，请检查系统通知设置。';
                finish({ ok: false, detail: this.error }); this.closeDesktop();
            }, 5000);
            this.desktopTimer = this.w.setTimeout(() => this.closeDesktop(), 60000);
        });
    }
    closeDesktop() {
        this.w.clearTimeout(this.desktopTimer); this.desktopTimer = null;
        this.desktopPending?.(); this.desktopPending = null;
        const notification = this.desktop; this.desktop = null;
        if (notification) { notification.onclick = notification.onclose = notification.onshow = notification.onerror = null; notification.close(); }
    }
    async closePersistent(registration, { tag, prefix }) {
        try {
            for (const item of await registration.getNotifications(tag ? { tag } : {})) {
                if (tag ? item.tag === tag : item.tag?.startsWith(prefix)) item.close();
            }
        } catch { /* Worker may already be gone. Never touch another tab's tag. */ }
    }
    stop() {
        const prefix = `${this.tag}-${this.epoch}-`;
        this.enabled = false; this.epoch++;
        for (const cancel of [...this.cancellations]) cancel();
        this.registrationPromise = null; this.registrationCache = null;
        this.closeDesktop();
        for (const worker of this.persistentWorkers.values()) void this.closePersistent(worker, { prefix });
        this.persistentWorkers.clear();
    }
}
