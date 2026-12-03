const BASE_STYLESHEET = new URL('../dist/style.css', import.meta.url).href;
let styleNode;
let styleOwner;

function mountStyles(css, owner) {
    if (!styleNode?.isConnected) {
        const base = Array.from(document.querySelectorAll('link[rel~="stylesheet"]'))
            .find(link => link.href.split('?')[0] === BASE_STYLESHEET);
        styleNode = document.createElement('style');
        styleNode.id = 'cla-transfer-styles';
        styleNode.textContent = css;
        // Preserve the manifest sheet's position relative to native theme CSS.
        if (base) base.after(styleNode);
        else document.head.append(styleNode);
    }
    styleOwner = owner;
}

// The native wand menu is appended to body. Keep the entry available while
// leaving the transfer, reader and editor implementations off the ready path.
export class TransferMenu {
    constructor(options) {
        this.options = options;
        this.onClick = event => { event.preventDefault(); void this.open(); };
        this.onKey = event => {
            if (event.key === 'Enter' || event.key === ' ') this.onClick(event);
        };
    }

    configure(settings) {
        this.shortcut = settings.transferWandShortcut === true;
        if (!this.shortcut) this.removeShortcut();
        else if (this.started) this.start();
    }

    start() {
        this.started = true;
        if (!this.shortcut || this.observer) return;
        this.observer = new MutationObserver(() => {
            if (!this.menu?.isConnected) this.mount();
        });
        this.observer.observe(document.body, { childList: true });
        this.mount();
    }

    mount() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu || this.menu?.isConnected || document.getElementById('cla-transfer-menu')) return;
        this.menu?.removeEventListener('click', this.onClick);
        this.menu?.removeEventListener('keydown', this.onKey);
        const item = document.createElement('div');
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.id = 'cla-transfer-menu';
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-copy';
        const label = document.createElement('span');
        label.textContent = '条目转移';
        item.append(icon, label);
        item.addEventListener('click', this.onClick);
        item.addEventListener('keydown', this.onKey);
        this.menu = item;
        menu.append(item);
    }

    async open() {
        if (!this.started || this.opening) return;
        const open = this.opening = {};
        try {
            const { TransferTools, transferStyles } = await import('./transfer-tools.js');
            if (this.opening !== open) return;
            mountStyles(transferStyles, this);
            const tools = this.tools = new TransferTools(this.options);
            await tools.open();
        } catch (error) {
            if (this.opening === open) globalThis.toastr?.error?.(error.message || '转移工具暂时不可用', 'CloudMoon · 云月 · 加速');
        } finally {
            if (this.opening === open) {
                this.opening = this.tools = null;
                this.releaseStyles();
            }
        }
    }

    removeShortcut() {
        this.observer?.disconnect();
        this.observer = null;
        this.menu?.removeEventListener('click', this.onClick);
        this.menu?.removeEventListener('keydown', this.onKey);
        this.menu?.remove();
        this.menu = null;
    }

    releaseStyles() {
        if (styleOwner !== this || this.tools) return;
        styleNode?.remove();
        styleNode = styleOwner = null;
    }

    close() {
        this.opening = null;
        const tools = this.tools;
        this.tools = null;
        const closing = tools?.stop();
        if (closing) return closing.then(() => this.releaseStyles());
        this.releaseStyles();
    }

    stop() {
        this.started = false;
        this.removeShortcut();
        return this.close();
    }
}
