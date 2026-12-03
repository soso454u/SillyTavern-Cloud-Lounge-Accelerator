import { GenerationCompletionWatcher } from './generation-completion-watcher.js';

const TONES = Object.freeze({
    soft: [[660, 0, 0.2], [880, 0.16, 0.2]],
    bell: [[1046.5, 0, 0.38], [1568, 0.08, 0.3]],
    short: [[784, 0, 0.14]],
    chime: [[523.25, 0, 0.18], [659.25, 0.13, 0.18], [783.99, 0.26, 0.2]],
});

export class GenerationSound extends GenerationCompletionWatcher {
    constructor(options) {
        super(options);
        this.voices = new Set(); this.preset = 'soft'; this.volume = 100;
    }
    configure(settings) {
        this.preset = Object.hasOwn(TONES, settings.generationSoundPreset) ? settings.generationSoundPreset : 'soft';
        const volume = settings.generationSoundVolume;
        this.volume = Number.isFinite(volume) ? Math.round(Math.max(0, Math.min(100, volume))) : 100;
    }
    complete() { this.play(); }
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
        super.stop(); this.silence();
        const context = this.context; this.context = null;
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    }
}
