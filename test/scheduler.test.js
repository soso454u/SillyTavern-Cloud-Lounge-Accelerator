import test from 'node:test';
import assert from 'node:assert/strict';

import { FrameScheduler } from '../utils/scheduler.js';
import { calculateInsertionIndex, findDirectListItem } from '../utils/drag-engine.js';

test('runs higher-priority queued work first', async () => {
    const callbacks = [];
    globalThis.requestAnimationFrame = callback => {
        callbacks.push(callback);
        return callbacks.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    const scheduler = new FrameScheduler();
    const order = [];
    const low = scheduler.schedule(() => order.push('low'), { priority: 4 });
    const high = scheduler.schedule(() => order.push('high'), { priority: 0 });
    callbacks.shift()(0);
    await Promise.all([low, high]);
    assert.deepEqual(order, ['high', 'low']);
    scheduler.destroy();
});

test('a delayed animation frame leaves remaining background work for the next frame', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const callbacks = [];
    globalThis.requestAnimationFrame = callback => {
        callbacks.push(callback);
        return callbacks.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    const scheduler = new FrameScheduler();
    t.after(() => scheduler.destroy());
    const order = [];
    const background = scheduler.schedule(() => order.push('background'), { priority: 3 });
    const chat = scheduler.schedule(deadline => {
        order.push('chat');
        assert.ok(deadline - now < 5);
        now += 5;
    }, { priority: 1 });

    now = 45;
    callbacks.shift()(45);
    await chat;
    assert.deepEqual(order, ['chat']);
    now = 62;
    callbacks.shift()(62);
    await background;
    assert.deepEqual(order, ['chat', 'background']);
});

test('background work waits when foreground work has used its share of the frame', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const callbacks = [];
    globalThis.requestAnimationFrame = callback => callbacks.push(callback);
    globalThis.cancelAnimationFrame = () => {};
    const scheduler = new FrameScheduler();
    t.after(() => scheduler.destroy());
    const foreground = scheduler.schedule(deadline => { now = deadline - 1; }, { priority: 1 });
    const background = scheduler.schedule(deadline => deadline - now, { priority: 3 });
    callbacks.shift()(0);
    await foreground;
    assert.equal(scheduler.pendingCount, 1);
    now = 16;
    callbacks.shift()(16);
    assert.ok(await background < 6);
});

test('completed scheduled tasks detach their abort listener from a longer-lived signal', async t => {
    const callbacks = [];
    globalThis.requestAnimationFrame = callback => { callbacks.push(callback); return callbacks.length; };
    globalThis.cancelAnimationFrame = () => {};
    const scheduler = new FrameScheduler();
    t.after(() => scheduler.destroy());
    const controller = new AbortController();
    let callbacksAttached = 0, callbacksRemoved = 0;
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = (type, callback, options) => {
        if (type === 'abort') callbacksAttached++;
        return add(type, callback, options);
    };
    controller.signal.removeEventListener = (type, callback, options) => {
        if (type === 'abort') callbacksRemoved++;
        return remove(type, callback, options);
    };
    const result = scheduler.schedule(() => 'done', { signal: controller.signal });
    callbacks.shift()(0);
    assert.equal(await result, 'done');
    assert.equal(callbacksAttached, 1);
    assert.equal(callbacksRemoved, 1);
    assert.deepEqual(scheduler.getDiagnostics().pendingByPriority, [0, 0, 0, 0, 0]);
});

test('aborted queued work is removed immediately instead of retaining its callback until a frame', async t => {
    const callbacks = [];
    globalThis.requestAnimationFrame = callback => { callbacks.push(callback); return callbacks.length; };
    globalThis.cancelAnimationFrame = () => {};
    const scheduler = new FrameScheduler();
    t.after(() => scheduler.destroy());
    const controller = new AbortController();
    const result = scheduler.schedule(() => assert.fail('aborted work must not run'), { signal: controller.signal });
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    assert.equal(scheduler.pendingCount, 0);
    assert.deepEqual(scheduler.getDiagnostics().pendingByPriority, [0, 0, 0, 0, 0]);
    callbacks.shift()?.(0);
});

test('hidden background queues have no timer/frame; visibility resumes them and idle removes its listener', async t => {
    const frames = new Map(), listeners = new Map();
    let id = 0;
    t.mock.method(globalThis, 'setTimeout', () => assert.fail('background work must not poll hidden pages'));
    globalThis.requestAnimationFrame = callback => { frames.set(++id, callback); return id; };
    globalThis.cancelAnimationFrame = handle => frames.delete(handle);
    const documentRef = {
        hidden: true,
        addEventListener: (name, callback) => listeners.set(name, callback),
        removeEventListener: name => listeners.delete(name),
    };
    const scheduler = new FrameScheduler({ documentRef });
    t.after(() => scheduler.destroy());
    let calls = 0;
    const pending = scheduler.schedule(() => calls++, { priority: 3 });
    assert.equal(frames.size, 0);
    assert.equal(calls, 0);
    assert.equal(listeners.size, 1);
    documentRef.hidden = false;
    listeners.get('visibilitychange')();
    const [handle, callback] = frames.entries().next().value;
    frames.delete(handle); callback(0);
    await pending;
    assert.equal(calls, 1);
    assert.equal(frames.size, 0);
    assert.equal(listeners.size, 0);
});

test('queued cancellation while hidden releases callback and visibility entrance immediately', async () => {
    const documentRef = new EventTarget();
    documentRef.hidden = true;
    const scheduler = new FrameScheduler({ documentRef });
    const controller = new AbortController();
    const pending = scheduler.schedule(() => assert.fail('cancelled'), { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(scheduler.getDiagnostics().visibilityListener, false);
    assert.equal(scheduler.pendingCount, 0);
    scheduler.destroy(); scheduler.destroy();
});

test('calculates a single DOM insertion point from item midpoints', () => {
    const rects = [
        { top: 0, height: 40 },
        { top: 40, height: 40 },
        { top: 80, height: 40 },
    ];
    assert.equal(calculateInsertionIndex(rects, 10, 1), 0);
    assert.equal(calculateInsertionIndex(rects, 70, 0), 2);
    assert.equal(calculateInsertionIndex(rects, 140, 1), 3);
});

test('resolves a nested drag handle to the matching direct list item', () => {
    const list = {};
    const item = { parentElement: list, matches: selector => selector === '*' || selector === '.entry' };
    const wrapper = { parentElement: item, matches: () => false };
    const handle = { parentElement: wrapper, matches: () => false };
    assert.equal(findDirectListItem(handle, list, '*'), item);
    assert.equal(findDirectListItem(handle, list, '.entry'), item);
    assert.equal(findDirectListItem(handle, list, '.missing'), null);
});
