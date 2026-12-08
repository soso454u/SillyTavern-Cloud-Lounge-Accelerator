import test from 'node:test';
import assert from 'node:assert/strict';
import { IosTouchRecovery, releaseTouchFocus } from '../modules/ios-touch-recovery.js';
import { normalizeSettings } from '../settings.js';

function fixture() {
    let time = 0, blurs = 0, cleared = 0;
    const listeners = new Map(), selection = {
        isCollapsed: false, rangeCount: 1,
        removeAllRanges() { cleared++; this.isCollapsed = true; },
    };
    const body = { append(element) { element.isConnected = true; } };
    const doc = { body, getSelection: () => selection, createElement: () => button, elementFromPoint: () => button };
    const styles = new Map();
    const button = {
        style: { setProperty(name, value, priority) { styles.set(name, { value, priority }); } },
        isConnected: false, contains: element => element === button,
        addEventListener(type, listener, options) { assert.equal(options.passive, true); listeners.set(type, listener); },
        removeEventListener(type, listener) { assert.equal(listeners.get(type), listener); listeners.delete(type); },
        remove() { this.isConnected = false; },
        blur() { doc.activeElement = body; },
    };
    const input = {
        localName: 'textarea', value: '未发送的草稿', matches: () => true,
        blur() { blurs++; doc.activeElement = body; },
    };
    doc.activeElement = input;
    const feature = new IosTouchRecovery({ documentRef: doc, now: () => time });
    const emit = (type, overrides = {}) => listeners.get(type)?.({
        isTrusted: true, isPrimary: true, pointerId: 1, button: 0,
        clientX: 100, clientY: 100, pointerType: 'touch', detail: 1, ...overrides,
    });
    return { doc, button, input, feature, listeners, emit, selection, styles, time: value => { time = value; }, blurs: () => blurs, cleared: () => cleared };
}

test('strict opt-in and device-independent mounting with isolated styles', () => {
    assert.equal(normalizeSettings({}).iosTouchRecovery, false);
    assert.equal(normalizeSettings({ iosTouchRecovery: 'true' }).iosTouchRecovery, false);
    assert.equal(normalizeSettings({ iosTouchRecovery: true }).iosTouchRecovery, true);
    const f = fixture();
    assert.equal(f.feature.start(), true);
    assert.equal(f.button.id, 'cla-ios-touch-recovery');
    for (const [name, value] of Object.entries({ all: 'initial', position: 'fixed', 'z-index': '2147483647', display: 'inline-flex', visibility: 'visible', opacity: '1', 'pointer-events': 'auto' })) {
        assert.deepEqual(f.styles.get(name), { value, priority: 'important' });
    }
    assert.equal(f.blurs(), 0);
});

test('short trusted tap recovers without click, preserves draft and ignores subsequent native click', () => {
    const f = fixture();
    assert.equal(f.feature.start(), true);
    assert.equal(f.blurs(), 0);
    assert.equal(f.cleared(), 0);
    f.emit('pointerdown'); f.time(100); f.emit('pointerup');
    assert.equal(f.blurs(), 1);
    assert.equal(f.cleared(), 1);
    assert.equal(f.input.value, '未发送的草稿');
    assert.equal(f.button.textContent, '已尝试恢复');
    f.emit('click');
    assert.deepEqual(f.feature.getLifecycleDiagnostics(), { mounted: true, attempts: 1, lastResult: { blurred: 1, selectionsCleared: 1 } });
});

test('no recovery from untrusted events, long press, drag, cancellation, mismatched pointer, or release outside', () => {
    for (const action of [
        f => { f.emit('pointerdown', { isTrusted: false }); f.emit('pointerup'); },
        f => { f.emit('pointerdown'); f.emit('pointerup', { isTrusted: false }); },
        f => { f.emit('pointerdown'); f.time(701); f.emit('pointerup'); },
        f => { f.emit('pointerdown'); f.emit('pointermove', { clientX: 130 }); f.emit('pointerup'); },
        f => { f.emit('pointerdown'); f.emit('pointercancel'); f.emit('pointerup'); },
        f => { f.emit('pointerdown'); f.emit('lostpointercapture'); f.emit('pointerup'); },
        f => { f.emit('pointerdown'); f.emit('pointerup', { pointerId: 2 }); },
        f => { f.emit('pointerdown'); f.emit('pointerup', { clientX: 130 }); },
        f => { f.emit('pointerdown'); f.doc.elementFromPoint = () => ({}); f.emit('pointerup'); },
        f => { f.emit('pointerdown', { isPrimary: false }); f.emit('pointerup'); },
        f => { f.emit('pointerup'); },
        f => { f.emit('click', { detail: 0, pointerType: '', isTrusted: false }); },
    ]) {
        const f = fixture(); f.feature.start(); action(f);
        assert.equal(f.feature.attempts, 0);
        assert.equal(f.blurs(), 0);
        assert.equal(f.cleared(), 0);
    }
});

test('keyboard accessibility activation works and stop fully removes local handlers', () => {
    const f = fixture();
    f.feature.start();
    const count = f.listeners.size;
    f.feature.start();
    assert.equal(f.listeners.size, count);
    f.emit('click', { detail: 0, pointerType: '' });
    assert.equal(f.feature.attempts, 1);
    f.emit('pointerdown');
    f.feature.stop(); f.feature.stop();
    assert.equal(f.listeners.size, 0);
    assert.equal(f.feature.getLifecycleDiagnostics().mounted, false);
    f.feature.start();
    f.emit('pointerup');
    assert.equal(f.feature.attempts, 1);
    assert.equal(f.listeners.size, count);
});

test('only the focused same-origin iframe is examined; cross-origin frame remains safe', () => {
    const f = fixture();
    let childBlur = 0, childClear = 0, frameBlur = 0;
    const frame = {
        localName: 'iframe', matches: () => true, blur() { frameBlur++; },
        contentDocument: {
            activeElement: { matches: () => true, blur() { childBlur++; } },
            getSelection: () => ({ isCollapsed: false, rangeCount: 1, removeAllRanges() { childClear++; } }),
        },
    };
    f.doc.activeElement = f.button;
    assert.deepEqual(releaseTouchFocus(f.doc, f.button, frame), { blurred: 2, selectionsCleared: 2 });
    assert.equal(childBlur, 1);
    assert.equal(childClear, 1);
    assert.equal(frameBlur, 0);
    const restricted = { localName: 'iframe', matches: () => true, blur() { frameBlur++; }, get contentDocument() { throw new Error('cross-origin'); } };
    f.doc.activeElement = restricted;
    assert.doesNotThrow(() => releaseTouchFocus(f.doc, f.button));
    assert.equal(frameBlur, 1);
});
