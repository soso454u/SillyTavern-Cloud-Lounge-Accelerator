import { GenerationSound } from './generation-sound.js';

export { GenerationNotification } from './generation-notification.js';
export { WebPushDevice } from './web-push.js';

// One native completion watcher, two independent outputs.
export class GenerationFeedback extends GenerationSound {
    constructor({ notification, push, ...options }) {
        super(options);
        this.notification = notification;
        this.push = push;
        this.onRequest = data => this.push.mark(data, this.session);
    }
    start() {
        super.start();
        this.syncPush();
    }
    syncPush() {
        const event = this.eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
        const enabled = Boolean(this.started && this.notificationEnabled);
        if (!event || !this.push || enabled === Boolean(this.pushListening)) return;
        this.pushListening = enabled;
        this.eventSource[enabled ? 'on' : 'removeListener'](event, this.onRequest);
        this.push.listen(enabled);
    }
    configure(settings) {
        super.configure(settings);
        this.notificationEnabled = settings.generationNotification === true;
        this.notification.setEnabled(this.notificationEnabled);
        this.syncPush();
    }
    complete(session) {
        const epoch = this.completionEpoch;
        super.complete(session);
        if (this.notificationEnabled && !session.push) void this.notification.show({ isValid: () => this.started && epoch === this.completionEpoch
            && this.getCurrentChatId() === session.chatId && this.chat[session.id] === session.message
            && !session.signal?.aborted && !this.getStreamingProcessor()?.isStopped && !this.getStreamingProcessor()?.abortController?.signal?.aborted });
    }
    preview() { return this.soundEnabled ? super.preview() : false; }
    stop() {
        super.stop();
        this.syncPush();
        this.notification.stop();
    }
}
