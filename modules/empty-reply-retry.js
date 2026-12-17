import { normalizeEmptyReplyRetryCount } from '../client-core.js';

const RETRY_DELAY = 1500;
const RETRY_TIMEOUT = 15000;
const GENERATION_TYPES = new Set(['normal', 'regenerate', 'swipe']);

// Event-only empty reply recovery. The module is imported and subscribed only
// while its opt-in setting is enabled; no polling or DOM observers are used.
export class EmptyReplyRetry {
    constructor({ eventSource, eventTypes, getContext, documentRef = globalThis.document,
        windowRef = globalThis, toastr = globalThis.toastr }) {
        Object.assign(this, { eventSource, eventTypes, getContext, document: documentRef, w: windowRef, toastr });
        this.bindings = [];
        this.maxRetries = 3;
    }

    configure(settings) {
        this.maxRetries = normalizeEmptyReplyRetryCount(settings.emptyReplyRetryCount);
        this.minLength = Number.isFinite(settings.retryMin) ? Math.max(0, Math.round(settings.retryMin)) : 0;
        this.tails = String(settings.retryTail ?? '').split(/\r?\n/).map(text => text.trim()).filter(Boolean);
    }

    start() {
        if (this.started) return;
        if (!this.eventSource?.on || !this.eventSource?.removeListener) return;
        this.started = true;
        const bind = (key, callback) => {
            const event = this.eventTypes[key];
            if (!event) return;
            this.eventSource.on(event, callback);
            this.bindings.push([event, callback]);
        };
        bind('GENERATION_STARTED', (type, options, dryRun) => this.onGenerationStarted(type, dryRun));
        bind('MESSAGE_RECEIVED', (id, type) => {
            if (this.active && GENERATION_TYPES.has(type ?? 'normal')) this.active.received = id;
        });
        bind('GENERATION_ENDED', () => this.onGenerationEnded());
        bind('GENERATION_STOPPED', () => this.clear());
        bind('CHAT_CHANGED', () => this.clear());
        bind('MESSAGE_EDITED', () => this.clear());
    }

    context() {
        return this.getContext?.() ?? null;
    }

    key(context) {
        return JSON.stringify([context?.characterId, context?.groupId, context?.chatId]);
    }

    clear() {
        this.clearNotice();
        this.paused = false;
        this.w.clearTimeout(this.timer);
        this.timer = null;
        this.expected = null;
        this.active = null;
        this.retries = 0;
    }

    onGenerationStarted(type, dryRun) {
        if (dryRun) return;
        this.w.clearTimeout(this.timer);
        this.timer = null;
        const context = this.context();
        const automatic = this.expected !== null && this.expected === this.key(context);
        this.expected = null;
        if (automatic && this.paused) { this.clear(); return; }
        if (!automatic) this.clear();
        this.active = null;
        if (!context || context.groupId != null || !GENERATION_TYPES.has(type ?? 'normal')) return;
        this.active = { key: this.key(context), before: context.chat?.at(-1), received: null };
    }

    candidate(run, context) {
        if (!context || this.key(context) !== run.key || context.groupId != null) return;
        const messages = context.chat ?? [];
        const message = messages.at(-1);
        if (message?.is_user) return '#option_regenerate';
        if (message === run.before && run.received !== messages.length - 1) return;
        if (!this.shouldRetry(message) || (message.swipe_id ?? 0) < (message.swipes?.length ?? 1) - 1) return;
        return '#chat .last_mes .swipe_right';
    }

    onGenerationEnded() {
        if (!this.active || this.timer !== null && this.timer !== undefined) return;
        const run = this.active;
        // Offer pause during the existing delay, then recheck the final reply.
        if (this.retries < this.maxRetries && this.candidate(run, this.context())) this.showRetry(run);
        this.timer = this.w.setTimeout(() => {
            this.timer = null;
            if (this.active !== run) return;
            this.active = null;
            const selector = this.candidate(run, this.context());
            const stop = this.document?.querySelector('#mes_stop');
            if (!selector || !stop || this.w.getComputedStyle(stop).display !== 'none') return this.clear();
            if (this.retries >= this.maxRetries) {
                this.clear();
                this.notify('已达到自动重试上限，请手动检查 API。', 'warning');
                return;
            }
            const button = this.document?.querySelector(selector);
            if (!button) return this.clear();
            if (this.notice?.run !== run) this.showRetry(run);
            this.retries++;
            this.expected = run.key;
            button.click();
            if (this.expected !== null) this.timer = this.w.setTimeout(() => this.clear(), RETRY_TIMEOUT);
        }, RETRY_DELAY);
    }

    isEmpty(message) {
        if (!message || message.is_user || message.is_system) return false;
        if (message.extra?.image || message.extra?.media?.length
            || message.extra?.attachments?.length || message.extra?.tool_invocations?.length) return false;
        const text = String(message.mes ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
        return !text || text === '...';
    }

    shouldRetry(message) {
        if (this.isEmpty(message)) return true;
        if (!message || message.is_user || message.is_system || message.extra?.image
            || message.extra?.media?.length || message.extra?.attachments?.length || message.extra?.tool_invocations?.length) return false;
        const text = String(message.mes ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
        if (this.minLength > 0 && [...text].length < this.minLength) return true;
        return this.tails.some(tail => text.endsWith(tail));
    }

    clearNotice() {
        const notice = this.notice;
        this.notice = null;
        if (!notice?.button) return;
        notice.button.removeEventListener('click', notice.pause);
        this.toastr?.clear?.(notice.toast, { force: true });
    }

    showRetry(run) {
        this.clearNotice();
        const toast = this.notify(`检测到空回或异常回复，自动重试 ${this.retries + 1}/${this.maxRetries}`);
        const notice = this.notice = { run, toast };
        const title = toast?.[0]?.querySelector?.('.toast-title');
        if (!title) return;
        const button = notice.button = this.document.createElement('button');
        button.type = 'button';
        button.className = 'cla-retry-pause';
        button.textContent = '暂停';
        button.title = '暂停本轮自动重试，保留正在生成的回复';
        notice.pause = event => {
            event.stopPropagation();
            if (this.notice !== notice || !this.started || this.key(this.context()) !== run.key) return;
            // A native click may have been dispatched before GENERATION_STARTED.
            // Keep its existing timeout so the late start cannot restart the chain.
            if (this.expected != null) {
                this.paused = true;
                this.clearNotice();
            } else this.clear();
            this.notify('本轮自动重试已暂停，下次手动生成时恢复。');
        };
        button.addEventListener('click', notice.pause);
        title.prepend(button);
    }

    notify(message, level = 'info') {
        return this.toastr?.[level]?.(message, 'CloudMoon · 空回自动 Roll');
    }

    stop() {
        this.started = false;
        this.clear();
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = [];
    }
}
