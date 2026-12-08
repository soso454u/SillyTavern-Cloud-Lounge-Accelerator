const MAX_TAP_MS = 700;
const MAX_MOVE = 12;
// The opt-in emergency button must remain usable under third-party theme CSS.
// Inline important declarations only affect this single small control, not the host UI.
const BUTTON_STYLE = {
    all: 'initial', position: 'fixed', top: '38%', right: 'max(8px, env(safe-area-inset-right, 0px))',
    'z-index': '2147483647', display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center',
    'box-sizing': 'border-box', 'min-height': '44px', padding: '6px 10px', 'border-radius': '12px',
    border: '1px solid #b6b6b6', color: '#fff', background: '#343434', 'box-shadow': '0 2px 8px #0005',
    font: '500 13px/1.4 system-ui, sans-serif', 'white-space': 'nowrap',
    visibility: 'visible', opacity: '1', 'pointer-events': 'auto', 'touch-action': 'manipulation',
    'user-select': 'none', '-webkit-user-select': 'none', '-webkit-touch-callout': 'none',
};
const EDITABLE = 'textarea, input, [contenteditable]:not([contenteditable="false"]), iframe';

function clearSelection(doc) {
    try {
        const selection = doc?.getSelection?.();
        if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
        selection.removeAllRanges();
        return true;
    } catch { return false; }
}

function blurElement(element) {
    if (!element || typeof element.blur !== 'function') return false;
    try { element.blur(); return true; }
    catch { return false; }
}

/**
 * Explicit user-requested recovery only. Never synthesize a host click,
 * rewrite a draft, close a dialog, or intercept a page-wide gesture.
 */
export function releaseTouchFocus(doc, button, previousFocus = null) {
    const active = doc.activeElement;
    let blurred = 0, selectionsCleared = 0;
    // Only the previously/currently focused iframe, never traverse the chat.
    const frame = [active, previousFocus].find(element => element?.localName === 'iframe');
    if (frame) {
        try {
            const child = frame.contentDocument;
            const inner = child?.activeElement;
            if (inner?.matches?.(EDITABLE)) blurred += Number(blurElement(inner));
            selectionsCleared += Number(clearSelection(child));
        } catch { /* Cross-origin documents remain untouched. */ }
    }
    if (active === button || active?.matches?.(EDITABLE)) blurred += Number(blurElement(active));
    selectionsCleared += Number(clearSelection(doc));
    return { blurred, selectionsCleared };
}

export class IosTouchRecovery {
    constructor({
        documentRef = globalThis.document,
        now = () => performance.now(),
    } = {}) {
        Object.assign(this, { document: documentRef, now });
        this.attempts = 0;
        this.lastResult = null;
        this.handlers = [];
    }

    start() {
        if (this.button) return true;
        // Explicit opt-in is sufficient; mobile UA / desktop-site spoofing must not hide the button.
        if (!this.document?.body) return false;
        const button = this.document.createElement('button');
        button.type = 'button';
        button.id = 'cla-ios-touch-recovery';
        button.className = 'cla-ios-touch-recovery';
        for (const [name, value] of Object.entries(BUTTON_STYLE)) button.style.setProperty(name, value, 'important');
        button.textContent = '触控恢复';
        button.title = '点击失效时手动尝试恢复；释放焦点和选区，不刷新、不发送';
        this.button = button;
        const listen = (type, handler) => {
            button.addEventListener(type, handler, { passive: true });
            this.handlers.push([type, handler]);
        };
        listen('pointerdown', event => {
            this.gesture = null;
            if (!event.isTrusted || event.isPrimary === false || event.button !== 0) return;
            const focus = this.document.activeElement;
            this.gesture = {
                id: event.pointerId, x: event.clientX, y: event.clientY, at: this.now(),
                focus: focus && typeof WeakRef === 'function' ? new WeakRef(focus) : null,
            };
        });
        listen('pointermove', event => {
            const gesture = this.gesture;
            if (gesture?.id === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > MAX_MOVE) this.gesture = null;
        });
        const cancel = event => {
            if (this.gesture?.id === event.pointerId) this.gesture = null;
        };
        listen('pointercancel', cancel);
        listen('lostpointercapture', cancel);
        listen('pointerup', event => {
            const gesture = this.gesture;
            this.gesture = null;
            if (!event.isTrusted || event.isPrimary === false || event.button !== 0
                || !gesture || gesture.id !== event.pointerId || this.now() - gesture.at > MAX_TAP_MS
                || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > MAX_MOVE) return;
            const hit = this.document.elementFromPoint?.(event.clientX, event.clientY);
            if (hit !== button && !button.contains?.(hit)) return;
            this.recover(gesture.focus?.deref());
        });
        // Keyboard/assistive activation, not the click following a pointerup.
        listen('click', event => {
            if (event.isTrusted && event.detail === 0 && !event.pointerType) this.recover();
        });
        this.document.body.append(button);
        return true;
    }

    recover(previousFocus) {
        if (!this.button?.isConnected) return;
        this.lastResult = releaseTouchFocus(this.document, this.button, previousFocus);
        this.attempts++;
        this.button.textContent = '已尝试恢复';
        this.button.title = '已尝试释放焦点和选区，请再点原来的按钮。如未恢复可再次尝试';
    }

    getLifecycleDiagnostics() {
        return { mounted: Boolean(this.button?.isConnected), attempts: this.attempts, lastResult: this.lastResult };
    }

    stop() {
        this.gesture = null;
        for (const [type, handler] of this.handlers) this.button?.removeEventListener(type, handler);
        this.handlers = [];
        this.button?.remove();
        this.button = null;
    }
}
