const PANELS = '#rm_api_block, #AdvancedFormatting, #WorldInfo, #user-settings-block, #Backgrounds, #rm_extensions_block, #PersonaManagement';
const INSTANT = 'cla-instant-drawer';

export class TopDrawerSpeed {
    constructor({ toggleDrawer, documentRef = globalThis.document } = {}) {
        this.toggleDrawer = toggleDrawer;
        this.document = documentRef;
        this.beforeClick = this.beforeClick.bind(this);
    }

    start() {
        if (this.navbar) return true;
        const navbar = this.document?.getElementById('top-settings-holder');
        if (!navbar || typeof this.toggleDrawer !== 'function' || typeof globalThis.jQuery !== 'function') return false;
        this.panels = [...navbar.querySelectorAll(`:scope > .drawer > .drawer-content:is(${PANELS})`)];
        if (!this.panels.length) return false;
        this.navbar = navbar;
        for (const panel of this.panels) panel.classList.add(INSTANT);
        navbar.addEventListener('click', this.beforeClick, true);
        return true;
    }

    beforeClick(event) {
        if (event.defaultPrevented) return;
        const toggle = event.target?.closest?.('.drawer-toggle');
        if (toggle?.parentElement?.parentElement !== this.navbar) return;
        const panel = toggle.parentElement.querySelector(`:scope > .${INSTANT}.closedDrawer`);
        if (!panel) return;
        // An extension can close a native drawer with an inline display:none.
        // An explicit reopen should return display control to the host classes.
        if (panel.style.display === 'none') panel.style.removeProperty('display');
        const open = [...this.document.querySelectorAll('.openDrawer:not(.pinnedOpen)')];
        if (!open.every(drawer => this.panels.includes(drawer))) return;
        // The host closes an already-open drawer synchronously. Close the old
        // one first so the clicked drawer's native handler skips its delay.
        for (const drawer of open) {
            const previous = drawer.parentElement.querySelector(':scope > .drawer-toggle');
            if (previous) void this.toggleDrawer.call(globalThis.jQuery(previous));
        }
    }

    stop() {
        this.navbar?.removeEventListener('click', this.beforeClick, true);
        for (const panel of this.panels ?? []) panel.classList.remove(INSTANT);
        this.navbar = this.panels = null;
    }
}
