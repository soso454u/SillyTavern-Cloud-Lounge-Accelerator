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
        if (!automatic) this.retries = 0;
        this.active = null;
        if (!context || context.groupId != null || !GENERATION_TYPES.has(type ?? 'normal')) return;
        this.active = { key: this.key(context), before: context.chat?.at(-1), received: null };
    }

    onGenerationEnded() {
        if (!this.active || this.timer !== null && this.timer !== undefined) return;
        const run = this.active;
        this.timer = this.w.setTimeout(() => {
            this.timer = null;
            if (this.active !== run) return;
            this.active = null;
            const context = this.context();
            if (!context || this.key(context) !== run.key || context.groupId != null) return;
            const stop = this.document?.querySelector('#mes_stop');
            if (!stop || this.w.getComputedStyle(stop).display !== 'none') return;
            const messages = context.chat ?? [];
            const message = messages.at(-1);
            const newReply = message !== run.before || run.received === messages.length - 1;
            const emptyReply = newReply && this.shouldRetry(message);
            const missingReply = message?.is_user === true;
            if (!emptyReply && !missingReply) {
                this.retries = 0;
                return;
            }
            if (this.retries >= this.maxRetries) {
                this.notify('已达到自动重试上限，请手动检查 API。', 'warning');
                this.retries = 0;
                return;
            }
            let button;
            if (emptyReply) {
                if ((message.swipe_id ?? 0) < (message.swipes?.length ?? 1) - 1) return;
                button = this.document?.querySelector('#chat .last_mes .swipe_right');
            } else {
                button = this.document?.querySelector('#option_regenerate');
            }
            if (!button) return;
            this.retries++;
            this.expected = run.key;
            this.notify(`检测到空回或异常回复，自动重试 ${this.retries}/${this.maxRetries}`);
            button.click();
            if (this.expected !== null) {
                this.timer = this.w.setTimeout(() => {
                    this.expected = null;
                    this.retries = 0;
                    this.timer = null;
                }, RETRY_TIMEOUT);
            }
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

    notify(message, level = 'info') {
        this.toastr?.[level]?.(message, 'CloudMoon · 空回自动 Roll');
    }

    stop() {
        this.started = false;
        this.clear();
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = [];
    }
}
