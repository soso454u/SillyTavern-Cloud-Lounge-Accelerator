import { supportsPushRequest } from './push-protocol.js';

function applicationKey(text) {
    return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function matchesKey(sub, key) {
    const bytes = new Uint8Array(sub?.options?.applicationServerKey);
    return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function deviceId(sub) {
    if (!sub) return '';
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class WebPushDevice {
    constructor(notification, headers) {
        this.notification = notification;
        this.w = notification.w;
        this.headers = headers;
        this.listening = this.panelVisible = false;
        this.foreground = event => {
            if (event.type === 'pageshow' && !event.persisted) return;
            if (this.notifications && !this.w.document.hidden && this.server?.available) void this.refresh();
        };
    }
    listen(enabled) {
        this.notifications = enabled;
        this.syncListeners();
    }
    showPanel(visible) {
        if (visible === this.panelVisible) return;
        this.panelVisible = visible;
        this.syncListeners();
        if (visible) {
            this.render?.();
            if (this.notifications) void this.refresh();
        }
    }
    unmount() {
        this.showPanel(false);
        this.render = null;
    }
    syncListeners() {
        const active = Boolean(this.notifications || this.panelVisible);
        if (active === this.listening) return;
        this.listening = active;
        const method = active ? 'addEventListener' : 'removeEventListener';
        this.w.document[method]('visibilitychange', this.foreground);
        this.w[method]('pageshow', this.foreground);
        if (active) void this.refresh();
        else {
            this.readController?.abort();
            this.pending = this.readController = null;
            this.server = null;
            this.active = false;
        }
    }
    unsupported() {
        return this.notification.environment() || (!this.w.navigator?.serviceWorker || !this.w.PushManager
            || !this.w.MessageChannel ? '环境不支持 Web Push。' : '');
    }
    async api(action, body = {}, signal) {
        const response = await this.w.fetch('/api/plugins/cloud-lounge-accelerator/push/' + action, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: this.headers(), body: JSON.stringify(body),
            signal: signal ?? AbortSignal.timeout(45000),
        });
        const result = await response.json().catch(() => null);
        signal?.throwIfAborted();
        if (!response.ok || !result?.ok || result.protocol !== 1) {
            throw Error(result?.error || '请安装或更新 CloudMoon 服务端至 2.8.0。');
        }
        this.offset = result.now - Date.now();
        return result;
    }
    async registration(enable) {
        const note = this.notification, epoch = note.epoch, url = new URL(note.workerUrl);
        if (url.origin !== this.w.location.origin) throw Error('通知 Worker 必须与酒馆同源。');
        const scope = new URL('./cloudmoon-notifications/', url).href;
        const sw = this.w.navigator.serviceWorker;
        let reg = (await sw.getRegistrations()).find(item => item.scope === scope);
        if (reg && [reg.active, reg.waiting, reg.installing].some(worker => worker && worker.scriptURL !== url.href)) {
            throw Error('独立通知作用域已有其他 Worker，未覆盖。');
        }
        if (!enable) return reg;
        if (!reg) reg = await sw.register(url.href, { scope, type: 'module', updateViaCache: 'none' });
        else await reg.update();
        if (reg.installing || reg.waiting) await note.waitForActivation(reg, epoch);
        if (!reg.pushManager || !reg.active || !await note.supportsClick(reg.active, epoch, true)) {
            throw Error('通知 Worker 版本过旧或不支持推送，请更新后重新订阅。');
        }
        return reg;
    }
    refresh() {
        if (this.pending) return this.pending;
        const controller = this.readController = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException('推送状态读取超时', 'TimeoutError')), 45000);
        this.pending = this.read(controller.signal).finally(() => {
            clearTimeout(timer);
            if (this.readController === controller) this.pending = this.readController = null;
        });
        return this.pending;
    }
    async read(signal) {
        this.error = '';
        try {
            const server = await this.api('status', {}, signal);
            signal.throwIfAborted();
            const reg = !this.unsupported() && await this.registration(false);
            const sub = await reg?.pushManager?.getSubscription();
            const id = await deviceId(sub);
            const entry = server.devices.find(item => item.id === id);
            const active = Boolean(entry && server.available && this.notification.status().state === 'granted'
                && matchesKey(sub, applicationKey(server.publicKey)) && reg.active
                && await this.notification.supportsClick(reg.active, this.notification.epoch, true));
            signal.throwIfAborted();
            // Publish a consistent snapshot even when a generation starts during refresh.
            Object.assign(this, { server, id, active });
            if (sub && !this.active) this.error = '本机订阅失效、密钥已轮换或 Worker 过旧，请重新订阅。';
            if (entry?.failure) this.error = '上次推送失败，请测试或重新订阅。';
            if (reg && reg.getNotifications) {
                for (const note of await reg.getNotifications().catch(() => [])) {
                    if (signal.aborted) return;
                    if (note.data?.push && note.data.expires <= Date.now()) note.close();
                }
            }
        } catch (error) {
            if (signal.aborted && signal.reason?.name !== 'TimeoutError') return;
            this.server = null; this.active = false; this.error = error.message;
        }
        this.render?.();
    }
    mark(data, session) {
        if (!session || !this.notification.enabled || !this.server?.available || !this.server.devices.length
            || !supportsPushRequest(data) || !this.w.crypto?.randomUUID) return;
        // Never route a remote notification to an unverified local worker as
        // well as showing a local fallback for this same reply.
        if (!this.active && this.id && this.server.devices.some(device => device.id === this.id)) return;
        session.pushRequest ??= { id: this.w.crypto.randomUUID(), at: Date.now() + this.offset };
        data.cloudmoonGeneration = session.pushRequest;
        session.push = this.active && this.notification.status().state === 'granted';
    }
    async enable(enableNotifications) {
        const note = this.notification;
        const wasEnabled = note.enabled;
        if (this.unsupported()) throw Error(this.unsupported());
        if ((await note.requestPermission()).state !== 'granted') throw Error('请先允许系统通知。');
        if (!wasEnabled) await enableNotifications?.();
        if (!note.enabled) throw Error('推送启用已取消。');
        const epoch = note.epoch;
        const reg = await this.registration(true);
        const server = await this.api('status');
        if (!server.available) throw Error(server.error);
        const key = applicationKey(server.publicKey);
        let sub = await reg.pushManager.getSubscription();
        if (sub && !matchesKey(sub, key)) { await sub.unsubscribe(); sub = null; }
        if (epoch !== note.epoch || !note.enabled) throw Error('推送启用已取消。');
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (epoch !== note.epoch || !note.enabled) throw Error('推送启用已取消。');
        await this.api('subscribe', { publicKey: server.publicKey, subscription: sub.toJSON() });
    }
    async remove(id, all = false) {
        await this.api('remove', { id, all });
        if ((id === this.id || (all && this.server?.devices.some(item => item.id === this.id))) && !this.unsupported()) {
            this.active = false;
            const reg = await this.registration(false);
            const sub = await reg?.pushManager?.getSubscription();
            if (sub && await deviceId(sub) === this.id && !await sub.unsubscribe()) throw Error('服务端已注销，请检查浏览器订阅。');
        }
    }
    mount(controls, button, enableNotifications) {
        const permission = document.createElement('small');
        permission.className = 'cla-notification-status';
        permission.setAttribute('role', 'status');
        const authorize = button('授权系统通知', 'fa-solid fa-bell', async () => {
            await this.notification.requestPermission();
            if (this.listening) await this.refresh();
        }, 'cla-feature-action');
        controls.append(authorize, button('测试通知', 'fa-solid fa-paper-plane', async () => {
            const result = await this.notification.show({ test: true });
            this.render?.();
            if (!result.ok) this.w.toastr?.info?.(result.detail, 'CloudMoon · 云月 · 加速');
        }, 'cla-feature-action'), permission);
        const state = document.createElement('small'), devices = document.createElement('div');
        state.className = devices.className = 'cla-notification-status';
        state.setAttribute('role', 'status');
        const action = (label, fn) => button(label, '', async () => {
            if (this.busy) return;
            this.busy = true;
            try { await fn(); }
            finally { this.busy = false; await this.pending; if (this.listening) await this.refresh(); }
        }, 'cla-feature-action');
        const details = document.createElement('details'), summary = document.createElement('summary');
        summary.textContent = '管理设备';
        details.append(summary, devices, action('注销全部设备', () => {
            if (this.w.confirm(this.server?.shared ? '注销这间酒馆的所有共享推送设备？' : '注销当前酒馆账户的全部推送设备？')) return this.remove('', true);
        }));
        controls.append(state, action('启用本机后台推送', () => this.enable(enableNotifications)), action('测试后台推送', async () => {
            if (!this.notification.enabled || !this.active) throw Error('请先开启系统通知并订阅本机。');
            await this.api('test', { id: this.id });
            this.w.toastr?.info?.('推送服务已接受测试，请查看系统通知。');
        }), action('取消本机订阅', () => {
            if (!this.id) throw Error('本机未订阅。');
            return this.remove(this.id);
        }), details);
        this.render = () => {
            const status = this.notification.status();
            permission.textContent = `权限：${status.label}${status.detail ? ' · ' + status.detail : ''}`;
            authorize.disabled = status.state !== 'default';
            authorize.dataset.claDisabled = String(authorize.disabled);
            const server = this.server;
            const support = server?.available ? '服务端可用' : server || this.error ? '服务端未配置或不可用' : '正在检查服务端';
            state.textContent = [support, server?.shared && '单人共享 · 进入酒馆的人可管理全部订阅，所有已订阅设备都会收到提醒。', this.active ? '本机已订阅' : '本机未订阅', this.unsupported(), server?.error, this.error,
                'iPhone／iPad 需 16.4+，通过 HTTPS 添加到主屏幕后，在 Web App 内授权并成功订阅。'].filter(Boolean).join(' · ');
            devices.replaceChildren(...(server?.devices ?? []).map(item => action(
                '注销 ' + (item.id === this.id ? '本机' : item.id.slice(0, 6)) + ' · ' + new Date(item.created).toLocaleDateString(),
                () => this.remove(item.id))));
        };
        this.render();
    }
}
