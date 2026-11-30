// Shared by grouping, action decoration and selection. Native list rendering
// explicitly invalidates this index. Counts/endpoints also detect replacement
// or insertion outside that hook, without another MutationObserver.
export class PresetRowIndex {
    get(list) {
        if (!list?.isConnected) { this.clear(); return new Map(); }
        if (this.list !== list || this.count !== list.childElementCount
            || (this.first && this.first.parentElement !== list) || (this.last && this.last.parentElement !== list)) {
            this.list = list;
            this.rows = new Map([...list.querySelectorAll(':scope > [data-pm-identifier]')].map(row => [row.dataset.pmIdentifier, row]));
            const rows = [...this.rows.values()];
            this.first = rows[0]; this.last = rows.at(-1);
            this.accept();
        }
        return this.rows;
    }
    // Folder headers/spacers change child count, but never the real row index.
    accept() { this.count = this.list?.childElementCount; }
    clear() { this.list = this.rows = this.first = this.last = null; this.count = -1; }
}
