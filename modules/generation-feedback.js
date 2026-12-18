import { GenerationCompletionWatcher } from './generation-completion-watcher.js';
import { GenerationSound } from './generation-sound.js';

export { GenerationNotification } from './generation-notification.js';

// One native completion watcher, two independent outputs.
export class GenerationFeedback extends GenerationCompletionWatcher {
    constructor({ notification, ...options }) {
        super(options);
        this.sound = new GenerationSound({ ...options, standalone: false });
        this.notification = notification;
    }
    deliver(channel, send) {
        const failed = error => console.warn('[CloudMoon]', channel, error);
        try { send()?.catch?.(failed); }
        catch (error) { failed(error); }
    }
    start() {
        super.start();
        this.deliver('sound', () => this.sound.start());
    }
    configure(settings) {
        this.deliver('sound', () => this.sound.configure(settings));
        this.notificationEnabled = settings.generationNotification === true;
        this.deliver('notification', () => this.notification.setEnabled(this.notificationEnabled));
    }
    complete(session) {
        const epoch = this.completionEpoch;
        this.deliver('sound', () => this.sound.complete(session));
        if (!this.notificationEnabled) return;
        this.deliver('notification', () => this.notification.show({
            isValid: () => epoch === this.completionEpoch && this.isCurrent(session),
        }));
    }
    incomplete(session) {
        this.deliver('sound', () => this.sound.incomplete(session));
    }
    reset() {
        super.reset();
        this.deliver('sound', () => this.sound.reset());
    }
    preview() { return this.sound.soundEnabled ? this.sound.preview() : false; }
    getLifecycleDiagnostics() {
        return { ...super.getLifecycleDiagnostics(), ...this.sound.getLifecycleDiagnostics() };
    }
    stop() {
        super.stop();
        this.deliver('sound', () => this.sound.stop());
        this.deliver('notification', () => this.notification.stop());
    }
}
