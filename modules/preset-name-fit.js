const TEXT = ':scope > .completion_prompt_manager_prompt_name > :is(a, span[title]:not(.fa-solid))';

// Observe visibility in the browser, not with a scroll loop or row rectangles.
// Keep native rows/Sortable intact; only the name text receives a font size.
export class PresetNameFit {
    constructor(list, getRows) {
        this.list = list; this.getRows = getRows; this.win = list.ownerDocument.defaultView;
        this.saved = new Map(); this.pending = new Set(); this.visible = new Set();
        this.measured = new WeakMap(); this.layoutRevision = 0;
        this.onFonts = () => this.invalidateLayout();
        list.ownerDocument.fonts?.addEventListener('loadingdone', this.onFonts);
        if (this.win.IntersectionObserver) {
            this.visibility = new this.win.IntersectionObserver(entries => {
                for (const { target, isIntersecting } of entries) {
                    if (isIntersecting) this.visible.add(target);
                    else this.visible.delete(target);
                }
                this.request(this.visible);
            }, { rootMargin: '80px 0px' });
        }
        if (this.win.ResizeObserver) {
            this.observer = new this.win.ResizeObserver(([entry]) => {
                const width = entry.contentRect.width;
                if (width > 0 && width !== this.width) { this.width = width; this.request(); }
            });
            this.observer.observe(list);
        }
    }
    syncRows() {
        const rows = this.getRows();
        if (rows === this.rows) return;
        this.visibility?.disconnect(); this.visible.clear(); this.pending.clear();
        for (const [text, saved] of this.saved) if (!text.isConnected || !this.list.contains(text)) {
            this.restore(text, saved); this.saved.delete(text);
        }
        this.rows = rows;
        for (const row of rows.values()) this.visibility?.observe(row);
    }
    invalidateLayout() {
        this.layoutRevision++;
        this.request();
    }
    request(rows) {
        if (!this.list) return;
        this.syncRows();
        // Resize/font/fold notifications measure only intersecting rows. The
        // observer schedules newly exposed rows as native scrolling reveals them.
        for (const row of rows || (this.visibility ? this.visible : this.rows.values())) {
            if (row && (!this.visibility || this.visible.has(row))) this.pending.add(row);
        }
        if (this.frame != null || !this.pending.size) return;
        this.frame = this.win.requestAnimationFrame(() => {
            this.frame = null;
            this.fit(this.pending); this.pending.clear();
        });
    }
    restore(text, saved) {
        if (saved.value) text.style.setProperty('font-size', saved.value, saved.priority);
        else text.style.removeProperty('font-size');
        if (!saved.hadStyle && !text.style.length) text.removeAttribute('style');
    }
    fit(rows) {
        const texts = [];
        for (const row of rows) {
            if (!row.isConnected || row.hidden || row.style.display === 'none'
                || row.hasAttribute('data-cla-preset-filtered')
                || row.classList.contains('cla-preset-fold-hidden')
                || row.classList.contains('completion_prompt_manager_prompt_invisible')) continue;
            const text = row.querySelector(TEXT);
            if (!text) continue;
            const key = [text.textContent, this.width, this.layoutRevision];
            const previous = this.measured.get(text);
            if (previous && key.every((value, i) => value === previous[i])) continue;
            this.measured.set(text, key);
            const saved = this.saved.get(text);
            if (saved) this.restore(text, saved);
            texts.push(text);
        }
        // Batch baseline writes, then geometry/style reads, then writes. Read
        // computed font size once per affected text, not once per fitting pass.
        let sizes = texts.map(text => ({ text, size: parseFloat(this.win.getComputedStyle(text).fontSize), width: text.clientWidth, natural: text.scrollWidth }));
        for (let pass = 0; pass < 3; pass++) {
            const changes = sizes.filter(({ width, natural }) => width > 0 && natural > width);
            const next = [];
            for (const { text, size, width, natural } of changes) {
                if (!this.saved.has(text)) this.saved.set(text, { value: text.style.getPropertyValue('font-size'), priority: text.style.getPropertyPriority('font-size'), hadStyle: text.hasAttribute('style') });
                const adjusted = Math.max(0.01, size * Math.max(0.1, width - 1) / natural);
                const value = `${adjusted}px`;
                if (text.style.getPropertyValue('font-size') !== value) text.style.setProperty('font-size', value, 'important');
                next.push({ text, size: adjusted, width });
            }
            if (!changes.length) break;
            sizes = next.map(item => ({ ...item, natural: item.text.scrollWidth }));
        }
        for (const text of texts) if (this.saved.has(text) && !text.style.getPropertyPriority('font-size')) this.saved.delete(text);
    }
    destroy() {
        this.win.cancelAnimationFrame(this.frame); this.frame = null;
        this.observer?.disconnect(); this.visibility?.disconnect();
        this.list.ownerDocument.fonts?.removeEventListener('loadingdone', this.onFonts);
        for (const [text, saved] of this.saved) this.restore(text, saved);
        this.saved.clear(); this.pending.clear(); this.visible.clear(); this.measured = new WeakMap();
        this.list = this.rows = this.getRows = null;
    }
}
