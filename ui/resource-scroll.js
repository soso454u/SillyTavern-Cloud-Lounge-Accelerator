export function rememberScroll(panel) {
    const key = panel.renderedFolder;
    if (!key || !panel.fileScroll) return;
    panel.anchors.set(key, panel.pendingAnchor ?? captureAnchor(panel));
    if (panel.anchors.size > 32) panel.anchors.delete(panel.anchors.keys().next().value);
}

export function captureAnchor(panel) {
    const scroller = panel.fileScroll;
    const top = scroller.getBoundingClientRect().top;
    for (const row of panel.fileRows.children) {
        if (!row.dataset.path) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom >= top) return { scroll: scroller.scrollTop, key: row.dataset.path, offset: rect.top - top };
    }
    return { scroll: scroller.scrollTop };
}

export function restoreAnchor(panel, anchor) {
    const scroller = panel.fileScroll;
    const row = anchor?.key && Array.prototype.find.call(panel.fileRows.children, item => item.dataset.path === anchor.key);
    scroller.scrollTop = row ? scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
        : anchor?.scroll ?? 0;
}

export function changeFileView(panel, view) {
    if (panel.characterView === view) return;
    const anchor = captureAnchor(panel);
    panel.characterView = view;
    panel.fileRows.classList.toggle('is-grid', view === 'grid');
    for (const control of panel.fileActions.querySelectorAll('[data-character-view]')) {
        const selected = control.dataset.characterView === view;
        control.setAttribute('aria-pressed', String(selected));
        if (selected) control.focus({ preventScroll: true });
    }
    restoreAnchor(panel, anchor);
}
