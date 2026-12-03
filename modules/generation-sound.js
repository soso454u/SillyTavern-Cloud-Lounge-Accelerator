const SILENT_TYPES = new Set(['quiet', 'impersonate', 'first_message']);
const TONES = Object.freeze({
    soft: [[660, 0, 0.2], [880, 0.16, 0.2]],
    bell: [[1046.5, 0, 0.38], [1568, 0.08, 0.3]],
    short: [[784, 0, 0.14]],
    chime: [[523.25, 0, 0.18], [659.25, 0.13, 0.18], [783.99, 0.26, 0.2]],
});

// No fetch/stream/event-dispatch patches. Native generation + final-message
// boundaries arm a short, bounded observer on this one message only.
export class GenerationSound {
    constructor({ eventSource, eventTypes, chat, getCurrentChatId, isGenerating,
        getStreamingProcessor = () => null, windowRef = globalThis }) {
        Object.assign(this, { eventSource, eventTypes, chat, getCurrentChatId, isGenerating, getStreamingProcessor, w: windowRef });
        this.bindings = []; this.voices = new Set();
        this.preset = 'soft';
        this.volume = 100;
    }
    configure(settings) {
        this.preset = Object.hasOwn(TONES, settings.generationSoundPreset) ? settings.generationSoundPreset : 'soft';
        const volume = settings.generationSoundVolume;
        this.volume = Number.isFinite(volume) ? Math.round(Math.max(0, Math.min(100, volume))) : 100;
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
        bind('GENERATION_STARTED', (type, _options, dryRun) => {
            if (dryRun || SILENT_TYPES.has(type)) return;
            this.reset();
            this.session = { chatId: this.getCurrentChatId(), rendered: false, ended: false };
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
            if (this.getStreamingProcessor()?.isStopped) { this.reset(); return; }
            this.session.ended = true; this.ready();
        });
        bind('GROUP_WRAPPER_FINISHED', () => this.ready());
        bind('GENERATION_STOPPED', () => this.reset());
        bind('CHAT_CHANGED', () => this.reset());
    }
    valid(session) {
        return this.started && this.session === session && this.getCurrentChatId() === session.chatId
            && this.chat[session.id] === session.message && !this.isGenerating()
            && !this.getStreamingProcessor()?.isStopped;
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
            if (shouldPlay) this.play();
        };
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
        this.deadline = this.w.setTimeout(() => this.reset(), 15000);
        changed();
    }
    reset() {
        this.session = null; this.settling = false;
        this.observer?.disconnect(); this.observer = null;
        this.w.clearTimeout(this.quietTimer); this.w.clearTimeout(this.deadline);
        if (this.frame != null) this.w.cancelAnimationFrame(this.frame);
        this.quietTimer = this.deadline = this.frame = null;
    }
    async preview() {
        if (!this.started) return false;
        try {
            const AudioContext = this.w.AudioContext ?? this.w.webkitAudioContext;
            if (!AudioContext) return false;
            if (!this.context || this.context.state === 'closed') this.context = new AudioContext();
            const context = this.context;
            // Called directly by the explicit preview button's user gesture.
            await context.resume();
            if (!this.started || this.context !== context) return false;
            return this.play();
        } catch { return false; }
    }
    play() {
        const context = this.context;
        if (!this.started || context?.state !== 'running') return false;
        // A very fast reply may finish before preview's notes have ended.
        // Replace those notes instead of losing the real completion cue.
        if (this.voices.size) this.silence();
        if (this.volume === 0) return true;
        try {
            // Bell sustains two overlapping notes; reserve headroom for their sum.
            const peak = (this.preset === 'bell' ? 0.48 : 0.85) * this.volume / 100;
            for (const [frequency, delay, duration] of TONES[this.preset]) {
                const oscillator = context.createOscillator(), gain = context.createGain();
                const start = context.currentTime + delay;
                oscillator.type = 'sine'; oscillator.frequency.value = frequency;
                gain.gain.setValueAtTime(0, start);
                gain.gain.linearRampToValueAtTime(peak, start + 0.015);
                // Hold the note before fading: a brief peak alone sounds too quiet.
                gain.gain.setValueAtTime(peak, start + duration * 0.65);
                gain.gain.exponentialRampToValueAtTime(0.005 * this.volume / 100, start + duration - 0.01);
                gain.gain.linearRampToValueAtTime(0, start + duration);
                oscillator.connect(gain); gain.connect(context.destination);
                const voice = { oscillator, gain }; this.voices.add(voice);
                oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); this.voices.delete(voice); };
                oscillator.start(start); oscillator.stop(start + duration);
            }
            return true;
        } catch { this.silence(); return false; }
    }
    silence() {
        for (const { oscillator, gain } of this.voices) {
            oscillator.onended = null;
            try { oscillator.stop(); oscillator.disconnect(); gain.disconnect(); } catch { /* already ended */ }
        }
        this.voices.clear();
    }
    stop() {
        this.started = false; this.reset();
        for (const [event, callback] of this.bindings) this.eventSource.removeListener(event, callback);
        this.bindings = []; this.silence();
        const context = this.context; this.context = null;
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    }
}
