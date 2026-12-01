const PRIORITY_COUNT = 5;
const BACKGROUND_PRIORITY = 2;
const DEFAULT_FRAME_MS = 1000 / 60;

export class FrameScheduler {
    constructor({ budgetMs = 9, onError = null, documentRef = globalThis.document } = {}) {
        this.budgetMs = Math.min(12, Math.max(6, Number(budgetMs) || 9));
        this.onError = typeof onError === 'function' ? onError : null;
        this.queues = Array.from({ length: PRIORITY_COUNT }, () => []);
        this.frameId = null;
        this.flushing = false;
        this.timeoutFrame = false;
        this.lastFrameTime = null;
        this.frameInterval = DEFAULT_FRAME_MS;
        this.generation = 0;
        this.destroyed = false;
        this.inFlightCount = 0;
        this.document = documentRef;
        this.listening = false;
        this.onVisibilityChange = () => {
            this.#cancelFrame();
            this.lastFrameTime = null;
            this.#requestFrame();
        };
    }

    schedule(callback, { priority = 2, signal = null } = {}) {
        if (this.destroyed) return Promise.reject(new DOMException('调度器已关闭', 'AbortError'));
        if (signal?.aborted) return Promise.reject(signal.reason);
        const queueIndex = Math.min(PRIORITY_COUNT - 1, Math.max(0, Math.trunc(Number(priority)) || 0));
        const generation = this.generation;
        return new Promise((resolve, reject) => {
            const task = { callback, resolve, reject, signal, generation, priority: queueIndex, abort: null };
            if (signal?.addEventListener) {
                task.abort = () => {
                    const index = this.queues[queueIndex].indexOf(task);
                    if (index < 0) return;
                    this.queues[queueIndex].splice(index, 1);
                    task.abort = null;
                    reject(signal.reason || new DOMException('任务已取消', 'AbortError'));
                    this.#requestFrame();
                };
                signal.addEventListener('abort', task.abort, { once: true });
            }
            this.queues[queueIndex].push(task);
            this.#requestFrame();
        });
    }

    yield(priority = 2, signal = null) {
        return this.schedule(() => undefined, { priority, signal });
    }

    cancelAll(reason = '任务已取消') {
        this.generation += 1;
        this.#cancelFrame();
        this.frameId = this.lastFrameTime = null;
        const error = new DOMException(reason, 'AbortError');
        for (const queue of this.queues) {
            for (const task of queue.splice(0)) {
                if (task.abort) task.signal?.removeEventListener?.('abort', task.abort);
                task.abort = null;
                task.reject(error);
            }
        }
        this.#watchVisibility(false);
    }

    destroy() {
        this.cancelAll('调度器已关闭');
        this.destroyed = true;
    }

    get pendingCount() {
        return this.queues.reduce((total, queue) => total + queue.length, 0);
    }

    getDiagnostics() {
        return {
            pending: this.pendingCount,
            pendingByPriority: this.queues.map(queue => queue.length),
            inFlight: this.inFlightCount,
            frameRequested: this.frameId !== null,
            flushing: this.flushing,
            hidden: Boolean(this.document?.hidden),
            visibilityListener: this.listening,
        };
    }

    #requestFrame() {
        const pending = !this.destroyed && this.pendingCount > 0;
        this.#watchVisibility(pending);
        if (!pending) { this.#cancelFrame(); return; }
        if (this.frameId !== null || this.flushing) return;
        const requestedAt = performance.now();
        this.timeoutFrame = Boolean(this.document?.hidden);
        if (this.timeoutFrame) {
            // Only explicit foreground work may use a hidden-page timer.
            // Background queues wait for visibility, without polling.
            if (!this.queues.slice(0, BACKGROUND_PRIORITY).some(queue => queue.length)) return;
            this.frameId = setTimeout(() => this.#flush(null, requestedAt), DEFAULT_FRAME_MS);
        } else {
            this.frameId = requestAnimationFrame(time => this.#flush(time, requestedAt));
        }
    }

    #cancelFrame() {
        if (this.frameId === null) return;
        if (this.timeoutFrame) clearTimeout(this.frameId);
        else cancelAnimationFrame(this.frameId);
        this.frameId = null;
    }

    #watchVisibility(enabled) {
        if (enabled === this.listening || !this.document?.addEventListener) return;
        this.listening = enabled;
        if (enabled) this.document.addEventListener('visibilitychange', this.onVisibilityChange);
        else this.document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }

    #nextTask(allowBackground) {
        const limit = allowBackground ? PRIORITY_COUNT : BACKGROUND_PRIORITY;
        for (let index = 0; index < limit; index++) {
            const queue = this.queues[index];
            if (queue.length) return queue.shift();
        }
        return null;
    }

    #flush(frameTime, requestedAt) {
        this.frameId = null;
        const startedAt = performance.now();
        if (this.lastFrameTime !== null && frameTime !== null) {
            const interval = frameTime - this.lastFrameTime;
            if (interval >= 4 && interval <= DEFAULT_FRAME_MS + 2) {
                this.frameInterval += (interval - this.frameInterval) / 4;
            }
        }
        this.lastFrameTime = frameTime;
        const delayed = startedAt - requestedAt > this.frameInterval * 1.5;
        const budget = Math.min(this.budgetMs, this.frameInterval * (delayed ? 0.25 : 0.55));
        const deadline = startedAt + Math.max(2, budget);
        const backgroundDeadline = startedAt + Math.max(2, budget * 0.55);
        this.flushing = true;
        try {
            for (let now = performance.now(); now < deadline; now = performance.now()) {
                const task = this.#nextTask(!this.document?.hidden && now < backgroundDeadline
                    && !globalThis.navigator?.scheduling?.isInputPending?.());
                if (!task) break;
                if (task.abort) task.signal?.removeEventListener?.('abort', task.abort);
                task.abort = null;
                if (task.generation !== this.generation || task.signal?.aborted) {
                    task.reject(task.signal?.reason || new DOMException('任务已取消', 'AbortError'));
                    continue;
                }
                try {
                    // Callbacks can check the same deadline between small units of work.
                    const taskDeadline = task.priority < BACKGROUND_PRIORITY ? deadline : backgroundDeadline;
                    const result = Promise.resolve(task.callback(taskDeadline));
                    this.inFlightCount += 1;
                    result.then(value => {
                        this.inFlightCount -= 1;
                        task.resolve(value);
                    }, error => {
                        this.inFlightCount -= 1;
                        task.reject(error);
                        this.onError?.(error);
                    });
                } catch (error) {
                    task.reject(error);
                    this.onError?.(error);
                }
            }
        } finally {
            this.flushing = false;
            this.#requestFrame();
        }
    }
}
