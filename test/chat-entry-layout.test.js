import test from 'node:test';
import assert from 'node:assert/strict';
import { observeEntryLayout } from '../modules/chat-entry-layout.js';

test('late image and viewport changes coalesce, recheck ownership and stop after cleanup', t => {
    let notify, frame, writes = 0, queued = 0, disconnected = 0;
    for (const [name, value] of Object.entries({
        ResizeObserver: class { constructor(callback) { notify = callback; } observe() {} disconnect() { disconnected++; } },
        requestAnimationFrame(callback) { queued++; frame = callback; return 7; },
        cancelAnimationFrame(id) { assert.equal(id, 7); frame = null; },
    })) {
        const previous = globalThis[name];
        globalThis[name] = value;
        t.after(() => { if (previous === undefined) delete globalThis[name]; else globalThis[name] = previous; });
    }
    const tail = { isConnected: true };
    const chatElement = { scrollHeight: 900, clientHeight: 400, scrollTop: 100,
        querySelector: () => tail, contains: node => node === tail };
    const powerUser = { auto_scroll_chat_to_bottom: false };
    const scrollActivity = { getFollow: () => true };
    const optimizer = { started: true, chatElement, chat: [{}], powerUser, scrollActivity, scrollToBottom() { writes++; } };
    let id = 'a';
    optimizer.getCurrentChatId = () => id;
    const stop = observeEntryLayout(chatElement, 0, optimizer);
    notify(); notify(); frame();
    assert.equal(queued, 1);
    assert.equal(writes, 1);
    notify(); id = 'b'; frame();
    assert.equal(writes, 1, 'same-length chat switched between callback and paint');
    id = 'a';
    notify(); powerUser.auto_scroll_chat_to_bottom = true; frame();
    powerUser.auto_scroll_chat_to_bottom = false;
    notify(); scrollActivity.reader = true; frame();
    scrollActivity.reader = false;
    notify(); scrollActivity.userActive = true; frame();
    assert.equal(writes, 1);
    notify(); stop(); notify();
    assert.equal(frame, null);
    assert.equal(disconnected, 1);
});
