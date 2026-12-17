import { GenerationCompletionWatcher } from './generation-completion-watcher.js';
import { IosGenerationAudio } from './ios-generation-audio.js';
import { isIosFamily } from '../utils/device-profile.js';

const TONES = Object.freeze({
    soft: [[660, 0, 0.2], [880, 0.16, 0.2]],
    bell: [[1046.5, 0, 0.38], [1568, 0.08, 0.3]],
    short: [[784, 0, 0.14]],
    chime: [[523.25, 0, 0.18], [659.25, 0.13, 0.18], [783.99, 0.26, 0.2]],
});

export class GenerationSound {
    constructor({ standalone = true, ...options }) {
        // The standalone preview/test API owns a watcher. The runtime supplies
        // completion events from GenerationFeedback instead.
        if (standalone) this.watcher = new GenerationCompletionWatcher({ ...options, output: this });
        this.w = options.windowRef ?? globalThis;
        this.chat = options.chat;
        this.getCurrentChatId = options.getCurrentChatId;
        this.completionEpoch = 0;
        this.soundEnabled = true; this.audioBindings = [];
        this.lastCue = 'none'; this.audioEpoch = 0;
        this.voices = new Set(); this.preset = 'soft'; this.volume = 100;
        if (isIosFamily(this.w.navigator) && this.w.Audio && this.w.Blob && this.w.URL?.createObjectURL) {
            this.iosAudio = new IosGenerationAudio(this.w);
        }
    }
    start() {
        this.watcher?.start();
        this.started = true;
        this.updateAudioRecovery();
    }
    configure(settings) {
        this.soundEnabled = settings.generationSound === true;
        this.preset = Object.hasOwn(TONES, settings.generationSoundPreset) ? settings.generationSoundPreset : 'soft';
        const volume = settings.generationSoundVolume;
        this.volume = Number.isFinite(volume) ? Math.round(Math.max(0, Math.min(100, volume))) : 100;
        this.updateAudioRecovery();
        if (!this.soundEnabled) this.releaseAudio();
    }
    updateAudioRecovery() {
        if (!this.started || !this.soundEnabled) {
            for (const [target, type, handler] of this.audioBindings) target.removeEventListener(type, handler, true);
            this.audioBindings = [];
            return;
        }
        if (this.audioBindings.length) return;
        const gesture = event => {
            if (event.isTrusted === false) return;
            if (this.iosAudio) this.iosAudio.prime();
            else void this.prepareAudio();
        };
        const foreground = () => {
            if (this.w.document?.hidden) return;
            if (this.iosAudio) this.iosAudio.foreground();
            else if (this.context) void this.prepareAudio();
        };
        for (const [target, type, handler] of [
            [this.w.document, 'click', gesture], [this.w.document, 'keydown', gesture],
            [this.w.document, 'visibilitychange', foreground], [this.w, 'focus', foreground], [this.w, 'pageshow', foreground],
        ]) {
            if (!target?.addEventListener) continue;
            target.addEventListener(type, handler, { capture: true, passive: true });
            this.audioBindings.push([target, type, handler]);
        }
    }
    async prepareAudio() {
        if (!this.started || !this.soundEnabled) return false;
        try {
            if (!this.context || this.context.state === 'closed') {
                const AudioContext = this.w.AudioContext ?? this.w.webkitAudioContext;
                if (!AudioContext) return false;
                this.context = new AudioContext();
            }
            const context = this.context;
            // Call within ordinary user gestures too; no preview or sound here.
            if (context.state !== 'running') await context.resume();
            return this.started && this.soundEnabled && this.context === context && context.state === 'running';
        } catch { return false; }
    }
    async playCompletion(isValid = () => true) {
        if (!this.started || !this.soundEnabled || !isValid()) return false;
        if (this.iosAudio) {
            const epoch = this.completionEpoch;
            return this.playIos(() => epoch === this.completionEpoch && isValid());
        }
        if (this.context?.state === 'running') return this.play();
        const epoch = this.completionEpoch, started = Date.now();
        this.cancelResume?.();
        const ready = await new Promise(resolve => {
            const finish = ready => {
                if (this.cancelResume !== cancel) return;
                this.cancelResume = null;
                this.w.clearTimeout(timer);
                resolve(ready);
            };
            const cancel = () => finish(false);
            this.cancelResume = cancel;
            const timer = this.w.setTimeout(cancel, 2000);
            void this.prepareAudio().then(finish);
        });
        // A blocked resume must not beep much later on an unrelated click.
        if (!ready || epoch !== this.completionEpoch || Date.now() - started > 2000 || !isValid()) return false;
        return this.play();
    }
    cue(valid) {
        const epoch = this.completionEpoch, audioEpoch = this.audioEpoch;
        const current = () => this.started && this.soundEnabled && epoch === this.completionEpoch
            && audioEpoch === this.audioEpoch && valid();
        if (!current()) return Promise.resolve(false);
        const muted = this.volume === 0;
        this.lastCue = muted ? 'muted' : 'pending';
        if (muted) return Promise.resolve(true);
        const result = this.playCompletion(current);
        return result.then(played => {
            if (current()) this.lastCue = played ? (!this.iosAudio && this.volume === 0 ? 'muted' : 'started')
                : (this.iosAudio?.lastResult || 'unavailable');
            return played;
        }, error => {
            if (current()) this.lastCue = 'unavailable';
            console.warn('[CloudMoon] 提示音播放失败', error);
            return false;
        });
    }
    complete(session) {
        const epoch = this.completionEpoch, audioEpoch = this.audioEpoch;
        const valid = () => this.getCurrentChatId() === session.chatId
            && this.chat[session.id] === session.message && !session.signal?.aborted;
        if (!session.incompleteCue) { void this.cue(valid); return; }
        // An incomplete cue and a later native reply belong to one generation.
        // Never cancel audio that may already be starting; retry only if it
        // failed before playback started, and only while the same cue is fresh.
        const arrived = Date.now();
        void session.incompleteCue.then(played => {
            if (!played && epoch === this.completionEpoch && audioEpoch === this.audioEpoch
                && Date.now() - arrived < 2000 && valid()) void this.cue(valid);
        });
    }
    incomplete(session) {
        session.incompleteCue = this.cue(() => this.getCurrentChatId() === session.chatId);
    }
    getLifecycleDiagnostics() {
        return { ...this.watcher?.getLifecycleDiagnostics(), audio: {
            enabled: this.soundEnabled, path: this.iosAudio ? 'native-media' : 'web-audio',
            lastCue: this.lastCue, state: this.iosAudio ? this.iosAudio.getStatus() : (this.context?.state || 'uninitialized'),
        } };
    }
    async preview() {
        if (this.iosAudio) return this.started && this.soundEnabled && this.playIos();
        return await this.prepareAudio() ? this.play() : false;
    }
    playIos(isValid) {
        if (this.volume === 0) return true;
        return this.iosAudio.play(`${this.preset}:${this.volume}`, TONES[this.preset], this.peakVolume(), isValid);
    }
    peakVolume() {
        // Bell sustains two overlapping notes; reserve headroom for their sum.
        return (this.preset === 'bell' ? 0.48 : 0.85) * this.volume / 100;
    }
    reset() {
        this.completionEpoch++;
        this.cancelResume?.();
        this.iosAudio?.cancelCompletion();
        if (this.lastCue === 'pending') this.lastCue = 'cancelled';
    }
    play() {
        const context = this.context;
        if (!this.started || !this.soundEnabled || context?.state !== 'running') return false;
        // A very fast reply may finish before preview's notes have ended.
        // Replace those notes instead of losing the real completion cue.
        if (this.voices.size) this.silence();
        if (this.volume === 0) return true;
        try {
            const peak = this.peakVolume();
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
    releaseAudio() {
        this.audioEpoch++;
        this.cancelResume?.();
        if (this.lastCue === 'pending') this.lastCue = 'cancelled';
        this.iosAudio?.stop();
        this.silence();
        const context = this.context; this.context = null;
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    }
    stop() {
        this.started = false;
        if (this.watcher) this.watcher.stop();
        else this.reset();
        this.updateAudioRecovery();
        this.releaseAudio();
    }
}
