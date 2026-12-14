import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatRendering } from '../modules/chat-rendering.js';

function fixture(t, count) {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous);
        else delete globalThis.getComputedStyle;
    });
    const operations = [];
    globalThis.getComputedStyle = () => {
        operations.push('read');
        now++;
        return { contentVisibility: 'visible', containIntrinsicHeight: 'none', display: 'block', writingMode: 'horizontal-tb', position: 'static' };
    };
    const rendering = new ChatRendering({ eventTypes: {} });
    rendering.byRow = new WeakMap();
    rendering.observed = new WeakSet();
    rendering.chat = {};
    rendering.observer = { observe() {} };
    rendering.resize = { observe() { operations.push('register'); now++; }, unobserve() {} };
    rendering.visibility = { observe() {}, unobserve() {} };
    for (let i = 0; i < count; i++) {
        const text = { classList: { length: 1 }, querySelector() {}, style: {}, hasAttribute() { return false; } };
        const row = { parentElement: rendering.chat, querySelector: selector => selector.startsWith(':scope') ? text : null };
        rendering.rows.add(row);
        rendering.updated.add(row);
    }
    return { rendering, operations, run(budget) { rendering.flush(now + budget); } };
}

test('both phases stop at the deadline and resume the measured batch before new reads', t => {
    const { rendering, operations, run } = fixture(t, 7);
    run(4);
    assert.deepEqual(operations, Array(4).fill('read'));
    assert.equal(rendering.changes.size, 4);
    run(2);
    assert.equal(rendering.tracked.size, 2);
    assert.equal(rendering.changes.size, 2);
    run(10);
    assert.equal(rendering.tracked.size, 4);
    assert.equal(rendering.updated.size, 3);
    run(10);
    assert.equal(rendering.tracked.size, 7);
    assert.deepEqual(operations, [...Array(4).fill('read'), ...Array(4).fill('register'), ...Array(3).fill('read'), ...Array(3).fill('register')]);
});

test('a removed or newly edited row cannot install its stale measurement on a later frame', t => {
    const { rendering, run } = fixture(t, 3);
    run(3);
    const [removed, edited] = rendering.rows;
    rendering.rows.delete(removed);
    rendering.updated.add(removed);
    rendering.updated.add(edited);
    edited.querySelector = () => null;
    run(20);
    run(20);
    assert.equal(rendering.tracked.size, 1);
    assert.equal(rendering.changes.size + rendering.updated.size, 0);
});

test('large batches bound registrations and carry remaining style writes into later frames', t => {
    const { rendering, run } = fixture(t, 100);
    run(1000);
    assert.equal(rendering.tracked.size, 24);
    for (let i = 0; i < 4; i++) run(1000);
    assert.equal(rendering.tracked.size, 100);
    for (const [text, state] of rendering.tracked) {
        Object.assign(state, { height: 32, distant: true });
        rendering.pending.add(text);
    }
    run(0);
    assert.equal(rendering.pending.size, 100);
    run(1000);
    assert.equal(rendering.pending.size, 52);
    run(1000);
    run(1000);
    assert.equal(rendering.pending.size, 0);
    assert.ok([...rendering.tracked.keys()].every(text => text.style.containIntrinsicHeight === 'auto 32px'));
});

test('active scrolling defers style writes without dropping queued measurements', t => {
    const { rendering, run, operations } = fixture(t, 4);
    rendering.scrollActivity = { active: true };
    rendering.schedule();
    assert.equal(rendering.job, undefined);
    run(100);
    assert.equal(rendering.updated.size, 4);
    assert.equal(rendering.tracked.size, 0);
    assert.deepEqual(operations, []);
    rendering.scrollActivity.active = false;
    run(100);
    assert.equal(rendering.tracked.size, 4);
    assert.equal(rendering.updated.size, 0);
});
