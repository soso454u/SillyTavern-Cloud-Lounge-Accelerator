// Encode the volume into the samples because iOS controls media volume at
// the system level. Both audio paths use the same note timings.
function cueWave(tones, peak, Blob) {
    const rate = 22050;
    const frames = Math.ceil(Math.max(0.1, ...tones.map(([, start, duration]) => start + duration)) * rate);
    const wave = new DataView(new ArrayBuffer(44 + frames * 2));
    for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
        for (let i = 0; i < label.length; i++) wave.setUint8(offset + i, label.charCodeAt(i));
    }
    wave.setUint32(4, wave.byteLength - 8, true);
    wave.setUint32(16, 16, true);
    wave.setUint16(20, 1, true); // PCM
    wave.setUint16(22, 1, true); // mono
    wave.setUint32(24, rate, true);
    wave.setUint32(28, rate * 2, true);
    wave.setUint16(32, 2, true);
    wave.setUint16(34, 16, true);
    wave.setUint32(40, frames * 2, true);

    for (const [frequency, start, duration] of tones) {
        const first = Math.round(start * rate);
        const length = Math.min(Math.round(duration * rate), frames - first);
        for (let i = 0; i < length; i++) {
            const time = i / rate;
            const envelope = Math.min(1, time / 0.015, ((duration - time) / (duration * 0.35)) ** 2);
            const sample = wave.getInt16(44 + (first + i) * 2, true)
                + Math.round(Math.sin(2 * Math.PI * frequency * time) * envelope * peak * 32767);
            wave.setInt16(44 + (first + i) * 2, Math.max(-32768, Math.min(32767, sample)), true);
        }
    }
    return new Blob([wave], { type: 'audio/wav' });
}

const PLAY_TIMEOUT = 2000;

export class IosGenerationAudio {
    constructor(windowRef) {
        this.w = windowRef;
        this.unlocked = false;
        this.lastResult = 'none';
    }

    getAudio() {
        if (this.audio) return this.audio;
        const audio = new this.w.Audio();
        audio.preload = 'auto';
        audio.playsInline = true;
        audio.setAttribute('playsinline', '');
        audio.setAttribute('webkit-playsinline', '');
        audio.hidden = true;
        audio.muted = false;
        this.w.document?.body?.appendChild(audio);
        this.audio = audio;
        return audio;
    }

    prime() {
        if (this.pending || (this.unlocked && !this.audio?.error)) return;
        // Grant playback on the same element in a trusted user gesture.
        // Silent PCM (not a muted element) has an ordinary media audio track.
        void this.play('silence', [], 0);
    }

    async play(source, tones, peak, isValid) {
        this.pending?.cancel();
        try {
            const audio = this.getAudio();
            if (!audio.paused) audio.pause();
            if (this.source !== source || audio.error) {
                const url = this.w.URL.createObjectURL(cueWave(tones, peak, this.w.Blob));
                audio.src = url;
                if (this.url) this.w.URL.revokeObjectURL(this.url);
                this.url = url;
                this.source = source;
            } else if (audio.currentTime !== 0) {
                audio.currentTime = 0;
            }
            this.lastResult = 'pending';
            return await new Promise(resolve => {
                const deadline = Date.now() + PLAY_TIMEOUT;
                let timer;
                const valid = () => Date.now() < deadline && (!isValid || isValid());
                const finish = (ready, reason) => {
                    if (this.pending !== request) return;
                    this.pending = null;
                    this.w.clearTimeout(timer);
                    for (const [name, handler] of events) audio.removeEventListener(name, handler);
                    this.lastResult = reason;
                    if (!ready) {
                        // Re-arm on the next user gesture when authorization or
                        // media playback was lost; never replay an obsolete cue.
                        if (reason !== 'cancelled') this.unlocked = false;
                        audio.pause();
                    } else this.unlocked = true;
                    resolve(ready);
                };
                const expectedSource = this.url;
                const sameSource = () => !audio.currentSrc || audio.currentSrc === expectedSource;
                const started = () => {
                    if (!sameSource() || audio.paused || audio.error) return;
                    const ready = valid();
                    finish(ready, ready ? (source === 'silence' ? 'primed' : 'started') : 'cancelled');
                };
                const progressed = () => {
                    if (audio.currentTime > 0) started();
                };
                const ended = () => {
                    if (!sameSource() || !audio.ended || !(audio.currentTime > 0)) return;
                    const ready = valid();
                    finish(ready, ready ? (source === 'silence' ? 'primed' : 'started') : 'cancelled');
                };
                const failed = error => finish(false, error?.name === 'NotAllowedError' ? 'blocked' : 'media-error');
                const events = [
                    ['playing', started], ['timeupdate', progressed], ['ended', ended],
                    ['error', () => { if (audio.error && sameSource()) failed(audio.error); }],
                ];
                const request = { cancel: (reason = 'cancelled') => finish(false, reason), isValid, deadline };
                this.pending = request;
                for (const [name, handler] of events) audio.addEventListener(name, handler);
                timer = this.w.setTimeout(() => request.cancel('timeout'), PLAY_TIMEOUT);
                // Invoke play synchronously; resolution alone is not proof
                // that the short cue has actually begun playing.
                try {
                    Promise.resolve(audio.play()).then(progressed, failed);
                } catch (error) { failed(error); }
            });
        } catch {
            this.pending?.cancel('media-error');
            this.unlocked = false;
            this.lastResult = 'media-error';
            return false;
        }
    }

    cancelCompletion() {
        if (this.pending?.isValid) this.pending.cancel();
    }

    foreground() {
        if (this.pending && Date.now() >= this.pending.deadline) this.pending.cancel('timeout');
        if (this.audio?.error || this.w.navigator?.audioSession?.state === 'interrupted') this.unlocked = false;
    }

    getStatus() {
        return { unlocked: this.unlocked, pending: Boolean(this.pending), lastResult: this.lastResult };
    }

    stop() {
        this.pending?.cancel();
        if (this.audio) {
            this.audio.pause();
            this.audio.removeAttribute('src');
            this.audio.load();
            this.audio.remove();
        }
        if (this.url) this.w.URL.revokeObjectURL(this.url);
        this.audio = this.url = this.source = null;
        this.unlocked = false;
    }
}
