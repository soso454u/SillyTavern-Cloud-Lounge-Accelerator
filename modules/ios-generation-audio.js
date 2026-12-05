// Encode the volume into the samples because iOS controls media volume at
// the system level. Both audio paths use the same note timings.
function cueWave(tones, peak, Blob) {
    const rate = 22050;
    const frames = Math.ceil(Math.max(0.04, ...tones.map(([, start, duration]) => start + duration)) * rate);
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
    }

    prime() {
        if (this.unlocked || this.pending) return;
        // WebKit grants playback to the element used within the trusted
        // gesture. Play actual silent samples and reuse that same element.
        void this.play('silence', [], 0);
    }

    async play(source, tones, peak, isValid) {
        this.pending?.cancel();
        try {
            const audio = this.audio ??= new this.w.Audio();
            if (this.source !== source) {
                const url = this.w.URL.createObjectURL(cueWave(tones, peak, this.w.Blob));
                audio.src = url;
                if (this.url) this.w.URL.revokeObjectURL(this.url);
                this.url = url;
                this.source = source;
            } else if (audio.currentTime !== 0) {
                audio.currentTime = 0;
            }

            return await new Promise(resolve => {
                const deadline = Date.now() + PLAY_TIMEOUT;
                const finish = ready => {
                    if (this.pending !== request) return;
                    this.pending = null;
                    this.w.clearTimeout(timer);
                    if (!ready) audio.pause();
                    else this.unlocked = true;
                    resolve(ready);
                };
                const request = { cancel: () => finish(false), isValid, deadline };
                this.pending = request;
                const timer = this.w.setTimeout(request.cancel, PLAY_TIMEOUT);
                // Invoke play synchronously for Safari's gesture policy.
                try {
                    Promise.resolve(audio.play()).then(() => finish(Date.now() < deadline && (!isValid || isValid())), error => {
                        if (this.pending === request && error.name === 'NotAllowedError') this.unlocked = false;
                        finish(false);
                    });
                } catch {
                    finish(false);
                }
            });
        } catch {
            return false;
        }
    }

    cancelCompletion() {
        if (this.pending?.isValid) this.pending.cancel();
    }

    expire() {
        if (this.pending && Date.now() >= this.pending.deadline) this.pending.cancel();
    }

    stop() {
        this.pending?.cancel();
        if (this.audio) {
            this.audio.pause();
            this.audio.removeAttribute('src');
            this.audio.load();
        }
        if (this.url) this.w.URL.revokeObjectURL(this.url);
        this.audio = this.url = this.source = null;
        this.unlocked = false;
    }
}
