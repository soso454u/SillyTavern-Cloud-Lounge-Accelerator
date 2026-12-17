import { GenerationCompletionWatcher } from './generation-completion-watcher.js';
import { GenerationSound } from './generation-sound.js';

export { GenerationNotification } from './generation-notification.js';
export { WebPushDevice } from './web-push.js';

// One native completion watcher, two independent outputs.
export class GenerationFeedback extends GenerationCompletionWatcher {
    constructor({ notification, push, ...options }) {
        super(options);
        this.sound = new GenerationSound({ ...options, standalone: false });
        this.notification = notification;
        this.push = push;
        this.onRequest = data => this.deliver('push', () => this.push.mark(data, this.session));
    }
    deliver(channel, send) {
        const failed = error => console.warn('[CloudMoon]', channel, error);
        try { send()?.catch?.(failed); }
        catch (error) { failed(error); }
    }
    start() {
        super.start();
        this.deliver('sound', () => this.sound.start());
        this.syncPush();
    }
    syncPush() {
        const event = this.eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
        const enabled = Boolean(this.started && this.notificationEnabled);
        if (!event || !this.push || enabled === Boolean(this.pushListening)) return;
        this.pushListening = enabled;
        this.eventSource[enabled ? 'on' : 'removeListener'](event, this.onRequest);
        this.deliver('push', () => this.push.listen(enabled));
    }
    configure(settings) {
        this.deliver('sound', () => this.sound.configure(settings));
        this.notificationEnabled = settings.generationNotification === true;
        this.deliver('notification', () => this.notification.setEnabled(this.notificationEnabled));
        this.syncPush();
    }
    complete(session) {
        const epoch = this.completionEpoch;
        this.deliver('sound', () => this.sound.complete(session));
        if (!this.notificationEnabled || session.push) return;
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
        this.syncPush();
        this.deliver('sound', () => this.sound.stop());
        this.deliver('notification', () => this.notification.stop());
    }
}
