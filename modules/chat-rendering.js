const MIN_MESSAGES = 30;
const ROW_BATCH = 24;
const STYLE_BATCH = 48;
const ROW = '.mes[mesid]';
const TEXT = ':scope > .mes_block > .mes_text';
const RICH = ':not(p, br, b, i, em, strong, q, s, del, u, hr, blockquote, ul, ol, li), [class], [style], [contenteditable], [tabindex]';

function isPlain(text, row, previous) {
    if (!text || text.isContentEditable || text.hidden || text.classList.length !== 1
        || text.querySelector(RICH) || row.querySelector('.edit_textarea, .reasoning_edit_textarea')) return false;
    const style = getComputedStyle(text);
    if (!previous?.applied && (style.contentVisibility !== 'visible' || style.containIntrinsicHeight !== 'none')) return false;
    return style.display === 'block' && style.writingMode === 'horizontal-tb'
        && (style.position === 'static' || style.position === 'relative')
        && (!text.firstElementChild || (parseFloat(style.paddingTop) > 0 && parseFloat(style.paddingBottom) > 0));
}

function restore(text, state) {
    if (!state?.applied) return;
    if (text.style.contentVisibility === 'auto') text.style.removeProperty('content-visibility');
    if (text.style.containIntrinsicHeight === state.applied) text.style.removeProperty('contain-intrinsic-height');
    if (!state.hadStyle && !text.getAttribute('style')) text.removeAttribute('style');
    state.applied = null;
}

export class ChatRendering {
    constructor({ eventSource, eventTypes, getCurrentChatId, scheduler, scrollActivity = null }) {
        this.events = eventSource;
        this.changed = eventTypes.CHAT_CHANGED;
        this.edits = [eventTypes.MESSAGE_EDITED, eventTypes.MESSAGE_UPDATED, eventTypes.MESSAGE_SWIPED].filter(Boolean);
        this.onEdit = id => {
            if (!this.resize || !Number.isInteger(id) || id < 0 || this.tail?.getAttribute('mesid') === String(id)) return;
            const row = this.chat.querySelector(`:scope > .mes[mesid="${id}"]`);
            if (row && row !== this.tail && this.rows.has(row)) {
                this.updated.add(row);
                this.schedule();
            }
        };
        this.scheduler = scheduler;
        this.scrollActivity = scrollActivity;
        this.getCurrentChatId = getCurrentChatId;
        this.rows = new Set();
        this.tracked = new Map();
        this.updated = new Set();
        this.changes = new Map();
        this.pending = new Set();
        this.bind = this.bind.bind(this);
        this.remeasure = this.remeasure.bind(this);
    }

    start() {
        if (this.observer || !globalThis.MutationObserver || !globalThis.ResizeObserver
            || !globalThis.IntersectionObserver || !globalThis.CSS?.supports('content-visibility', 'auto')
            || !CSS.supports('contain-intrinsic-height', 'auto 1px')) return;
        this.observer = new MutationObserver(records => this.collect(records));
        if (this.changed) this.events.on(this.changed, this.bind);
        this.bind();
    }

    bind() {
        const chat = document.getElementById('chat');
        const chatId = this.getCurrentChatId();
        if (chat && chat === this.chat && chatId != null && chatId === this.chatId) return;
        this.observer.disconnect();
        this.reset();
        this.chatId = chatId;
        this.chat = chat;
        if (!this.chat) return;
        for (const row of this.chat.children) if (row.matches(ROW)) this.rows.add(row);
        this.observer.observe(this.chat, { childList: true });
        this.updateMode();
    }

    updateMode() {
        if (this.rows.size < MIN_MESSAGES) {
            if (this.resize) {
                this.observer.disconnect();
                this.releaseMeasurements();
                this.observer.observe(this.chat, { childList: true });
            }
            return;
        }
        if (this.resize) return;
        for (const event of this.edits) this.events.on(event, this.onEdit);
        this.visibility = new IntersectionObserver((entries, observer) => {
            if (observer !== this.visibility) return;
            for (const entry of entries) {
                const state = this.tracked.get(entry.target);
                if (!state || state.row === this.tail) continue;
                state.distant = !entry.isIntersecting;
                this.pending.add(entry.target);
            }
            this.schedule();
        }, { root: this.chat, rootMargin: '800px 0px' });
        this.resize = new ResizeObserver((entries, observer) => {
            if (observer !== this.resize) return;
            for (const { target, contentRect } of entries) {
                if (target === this.chat) {
                    const previous = this.width;
                    this.width = contentRect.width;
                    if (previous != null && previous !== this.width) this.remeasure();
                    continue;
                }
                const state = this.tracked.get(target);
                if (!state || state.row === this.tail) continue;
                if (state.applied && state.width !== contentRect.width) this.updated.add(state.row);
                state.width = contentRect.width;
                state.height = contentRect.height;
                this.pending.add(target);
            }
            this.schedule();
        });
        this.resize.observe(this.chat);
        document.fonts?.addEventListener('loadingdone', this.remeasure);
        document.fonts?.addEventListener('loadingerror', this.remeasure);
        this.tail = this.lastMessage();
        for (const row of this.rows) this.updated.add(row);
        this.schedule();
    }

    lastMessage() {
        let row = this.chat.lastElementChild;
        while (row && !this.rows.has(row)) row = row.previousElementSibling;
        return row;
    }

    collect(records) {
        let structural = false;
        for (const { target, addedNodes, removedNodes } of records) {
            if (target !== this.chat) {
                const row = target.closest?.(ROW);
                if (row && row !== this.tail && this.rows.has(row) && (target === row
                    || target.matches('.mes_block') || target.closest('.mes_text'))) this.updated.add(row);
                continue;
            }
            for (const row of removedNodes) {
                if (!this.rows.delete(row)) continue;
                this.updated.add(row);
                structural = true;
            }
            for (const row of addedNodes) {
                if (!row.matches?.(ROW) || row.parentElement !== this.chat) continue;
                this.rows.add(row);
                this.updated.add(row);
                structural = true;
            }
        }
        if (structural) {
            this.updateMode();
            if (!this.resize) { this.updated.clear(); return; }
            const tail = this.lastMessage();
            if (tail !== this.tail) {
                if (this.tail) this.updated.add(this.tail);
                this.tail = tail;
                if (tail) {
                    if (this.observed.delete(tail)) this.observer.observe(tail, { childList: true });
                    this.updated.add(tail);
                }
            }
        }
        this.schedule();
    }

    remeasure() {
        for (const { row } of this.tracked.values()) this.updated.add(row);
        this.schedule();
    }

    schedule() {
        if (this.scrollActivity?.active) return;
        if (!this.resize || this.job || !(this.updated.size || this.changes.size || this.pending.size)) return;
        const job = this.job = new AbortController();
        void this.scheduler.schedule(deadline => this.flush(deadline), {
            priority: 3, signal: job.signal,
        }).then(() => {
            if (this.job !== job) return;
            this.job = null;
            this.schedule();
        }).catch(error => {
            if (this.job === job) this.job = null;
            if (error?.name !== 'AbortError') console.debug('[CloudMoon] 聊天渲染调度失败', error);
        });
    }

    flush(deadline) {
        if (this.scrollActivity?.active) return;
        if (!this.changes.size) {
            for (const row of this.updated) {
                if (this.changes.size >= ROW_BATCH || performance.now() >= deadline) break;
                this.updated.delete(row);
                const historical = row !== this.tail && row.parentElement === this.chat && this.rows.has(row);
                if (historical && !this.observed.has(row)) {
                    this.observer.observe(row, { childList: true, subtree: true });
                    this.observed.add(row);
                }
                const text = historical ? row.querySelector(TEXT) : null;
                this.changes.set(row, isPlain(text, row, this.tracked.get(text)) ? text : null);
            }
        }
        for (const [row, text] of this.changes) {
            if (performance.now() >= deadline) return;
            this.changes.delete(row);
            if (this.updated.has(row)) continue;
            const previous = this.byRow.get(row);
            if (previous) {
                this.resize.unobserve(previous);
                this.visibility.unobserve(previous);
                this.pending.delete(previous);
                restore(previous, this.tracked.get(previous));
                this.tracked.delete(previous);
                this.byRow.delete(row);
            }
            if (!text || text.style.contentVisibility || text.style.containIntrinsicHeight) continue;
            this.byRow.set(row, text);
            this.tracked.set(text, { row, distant: false, height: 0, hadStyle: text.hasAttribute('style') });
            this.resize.observe(text);
            this.visibility.observe(text);
        }
        let remaining = STYLE_BATCH;
        for (const text of this.pending) {
            if (remaining-- <= 0 || performance.now() >= deadline) break;
            this.pending.delete(text);
            const state = this.tracked.get(text);
            if (state?.distant && state.height > 0 && !this.updated.has(state.row)) {
                if (!state.applied && (text.style.contentVisibility || text.style.containIntrinsicHeight)) continue;
                if (state.applied && (text.style.contentVisibility !== 'auto' || text.style.containIntrinsicHeight !== state.applied)) continue;
                text.style.containIntrinsicHeight = 'auto ' + state.height + 'px';
                state.applied = text.style.containIntrinsicHeight;
                text.style.contentVisibility = 'auto';
            } else restore(text, state);
        }
    }

    releaseMeasurements() {
        if (this.resize) {
            for (const event of this.edits) this.events.removeListener(event, this.onEdit);
        }
        this.job?.abort();
        this.resize?.disconnect();
        this.visibility?.disconnect();
        document.fonts?.removeEventListener('loadingdone', this.remeasure);
        document.fonts?.removeEventListener('loadingerror', this.remeasure);
        for (const [text, state] of this.tracked) restore(text, state);
        this.tracked.clear();
        this.byRow = new WeakMap();
        this.observed = new WeakSet();
        this.changes.clear();
        this.updated.clear();
        this.pending.clear();
        this.resize = this.visibility = this.job = this.tail = this.width = null;
    }

    reset() {
        this.releaseMeasurements();
        this.rows.clear();
        this.chatId = this.chat = null;
    }

    stop() {
        if (!this.observer) return;
        this.observer.disconnect();
        this.observer = null;
        if (this.changed) this.events.removeListener(this.changed, this.bind);
        this.reset();
    }
}
