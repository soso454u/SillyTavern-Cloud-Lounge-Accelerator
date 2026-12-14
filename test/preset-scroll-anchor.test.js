import test from 'node:test';
import assert from 'node:assert/strict';
import { preservePresetAnchor } from '../modules/preset-scroll-anchor.js';

test('preset folding compensates once without a delayed frame that can fight native scrolling', () => {
    const styles = new Map();
    const scrolling = {
        scrollTop: 100, parentElement: null,
        style: {
            setProperty: (key, value) => styles.set(key, value),
            getPropertyValue: key => styles.get(key) ?? '',
            getPropertyPriority: () => '',
            removeProperty: key => styles.delete(key),
        },
        getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    };
    const anchor = {
        isConnected: true, parentElement: scrolling, top: 100,
        getBoundingClientRect() { return { top: this.top, bottom: this.top + 40 }; },
    };
    const document = {
        scrollingElement: scrolling,
        defaultView: {
            innerHeight: 800,
            getComputedStyle: () => ({ overflowY: 'auto' }),
            requestAnimationFrame: () => assert.fail('no delayed scroll correction'),
            cancelAnimationFrame: () => assert.fail('no delayed scroll correction'),
        },
    };
    anchor.ownerDocument = document;
    preservePresetAnchor(anchor, () => { anchor.top = 80; });
    assert.equal(scrolling.scrollTop, 80);
    assert.equal(styles.has('overflow-anchor'), false);
});
