export async function openManual() {
    const { openManual: show } = await import('./manual.js');
    return show();
}

// Only watch newly added popup roots after the user opens extension management.
// No permanent observer, subtree scan or delegated document listener.
export class ManualEntry {
    constructor(documentRef = globalThis.document) {
        this.document = documentRef;
        this.onOpen = () => this.watch();
    }
    start() {
        if (this.trigger) return;
        this.trigger = this.document.getElementById('extensions_details');
        this.trigger?.addEventListener('click', this.onOpen);
    }
    watch() {
        this.finishWatch();
        const folder = decodeURIComponent(new URL(import.meta.url).pathname.match(/\/third-party\/([^/]+)\//)?.[1] ?? '');
        if (!folder) return;
        const selector = `.extension_block[data-name="/${CSS.escape(folder)}"]`;
        const insert = root => {
            const row = root.matches?.(selector) ? root : root.querySelector?.(selector);
            const actions = row?.querySelector('.extension_actions');
            if (!actions) return false;
            if (!actions.querySelector('[data-cloudmoon-manual]')) {
                const button = this.document.createElement('button');
                button.type = 'button'; button.className = 'menu_button cla-manual-button';
                button.dataset.cloudmoonManual = ''; button.textContent = '说明书';
                button.addEventListener('click', () => { void openManual().catch(error => globalThis.toastr?.error?.(error.message)); });
                actions.append(button);
                this.buttons ??= new Set(); this.buttons.add(button);
                for (const old of this.buttons) if (!old.isConnected) this.buttons.delete(old);
            }
            return true;
        };
        if (insert(this.document)) return;
        this.observer = new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) {
                if (insert(node)) { this.finishWatch(); return; }
            }
        });
        this.observer.observe(this.document.body, { childList: true });
        this.timer = setTimeout(() => this.finishWatch(), 4000);
    }
    finishWatch() {
        this.observer?.disconnect(); this.observer = null;
        clearTimeout(this.timer); this.timer = null;
    }
    stop() {
        this.finishWatch();
        this.trigger?.removeEventListener('click', this.onOpen); this.trigger = null;
        for (const button of this.buttons ?? []) button.remove();
        this.buttons?.clear();
    }
}
