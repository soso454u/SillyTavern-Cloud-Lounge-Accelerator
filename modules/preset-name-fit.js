const TEXT = ':scope > .completion_prompt_manager_prompt_name > :is(a, span[title]:not(.fa-solid))';

// Only the name's text gets an inline font size. The native row, icons,
// controls and token columns keep their normal theme sizing.
export class PresetNameFit {
    constructor(list, getRows) {
        this.list = list; this.getRows = getRows; this.win = list.ownerDocument.defaultView;
        this.saved = new Map(); this.pending = new Set(); this.all = false;
        this.onFonts = () => this.request();
        list.ownerDocument.fonts?.addEventListener('loadingdone', this.onFonts);
        if (this.win.ResizeObserver) {
            this.observer = new this.win.ResizeObserver(([entry]) => {
                const width = entry.contentRect.width;
                if (width > 0 && width !== this.width) { this.width = width; this.request(); }
            });
            this.observer.observe(list);
        }
    }
    request(rows) {
        if (!this.list) return;
        if (!rows) this.all = true;
        else for (const row of rows) if (row) this.pending.add(row);
        if (this.frame) return;
        this.frame = this.win.requestAnimationFrame(() => {
            this.frame = null;
            const rows = this.all ? this.getRows().values() : this.pending;
            this.all = false;
            this.fit(rows); this.pending.clear();
        });
    }
    restore(text, saved) {
        if (saved.value) text.style.setProperty('font-size', saved.value, saved.priority);
        else text.style.removeProperty('font-size');
        if (!saved.hadStyle && !text.style.length) text.removeAttribute('style');
    }
    fit(rows) {
        const texts = [];
        for (const [text, saved] of this.saved) if (!text.isConnected || !this.list.contains(text)) {
            this.restore(text, saved); this.saved.delete(text);
        }
        for (const row of rows) {
            if (!row.isConnected || row.hidden || row.style.display === 'none'
                || row.hasAttribute('data-cla-preset-filtered')
                || row.classList.contains('cla-preset-fold-hidden')
                || row.classList.contains('completion_prompt_manager_prompt_invisible')) continue;
            const text = row.querySelector(TEXT);
            if (!text) continue;
            const saved = this.saved.get(text);
            if (saved) this.restore(text, saved);
            texts.push(text);
        }
        // Batch baseline writes, then reads, then size writes. No per-row
        // binary search or scroll listener; only visible names are measured.
        let sizes = texts.map(text => ({ text, size: parseFloat(this.win.getComputedStyle(text).fontSize), width: text.clientWidth, natural: text.scrollWidth }));
        for (let pass = 0; pass < 3; pass++) {
            const changes = sizes.filter(({ width, natural }) => width > 0 && natural > width);
            for (const { text, size, width, natural } of changes) {
                if (!this.saved.has(text)) this.saved.set(text, { value: text.style.getPropertyValue('font-size'), priority: text.style.getPropertyPriority('font-size'), hadStyle: text.hasAttribute('style') });
                text.style.setProperty('font-size', `${Math.max(0.01, size * Math.max(0.1, width - 1) / natural)}px`, 'important');
            }
            if (!changes.length) break;
            sizes = changes.map(({ text }) => ({ text, size: parseFloat(this.win.getComputedStyle(text).fontSize), width: text.clientWidth, natural: text.scrollWidth }));
        }
        for (const text of texts) if (this.saved.has(text) && !text.style.getPropertyPriority('font-size')) this.saved.delete(text);
    }
    destroy() {
        this.win.cancelAnimationFrame(this.frame); this.observer?.disconnect();
        this.list.ownerDocument.fonts?.removeEventListener('loadingdone', this.onFonts);
        for (const [text, saved] of this.saved) this.restore(text, saved);
        this.saved.clear(); this.pending.clear(); this.list = this.getRows = null;
    }
}
