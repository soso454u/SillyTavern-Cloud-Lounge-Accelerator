import { GenerationSound } from './generation-sound.js';

// One watcher, one bounded message observer, two independent outputs.
export class GenerationFeedback extends GenerationSound {
    constructor({ notification, ...options }) {
        super(options);
        this.notification = notification;
    }
    configure(settings) {
        super.configure(settings);
        this.soundEnabled = settings.generationSound === true;
        this.notificationEnabled = settings.generationNotification === true;
        if (!this.soundEnabled) {
            this.silence();
            const context = this.context; this.context = null;
            if (context && context.state !== 'closed') void context.close().catch(() => {});
        }
        this.notification.setEnabled(this.notificationEnabled);
    }
    complete(session) {
        const epoch = this.completionEpoch;
        if (this.soundEnabled) this.play();
        if (this.notificationEnabled) void this.notification.show({ isValid: () => this.started && epoch === this.completionEpoch
            && this.getCurrentChatId() === session.chatId && this.chat[session.id] === session.message && !this.isGenerating()
            && !session.signal?.aborted && !this.getStreamingProcessor()?.isStopped && !this.getStreamingProcessor()?.abortController?.signal?.aborted });
    }
    preview() { return this.soundEnabled ? super.preview() : false; }
    stop() {
        super.stop();
        this.notification.stop();
    }
}
