import { detectRenderProfile, matchesMedia } from '../utils/device-profile.js';
import { getComplexityInterval, measureRenderComplexity } from './render-complexity.js';

// Limit expensive native preview passes, never the incoming token stream.
// Native finalization always calls onProgressStreaming(id, fullText, true).
const PREVIEW_INTERVAL_MS = { desktop: 1000 / 30, balanced: 80, webkit: 100 };
const SCROLL_INTERVAL_MS = 250;
const SCROLL_SETTLE_MS = 200;
const MAX_INERTIA_MS = 800;
const TOKEN_TASK_BUDGET_MS = 12;
const SLOW_FRAME_MS = 50;

export class StreamingRenderOptimizer {
    constructor({
        eventSource, eventTypes = {}, getStreamingProcessor = () => null,
        documentRef = globalThis.document, navigatorRef = globalThis.navigator,
        getScrollSettings = () => null, scrollToBottom = null,
        getFollow = () => true, scrollActivity = null,
        matchMedia = globalThis.matchMedia, now = () => performance.now(),
        requestFrame = globalThis.requestAnimationFrame?.bind(globalThis),
        cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis),
        yieldToMain = () => new Promise(resolve => setTimeout(resolve, 0)),
    } = {}) {
        Object.assign(this, { eventSource, eventTypes, getStreamingProcessor, now, requestFrame, cancelFrame, yieldToMain });
        this.document = documentRef;
        this.getScrollSettings = getScrollSettings;
        this.scrollToBottom = scrollToBottom;
        this.getFollow = getFollow;
        this.scrollActivity = scrollActivity;
        this.scrollInputEpoch = 0;
        this.navigator = navigatorRef;
        this.matchMedia = matchMedia;
        this.started = false;
        this.handlers = [];
        this.current = null;
        this.touch = null;
        this.scrollingUntil = 0;
        this.scrollDeadline = 0;
        this.interactingUntil = 0;
        this.report = { observedPreviews: 0, skippedPreviews: 0, maxPreviewMs: 0, lastPreviewMs: 0, maxRecoveryMs: 0 };
        this.onToken = async () => {
            this.attach();
            const state = this.current;
            if (!state || this.document?.hidden || typeof this.requestFrame !== 'function') return;
            this.watchFrame(state);
            // An SSE burst may keep resolving promises without returning to a
            // browser task, even when previews are skipped. Yield cooperatively
            // only when a requested frame is still waiting after the budget.
            if (state.frameId !== null && this.now() - state.frameStartedAt >= TOKEN_TASK_BUDGET_MS) {
                this.report.tokenYields = (this.report.tokenYields || 0) + 1;
                await this.yieldToMain();
            }
        };
        this.onVisibilityChange = () => { this.cancelFollow(this.current); this.cancelPendingFrame(this.current); };
        this.onBegin = () => { this.retiredProcessor = null; };
        this.onEnd = () => {
            const processor = this.current?.processor;
            if (processor) this.retiredProcessor = new WeakRef(processor);
            this.detach();
        };
        this.onPointerInput = () => {
            this.scrollInputEpoch++;
            this.cancelFollow(this.current);
            if (this.current) this.interactingUntil = this.now() + 180;
        };
        this.onKeyInput = () => {
            this.scrollInputEpoch++;
            this.cancelFollow(this.current);
        };
        this.onTouchStart = event => {
            const touch = event.touches?.length === 1 && event.touches[0];
            const chat = event.target?.closest?.('#chat');
            this.touch = touch && chat
                ? { id: touch.identifier, x: touch.clientX, y: touch.clientY } : null;
        };
        this.onTouchMove = event => {
            const touch = event.touches?.length === 1 && event.touches[0];
            if (!touch) this.touch = null;
            if (!this.touch || !touch || touch.identifier !== this.touch.id) return;
            if (Math.hypot(touch.clientX - this.touch.x, touch.clientY - this.touch.y) >= 10) {
                this.noteScrollInput();
            }
        };
        this.onTouchEnd = () => { this.touch = null; };
        this.onWheel = event => {
            const chat = event.target?.closest?.('#chat');
            if (chat) this.noteScrollInput();
        };
        this.onScroll = event => {
            // Native autoscroll must not put an idle preview in the scroll tier.
            if (event.target?.id !== 'chat' || !this.scrollingUntil) return;
            const now = this.now();
            if (now < this.scrollingUntil) {
                this.scrollingUntil = Math.min(this.scrollDeadline, now + SCROLL_SETTLE_MS);
            }
        };
    }

    noteScrollInput() {
        this.scrollInputEpoch++;
        this.cancelFollow(this.current);
        const now = this.now();
        this.scrollingUntil = now + SCROLL_SETTLE_MS;
        this.scrollDeadline = now + MAX_INERTIA_MS;
    }

    start() {
        if (this.started) return;
        this.started = true;
        const profile = detectRenderProfile({
            userAgent: this.navigator?.userAgent, platform: this.navigator?.platform,
            maxTouchPoints: this.navigator?.maxTouchPoints,
            coarsePointer: matchesMedia('(pointer: coarse)', this.matchMedia),
        });
        this.interval = PREVIEW_INTERVAL_MS[profile];
        this.profile = profile;
        this.maxComplexityInterval = getComplexityInterval({ tier: 'heavy' }, profile);
        this.report.profile = profile;
        for (const [name, handler] of [
            [this.eventTypes.STREAM_TOKEN_RECEIVED, this.onToken],
            [this.eventTypes.GENERATION_STARTED, this.onBegin],
            [this.eventTypes.GENERATION_ENDED, this.onEnd],
            [this.eventTypes.GENERATION_STOPPED, this.onEnd],
            [this.eventTypes.CHAT_CHANGED, this.onEnd],
        ]) {
            if (!name) continue;
            this.eventSource?.on(name, handler);
            this.handlers.push([name, handler]);
        }
        this.attach();
    }

    inputHandlers() {
        return [
            ['touchstart', this.onTouchStart], ['touchmove', this.onTouchMove],
            ['touchend', this.onTouchEnd], ['touchcancel', this.onTouchEnd],
            ['wheel', this.onWheel], ['scroll', this.onScroll],
            ['pointerdown', this.onPointerInput], ['pointerup', this.onPointerInput],
            ['visibilitychange', this.onVisibilityChange], ['keydown', this.onKeyInput],
        ];
    }

    attach() {
        if (!this.started) return;
        const processor = this.getStreamingProcessor();
        if (processor === this.current?.processor || processor && processor === this.retiredProcessor?.deref()) return;
        this.detach();
        // Unknown/native-incompatible implementations retain their own path.
        if (!processor || processor.type === 'impersonate'
            || typeof processor.onProgressStreaming !== 'function'
            || typeof processor.finalizeIntermediaryMessage !== 'function') return;
        const ownDescriptor = Object.getOwnPropertyDescriptor(processor, 'onProgressStreaming');
        if (ownDescriptor && (!('value' in ownDescriptor) || !ownDescriptor.writable)) return;
        if (!ownDescriptor && !Object.isExtensible(processor)) return;
        const state = {
            processor, ownDescriptor, original: processor.onProgressStreaming,
            nextAt: -Infinity, messageId: null, complexity: null, previewPending: false, epoch: 0,
            frameId: null, frameStartedAt: 0, awaitingFrame: false, followFrame: null,
        };
        const optimizer = this;
        state.wrapper = async function (...args) {
            const [messageId, text, isFinal] = args;
            const now = optimizer.now();
            const preview = optimizer.started && optimizer.current === state
                && this === processor && !isFinal && Number.isInteger(messageId)
                && messageId >= 0 && typeof text === 'string';
            const pendingFrame = state.awaitingFrame && !optimizer.document?.hidden;
            if (preview && (state.previewPending || (messageId === state.messageId && (now < state.nextAt || pendingFrame)) || now < optimizer.interactingUntil)) {
                optimizer.report.skippedPreviews += 1;
                if (messageId === state.messageId && pendingFrame) optimizer.report.frameCoalescedPreviews = (optimizer.report.frameCoalescedPreviews || 0) + 1;
                return;
            }
            // Do not retain skipped text/DOM or schedule a delayed replay that
            // could overwrite a final render, tool call, stop or new chat.
            if (isFinal) {
                optimizer.cancelFollow(state);
                state.epoch++;
                state.previewPending = false;
                state.nextAt = -Infinity;
                state.messageId = null; state.complexity = null;
                optimizer.cancelPendingFrame(state);
            }
            const epoch = state.epoch;
            const follow = preview || isFinal === true ? optimizer.captureFollow(state) : null;
            if (preview) state.previewPending = true;
            let result;
            try { result = await state.original.apply(this, args); }
            finally { if (preview && epoch === state.epoch) state.previewPending = false; }
            if (follow && epoch === state.epoch && optimizer.current === state) optimizer.finishFollow(state, follow);
            if (preview && epoch === state.epoch && optimizer.current === state) {
                state.messageId = messageId;
                const finishedAt = optimizer.now();
                const cost = Math.max(0, finishedAt - now);
                const interval = finishedAt < optimizer.scrollingUntil ? SCROLL_INTERVAL_MS : optimizer.interval;
                let recovery = Math.max(interval, Math.min(cost >= 1000 ? 4000 : 1000, cost * 2));
                // Inspect rendered HTML only if it could extend the recovery.
                // Timing alone misses layout and content added by regex.
                optimizer.report.renderComplexity = null;
                if (recovery < optimizer.maxComplexityInterval && !optimizer.document?.hidden
                    && finishedAt >= optimizer.scrollingUntil && finishedAt >= optimizer.interactingUntil) {
                    try {
                        const root = optimizer.document?.querySelector?.(`#chat .mes[mesid="${messageId}"] .mes_text`);
                        const sample = measureRenderComplexity(root, optimizer.document);
                        recovery = Math.max(recovery, getComplexityInterval(sample, optimizer.profile));
                        optimizer.report.renderComplexity = sample;
                        state.complexity = { messageId, sample };
                    } catch {
                        // Optional sampling must never fail a native render.
                    }
                } else if (state.complexity?.messageId === messageId) {
                    // Retain numeric protection for an already-heavy message
                    // without walking its DOM again during scrolling.
                    recovery = Math.max(recovery, getComplexityInterval(state.complexity.sample, optimizer.profile));
                    optimizer.report.renderComplexity = state.complexity.sample;
                }
                state.nextAt = finishedAt + recovery;
                // A task yield does not guarantee that the browser ran a frame.
                // Do not pile another full-message replacement onto the same
                // pending frame when buffered tokens arrive in a burst. Never
                // await rAF here: finalization and background tabs stay native.
                if (!optimizer.document?.hidden && typeof optimizer.requestFrame === 'function') {
                    state.awaitingFrame = true;
                    optimizer.watchFrame(state);
                }
                optimizer.report.observedPreviews += 1;
                optimizer.report.lastPreviewMs = Math.round(cost);
                optimizer.report.maxPreviewMs = Math.max(optimizer.report.maxPreviewMs, Math.round(cost));
                optimizer.report.maxRecoveryMs = Math.max(optimizer.report.maxRecoveryMs, Math.round(recovery));
            }
            return result;
        };
        try {
            processor.onProgressStreaming = state.wrapper;
        } catch {
            return;
        }
        this.current = state;
        for (const [type, handler] of this.inputHandlers()) {
            this.document?.addEventListener(type, handler, { passive: true, capture: true });
        }
    }

    captureFollow(state) {
        const settings = this.getScrollSettings();
        if (!this.started || this.current !== state || !this.scrollToBottom || !this.requestFrame
            || this.document?.hidden || settings?.waifuMode || !this.followAllowed()
            || this.touch || this.now() < this.scrollingUntil || this.now() < this.interactingUntil) return null;
        const chat = this.document?.querySelector?.('#chat');
        if (!chat || !Number.isFinite(chat.scrollHeight) || !Number.isFinite(chat.clientHeight)
            || !Number.isFinite(chat.scrollTop) || chat.clientHeight <= 0
            || Math.abs(chat.scrollHeight - chat.clientHeight - chat.scrollTop) > 5) return null;
        return { chat, top: chat.scrollTop, epoch: this.scrollInputEpoch };
    }

    finishFollow(state, follow) {
        this.cancelFollow(state);
        // The native render has already requested its own frame. Only check
        // the result once, and only when the user was at the bottom before it.
        if (follow.epoch !== this.scrollInputEpoch) return;
        state.followFrame = this.requestFrame(() => {
            state.followFrame = null;
            const settings = this.getScrollSettings();
            if (!this.started || this.current !== state || this.document?.hidden
                || follow.epoch !== this.scrollInputEpoch || this.touch
                || settings?.waifuMode || !this.followAllowed()
                || this.document?.querySelector?.('#chat') !== follow.chat
                || follow.chat.scrollTop < follow.top - 5) return;
            if (follow.chat.scrollHeight - follow.chat.clientHeight - follow.chat.scrollTop > 5) {
                this.scrollToBottom({ waitForFrame: false });
            }
        });
    }

    followAllowed() {
        if (this.scrollActivity?.reader || this.scrollActivity?.userActive) return false;
        const native = this.getScrollSettings()?.auto_scroll_chat_to_bottom;
        return native === true || (native === false && this.getFollow?.() !== false);
    }

    cancelFollow(state) {
        if (state?.followFrame == null) return;
        this.cancelFrame?.(state.followFrame);
        state.followFrame = null;
    }

    detach() {
        const state = this.current;
        this.cancelFollow(state);
        this.cancelPendingFrame(state);
        if (state && state.processor.onProgressStreaming === state.wrapper) {
            if (state.ownDescriptor) Object.defineProperty(state.processor, 'onProgressStreaming', state.ownDescriptor);
            else delete state.processor.onProgressStreaming;
        }
        this.current = null;
        if (!state) return;
        for (const [type, handler] of this.inputHandlers()) this.document?.removeEventListener(type, handler, true);
        this.touch = null;
        this.scrollingUntil = 0;
        this.scrollDeadline = 0;
        this.interactingUntil = 0;
    }

    getReport() {
        return { ...this.report, attached: Boolean(this.current),
            timing: 'native-preview-including-awaited-work', version: 4 };
    }

    getLifecycleDiagnostics() {
        const state = this.current;
        return {
            started: this.started,
            attached: Boolean(state),
            framePending: Boolean(state && state.frameId !== null),
            awaitingFrame: Boolean(state?.awaitingFrame),
            previewPending: Boolean(state?.previewPending),
            touchActive: Boolean(this.touch),
            eventHandlers: this.handlers.length,
        };
    }

    watchFrame(state) {
        if (state.frameId !== null) return;
        state.frameStartedAt = this.now();
        state.frameId = this.requestFrame(() => {
            const renderedPreview = state.awaitingFrame;
            state.frameId = null;
            state.awaitingFrame = false;
            if (this.current !== state || this.document?.hidden) return;
            const now = this.now();
            const delay = Math.max(0, now - state.frameStartedAt);
            this.report.maxFrameWaitMs = Math.max(this.report.maxFrameWaitMs || 0, Math.round(delay));
            // Includes browser work that happens after the awaited formatter:
            // layout, theme effects and extension work on ordinary cards too.
            if (renderedPreview && delay > SLOW_FRAME_MS && state.messageId !== null) {
                const recovery = Math.min(delay >= 1000 ? 3000 : 1000, delay * 2);
                state.nextAt = Math.max(state.nextAt, now + recovery);
                this.report.maxRecoveryMs = Math.max(this.report.maxRecoveryMs, Math.round(recovery));
            }
        });
    }

    cancelPendingFrame(state) {
        if (state) state.awaitingFrame = false;
        if (state?.frameId == null) return;
        this.cancelFrame?.(state.frameId);
        state.frameId = null;
    }

    stop() {
        this.started = false;
        this.retiredProcessor = null;
        this.detach();
        for (const [name, handler] of this.handlers) this.eventSource?.removeListener(name, handler);
        this.handlers = [];

    }
}
