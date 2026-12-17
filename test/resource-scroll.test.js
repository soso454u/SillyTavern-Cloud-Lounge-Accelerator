import test from 'node:test';
import assert from 'node:assert/strict';
import { captureAnchor, restoreAnchor, rememberScroll } from '../ui/resource-scroll.js';

test('file scrolling measures each visible candidate once and handles folders with no keyed row', () => {
    let reads = 0;
    const row = { dataset: { path: 'item' }, getBoundingClientRect() { reads++; return { top: 15, bottom: 40 }; } };
    const panel = { fileRows: { children: [{ dataset: {} }, row] },
        fileScroll: { scrollTop: 40, getBoundingClientRect: () => ({ top: 10 }) }, anchors: new Map() };
    const anchor = captureAnchor(panel);
    assert.deepEqual(anchor, { key: 'item', offset: 5, scroll: 40 });
    assert.equal(reads, 1);
    panel.fileRows.children.pop();
    restoreAnchor(panel);
    assert.equal(panel.fileScroll.scrollTop, 0);
    restoreAnchor(panel, anchor);
    assert.equal(panel.fileScroll.scrollTop, 40);
    for (let i = 0; i < 50; i++) { panel.renderedFolder = 'folder-' + i; rememberScroll(panel); }
    assert.equal(panel.anchors.size, 32);
});
