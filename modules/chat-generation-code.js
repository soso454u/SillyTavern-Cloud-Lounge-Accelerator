// Loaded with the ready runtime alongside the optional chat DOM observer.
export class ChatGenerationCode {
    constructor(optimizer) {
        this.optimizer = optimizer;
        this.paused = false;
        this.anchor = null;
        this.unlockObserver = null;
        this.endTimer = null;
    }

    start() {
        const chat = this.optimizer;
        // This event follows command handling, regenerate's deletion, and
        // user message rendering. Early returns and dry runs never suspend.
        chat.bind(chat.eventTypes.GENERATE_AFTER_DATA, (_data, dryRun) => {
            if (!dryRun) this.suspend();
        });
        for (const name of ['GENERATION_STOPPED', 'GENERATION_ENDED', 'GROUP_WRAPPER_FINISHED']) {
            chat.bind(chat.eventTypes[name], () => this.resume());
        }
    }

    suspend() {
        const { chatElement, domObserver } = this.optimizer;
        if (!domObserver || !chatElement || this.paused) return;
        this.paused = true;
        this.optimizer.collectAddedCode(domObserver.takeRecords());
        domObserver.disconnect();
        // Continue and swipe may replace the tail. The previous message
        // is a stable boundary even when the tail is removed and rebuilt.
        let tailFound = false;
        for (let node = chatElement.lastElementChild; node; node = node.previousElementSibling) {
            if (!node.matches('.mes[mesid]')) continue;
            if (tailFound) {
                this.anchor = typeof WeakRef === 'function' ? new WeakRef(node) : { deref: () => node };
                break;
            }
            tailFound = true;
        }
        if (document.body) {
            this.unlockObserver = new MutationObserver(() => this.resume());
            this.unlockObserver.observe(document.body, { attributes: true, attributeFilter: ['data-generating'] });
        }
    }

    resume() {
        const chat = this.optimizer;
        if (!chat.started || !chat.codeObservationStarted) return;
        if (chat.isGenerating()) {
            // An end event can precede the native unlock. The body marker
            // or group completion handles unlocks after this task.
            this.endTimer ??= setTimeout(() => {
                this.endTimer = null;
                if (!chat.isGenerating()) this.resume();
            }, 0);
            return;
        }
        chat.refreshChatBindings();
        const wasPaused = this.paused;
        const anchor = this.anchor?.deref();
        const scanAll = this.anchor !== null && anchor?.parentElement !== chat.chatElement;
        this.reset();
        if (wasPaused) {
            chat.resumeCodeObservation();
            chat.releaseDetachedCode();
            if (!scanAll) {
                for (let node = chat.chatElement?.lastElementChild; node && node !== anchor; node = node.previousElementSibling) {
                    if (node.matches('.mes[mesid]')) chat.scanner.add(node);
                }
            }
        }
        chat.queueCodeScan(scanAll);
    }

    reset() {
        clearTimeout(this.endTimer);
        this.unlockObserver?.disconnect();
        this.endTimer = this.anchor = this.unlockObserver = null;
        this.paused = false;
    }

    getDiagnostics() {
        const chat = this.optimizer;
        return {
            started: chat.started,
            codeObserverActive: Boolean(chat.domObserver && !this.paused),
            generationObservationPaused: this.paused,
            generationUnlockObserverActive: Boolean(this.unlockObserver),
            generationEndTimerPending: this.endTimer !== null,
            deferredHighlights: chat.deferredHighlights.size,
            observedHighlights: chat.observedHighlights.size,
            addedCodeRoots: chat.scanner.addedCodeRoots.size,
            scanCursorActive: Boolean(chat.scanner.codeScanCursor),
            scanAllPending: chat.scanner.scanAllCode,
            historyAnchorTimers: chat.position.historyAnchorTimers.size,
            bottomSettleTimers: chat.position.bottomSettleTimers.size,
        };
    }
}
