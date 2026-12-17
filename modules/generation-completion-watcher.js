const SILENT_TYPES = new Set(['quiet', 'impersonate', 'first_message']);
// Native reply + generation-end events only; no DOM or paint dependency.
export class GenerationCompletionWatcher {
    constructor({ eventSource, eventTypes, chat, getCurrentChatId, isGenerating,
        getStreamingProcessor = () => null, windowRef = globalThis, output = null }) {
        this.output = output;
        Object.assign(this, { eventSource, eventTypes, chat, getCurrentChatId, isGenerating, getStreamingProcessor, w: windowRef });
        this.bindings = [];
        this.counts = { starts: 0, completed: 0, incomplete: 0 };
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
            this.session = { chatId: this.getCurrentChatId(), ended: false, signal: options?.signal };
            this.counts.starts++;
        });
        bind('MESSAGE_RECEIVED', (id, type) => {
            const session = this.session;
            if (!session || SILENT_TYPES.has(type) || !Number.isInteger(id)) return;
            const message = this.chat[id];
            if (!message || message.is_user || message.is_system || typeof message.mes !== 'string' || !message.mes.trim() || message.mes.trim() === '...') return;
            session.id = id; session.message = message;
            this.ready();
        });
        bind('GENERATION_ENDED', () => {
            if (!this.session) return;
            this.session.ended = true;
            this.w.clearTimeout(this.deadline);
            // Streaming can emit generation-end just before MESSAGE_RECEIVED.
            this.deadline = this.w.setTimeout(() => this.reset(), 15000);
            this.ready();
            if (this.session && !this.session.incompleteSound) {
                this.w.clearTimeout(this.soundTimer);
                // Let the native final reply or manual stop arrive first.
                this.soundTimer = this.w.setTimeout(() => this.playIncomplete(), 350);
            }
        });
        bind('GENERATION_STOPPED', () => this.reset());
        bind('CHAT_CHANGED', () => this.reset());
    }
    isCurrent(session) {
        const processor = this.getStreamingProcessor();
        return this.started && this.getCurrentChatId() === session.chatId
            && this.chat[session.id] === session.message
            && !session.signal?.aborted && !processor?.isStopped
            && !processor?.abortController?.signal?.aborted;
    }
    ready() {
        const session = this.session;
        if (!session?.message || !session.ended || !this.isCurrent(session)) return;
        // Closing the event session is not cancellation of its own audio.
        // Keep the epoch until a new generation, stop or chat change.
        this.clearSession();
        this.counts.completed++;
        this.complete(session);
    }
    playIncomplete() {
        this.soundTimer = null;
        const session = this.session;
        if (!session?.ended || session.incompleteSound || this.getCurrentChatId() !== session.chatId) return;
        session.incompleteSound = true;
        this.counts.incomplete++;
        this.incomplete(session);
    }
    reset() {
        this.output?.reset();
        this.completionEpoch = (this.completionEpoch || 0) + 1;
        this.clearSession();
    }
    clearSession() {
        this.session = null;
        this.w.clearTimeout(this.deadline); this.deadline = null;
        this.w.clearTimeout(this.soundTimer); this.soundTimer = null;
    }
    getLifecycleDiagnostics() {
        return { started: Boolean(this.started), eventHandlers: this.bindings.length,
            settling: false, observer: false, quietTimer: false,
            deadline: this.deadline != null, framePending: false, completionEvents: { ...this.counts } };
    }
    complete(session) { this.output?.complete(session); }
    incomplete(session) { this.output?.incomplete(session); }
    stop() {
        this.started = false; this.reset();
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = [];
    }
}
