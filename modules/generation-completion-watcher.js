const SILENT_TYPES = new Set(['quiet', 'impersonate', 'first_message']);
// No fetch/stream/event-dispatch patches. Native generation + final-message
// boundaries arm a short, bounded observer on this one message only.
export class GenerationCompletionWatcher {
    constructor({ eventSource, eventTypes, chat, getCurrentChatId, isGenerating,
        getStreamingProcessor = () => null, windowRef = globalThis }) {
        Object.assign(this, { eventSource, eventTypes, chat, getCurrentChatId, isGenerating, getStreamingProcessor, w: windowRef });
        this.bindings = [];
    }
    start() {
        if (this.started) return;
        if (!this.eventSource?.on || !this.eventSource?.removeListener) return;
        this.started = true;
        const bind = (key, callback) => {
            const event = this.eventTypes[key];
            if (!event) return;
            this.eventSource.on(event, callback); this.bindings.push([event, callback]);
        };
        bind('GENERATION_STARTED', (type, options, dryRun) => {
            this.reset();
            if (dryRun || SILENT_TYPES.has(type)) return;
            this.session = { chatId: this.getCurrentChatId(), rendered: false, ended: false, signal: options?.signal };
        });
        bind('CHARACTER_MESSAGE_RENDERED', (id, type) => {
            const session = this.session;
            if (!session || SILENT_TYPES.has(type) || !Number.isInteger(id)) return;
            const message = this.chat[id], processor = this.getStreamingProcessor();
            if (processor?.isStopped || processor?.abortController?.signal?.aborted) { this.reset(); return; }
            if (!message || message.is_user || message.is_system || typeof message.mes !== 'string' || !message.mes.trim() || message.mes.trim() === '...') return;
            session.id = id; session.message = message; session.rendered = true;
            this.ready();
        });
        bind('GENERATION_ENDED', () => {
            if (!this.session) return;
            if (this.getStreamingProcessor()?.isStopped || this.getStreamingProcessor()?.abortController?.signal?.aborted) { this.reset(); return; }
            this.session.ended = true;
            this.w.clearTimeout(this.deadline);
            this.deadline = this.w.setTimeout(() => this.reset(), 15000);
            this.ready();
        });
        bind('GROUP_WRAPPER_FINISHED', () => this.ready());
        bind('GENERATION_STOPPED', () => this.reset());
        bind('CHAT_CHANGED', () => this.reset());
    }
    valid(session) {
        return this.started && this.session === session && this.getCurrentChatId() === session.chatId
            && this.chat[session.id] === session.message && !this.isGenerating()
            && !session.signal?.aborted && !this.getStreamingProcessor()?.isStopped
            && !this.getStreamingProcessor()?.abortController?.signal?.aborted;
    }
    ready() {
        const session = this.session;
        if (!session?.rendered || !session.ended || this.settling || !this.valid(session)) return;
        const root = this.w.document?.querySelector(`#chat .mes[mesid="${session.id}"]`);
        if (!root) { this.reset(); return; }
        this.settling = true;
        const finish = () => {
            const shouldPlay = this.valid(session) && root.isConnected;
            this.reset();
            if (shouldPlay) this.complete(session);
        };
        this.onBackground = () => {
            if (this.w.document.hidden && this.frame != null) finish();
        };
        this.w.document?.addEventListener?.('visibilitychange', this.onBackground);
        const quiet = () => {
            if (!this.valid(session) || !root.isConnected) { this.reset(); return; }
            if (this.w.document.hidden) { finish(); return; }
            // Native HTML/regex processing and DOM mutations have settled.
            // Two paint opportunities avoid beeping before visible layout.
            this.frame = this.w.requestAnimationFrame(() => {
                this.frame = this.w.requestAnimationFrame(finish);
            });
        };
        const changed = () => {
            this.w.clearTimeout(this.quietTimer);
            if (this.frame != null) this.w.cancelAnimationFrame(this.frame);
            this.frame = null;
            this.quietTimer = this.w.setTimeout(quiet, 350);
        };
        if (this.w.MutationObserver) {
            this.observer = new this.w.MutationObserver(changed);
            this.observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
        }
        // A looping custom UI must not create a permanent observer or a false
        // completion. Expiry is silent; no polling or whole-chat scanning.
        this.w.clearTimeout(this.deadline);
        this.deadline = this.w.setTimeout(() => this.reset(), 15000);
        changed();
    }
    reset() {
        this.completionEpoch = (this.completionEpoch || 0) + 1;
        this.session = null; this.settling = false;
        if (this.onBackground) this.w.document?.removeEventListener?.('visibilitychange', this.onBackground);
        this.onBackground = null;
        this.observer?.disconnect(); this.observer = null;
        this.w.clearTimeout(this.quietTimer); this.w.clearTimeout(this.deadline);
        if (this.frame != null) this.w.cancelAnimationFrame(this.frame);
        this.quietTimer = this.deadline = this.frame = null;
    }
    getLifecycleDiagnostics() {
        return { started: Boolean(this.started), eventHandlers: this.bindings.length,
            settling: Boolean(this.settling), observer: Boolean(this.observer),
            quietTimer: this.quietTimer != null, deadline: this.deadline != null, framePending: this.frame != null };
    }
    complete() {}
    stop() {
        this.started = false; this.reset();
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = [];
    }
}
