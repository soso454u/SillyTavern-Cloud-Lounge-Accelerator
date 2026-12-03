// Narrow, opt-in compatibility for the official Tavern Helper 4.12.2 build.
// Only its uniquely identified jQuery pagehide callback is wrapped. The
// jQuery private event registry is used defensively; unknown builds fail closed.
const VERIFIED_VERSION = '4.12.2';
const VERIFIED_HANDLER = /^\(\)\s*=>\s*\{\s*\$9\.unmount\(\)\s*;?\s*\}$/;

export class TavernHelperPagehideGuard {
    constructor(windowRef = globalThis.window) {
        this.window = windowRef;
        this.patch = null;
    }

    start() {
        if (this.patch?.entry.handler === this.patch?.wrapper && this.patch) return 'active';
        this.stop();
        const w = this.window;
        try {
            if (w?.TavernHelper?.getTavernHelperVersion?.() !== VERIFIED_VERSION) return 'unsupported';
            if (!w.document.getElementById('tavern_helper')?.querySelector('.inline-drawer')) return 'not-ready';

            const jq = w.jQuery ?? w.$;
            if (typeof jq?._data !== 'function') return 'unsupported';
            const handlers = jq._data(w, 'events')?.pagehide;
            if (!Array.isArray(handlers)) return 'no-match';

            const candidates = handlers.filter(entry =>
                entry?.origType === 'pagehide' &&
                !entry.namespace && !entry.selector &&
                typeof entry.handler === 'function' &&
                VERIFIED_HANDLER.test(Function.prototype.toString.call(entry.handler))
            );
            if (candidates.length !== 1) return 'no-match';

            const entry = candidates[0];
            const original = entry.handler;
            // Preserve the registration order, namespace and jQuery GUID.
            // Do not remove/re-add callbacks or alter jQuery's dispatch APIs.
            if (!Object.getOwnPropertyDescriptor(entry, 'handler')?.writable ||
                typeof entry.guid !== 'number' || original.guid !== entry.guid) {
                return 'unsupported';
            }
            function guardedPagehide(event, ...args) {
                // jQuery wraps native PageTransitionEvent in originalEvent.
                // A normal, non-persisted unload still runs the official code.
                if (event?.originalEvent?.persisted === true || event?.persisted === true) return;
                return original.call(this, event, ...args);
            }
            guardedPagehide.guid = original.guid;
            entry.handler = guardedPagehide;
            this.patch = { entry, original, wrapper: guardedPagehide };
            return 'active';
        } catch {
            this.stop();
            return 'unsupported';
        }
    }

    stop() {
        const patch = this.patch;
        this.patch = null;
        // Only undo our own replacement. Never revive a removed callback or
        // overwrite a newer callback installed by another extension.
        if (patch?.entry.handler === patch?.wrapper && patch) {
            try { patch.entry.handler = patch.original; } catch { /* already replaced/frozen */ }
        }
    }
}
