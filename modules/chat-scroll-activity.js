const SETTLE_MS = 180;
const TOUCH_MOVE_SLOP = 8;

// Native scrolling always owns geometry. User gestures additionally invalidate
// our delayed positioning; native programmatic scrolls only defer background work.
export class ChatScrollActivity {
    constructor({ getFollow, onIdle, onUserScroll = () => {}, onOwnerChange = () => {}, documentRef = globalThis.document,
        now = () => globalThis.performance.now(), setTimer = (...args) => setTimeout(...args),
        clearTimer = handle => clearTimeout(handle) }) {
        Object.assign(this, { getFollow, onIdle, onUserScroll, onOwnerChange, document: documentRef, now, setTimer, clearTimer });
        this.chat = this.timer = this.touch = null;
        this.started = this.engaged = false;
        this.scrollEvents = this.userEvents = 0;
        this.onScroll = event => { if (event.target === this.chat) this.defer(); };
        this.onScrollEnd = () => this.finish();
        this.onWheel = () => { this.user(); this.defer(); };
        this.onTouch = event => {
            if (event.type === 'touchstart') {
                const touch = event.touches?.length === 1 && event.touches[0];
                this.touch = touch ? { id: touch.identifier, x: touch.clientX, y: touch.clientY } : null;
                return;
            }
            if (event.type === 'touchmove') {
                const touch = event.touches?.length === 1 && event.touches[0];
                if (!this.touch || touch?.identifier !== this.touch.id) return;
                const x = touch.clientX - this.touch.x, y = touch.clientY - this.touch.y;
                if (Math.abs(y) >= Math.abs(x) && Math.hypot(x, y) >= TOUCH_MOVE_SLOP) { this.user(); this.defer(); }
                return;
            }
            this.touch = null;
            if (this.engaged) this.defer();
        };
        this.onVisibilityChange = () => { this.reset(); if (!this.document.hidden && this.started) this.onIdle(); };
    }

    get active() { return this.timer !== null; }
    get userActive() { return this.engaged; }

    user() {
        if (this.engaged) return;
        this.engaged = true; this.userEvents++; this.onUserScroll();
    }

    start(chat) {
        if (this.started) return;
        this.started = true;
        this.document.addEventListener('visibilitychange', this.onVisibilityChange);
        this.reader = this.document.body?.dataset?.fqScrollOwner === 'reader';
        if (globalThis.MutationObserver && this.document.body) {
            this.ownerObserver = new MutationObserver(() => {
                const owned = this.document.body.dataset.fqScrollOwner === 'reader';
                if (owned === this.reader) return;
                this.reader = owned;
                this.reset();
                this.onOwnerChange(owned);
            });
            this.ownerObserver.observe(this.document.body, { attributes: true, attributeFilter: ['data-fq-scroll-owner'] });
        }
        this.bind(chat);
    }

    bind(chat) {
        if (!this.started || chat === this.chat) return;
        const events = this.events();
        for (const [type, handler] of events) this.chat?.removeEventListener(type, handler);
        this.reset(); this.chat = chat;
        for (const [type, handler] of events) this.chat?.addEventListener(type, handler, { passive: true });
    }

    events() {
        return [['scroll', this.onScroll], ['wheel', this.onWheel], ['touchstart', this.onTouch],
            ['touchmove', this.onTouch], ['touchend', this.onTouch], ['touchcancel', this.onTouch], ['scrollend', this.onScrollEnd]];
    }

    defer() {
        if (!this.started || this.document.hidden) return;
        this.scrollEvents++; this.idleAt = this.now() + SETTLE_MS;
        if (this.timer !== null) return;
        const settle = () => {
            const remaining = this.idleAt - this.now();
            if (remaining > 0) { this.timer = this.setTimer(settle, remaining); return; }
            this.finish();
        };
        this.timer = this.setTimer(settle, SETTLE_MS);
    }

    reset() {
        if (this.timer !== null) this.clearTimer(this.timer);
        this.timer = this.touch = null; this.engaged = false;
    }

    finish() {
        if (this.timer !== null) this.clearTimer(this.timer);
        this.timer = null;
        if (this.touch && this.engaged) return;
        this.engaged = false;
        if (this.started) this.onIdle();
    }

    stop() {
        if (!this.started) return;
        this.bind(null); this.started = false;
        this.ownerObserver?.disconnect(); this.ownerObserver = null;
        this.reader = false;
        this.document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }

    getReport() { return { active: this.active, userActive: this.userActive, scrollEvents: this.scrollEvents,
        userEvents: this.userEvents, settleMs: SETTLE_MS }; }
}
