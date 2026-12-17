import assert from 'node:assert/strict';
import test from 'node:test';
import { installSwipeGuard } from '../modules/chat-swipe-guard.js';

function setup(t) {
    const handlers = new Map();
    const oldDocument = globalThis.document, oldElement = globalThis.Element;
    globalThis.document = {
        addEventListener(type, handler, options) {
            if (type.startsWith('touch')) assert.ok(options.passive);
            assert.ok(!handlers.has(type));
            handlers.set(type, handler);
        },
        removeEventListener(type, handler) { if (handlers.get(type) === handler) handlers.delete(type); },
    };
    globalThis.Element = class { closest() { return true; } };
    t.after(() => { globalThis.document = oldDocument; globalThis.Element = oldElement; });
    const target = new Element();
    const touch = (type, x, y) => handlers.get(type)({ target, touches: [{ clientX: x, clientY: y }] });
    const click = () => {
        let prevented = false;
        handlers.get('click')({ target, preventDefault() { prevented = true; }, stopImmediatePropagation() {} });
        return prevented;
    };
    return { handlers, touch, click };
}

test('vertical history swipe suppresses only the subsequent arrow click and releases all bindings', t => {
    const f = setup(t);
    const stop = installSwipeGuard();
    f.touch('touchstart', 10, 80); f.touch('touchmove', 10, 10); f.touch('touchend');
    assert.equal(f.click(), true);
    stop();
    assert.equal(f.handlers.size, 0);
    const restart = installSwipeGuard();
    assert.equal(f.click(), false);
    restart();
});

test('horizontal swipes and taps retain native button actions', t => {
    const f = setup(t);
    const stop = installSwipeGuard();
    f.touch('touchstart', 5, 20); f.touch('touchmove', 85, 20); f.touch('touchend');
    assert.equal(f.click(), false);
    f.touch('touchstart', 5, 20); f.touch('touchend');
    assert.equal(f.click(), false);
    stop();
});
