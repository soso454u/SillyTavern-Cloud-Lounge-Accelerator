import test from 'node:test';
import assert from 'node:assert/strict';

import { ChatOptimizer, hasRenderedChatTail } from '../modules/chat-optimizer.js';

function createChatElement(lastId) {
    const listeners = new Map();
    const lastMessage = {
        matches: selector => selector === '.mes[mesid]',
        getAttribute(name) {
            return name === 'mesid' ? String(lastId) : null;
        },
    };
    return {
        scrollHeight: 2400,
        scrollCalls: [],
        lastElementChild: { matches: () => false, previousElementSibling: lastId === null ? null : lastMessage },
        addEventListener(type, handler) {
            listeners.set(type, handler);
        },
        removeEventListener(type, handler) {
            if (listeners.get(type) === handler) listeners.delete(type);
        },
        dispatch(type) {
            listeners.get(type)?.();
        },
        scrollTo(left, top) {
            this.scrollCalls.push([left, top]);
        },
        listeners,
    };
}

test('recognizes only a rendered final chat message as the initial tail', () => {
    assert.equal(hasRenderedChatTail(createChatElement(32), 32), true);
    assert.equal(hasRenderedChatTail(createChatElement(31), 32), false);
    assert.equal(hasRenderedChatTail(createChatElement(null), 32), false);
});

test('settles a switched chat synchronously and stops on user input', () => {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let nextTimer = 1;
    const timers = new Map();
    globalThis.setTimeout = (callback, delay) => {
        const id = nextTimer++;
        timers.set(id, { callback, delay });
        return id;
    };
    globalThis.clearTimeout = id => timers.delete(id);

    try {
        const chatElement = createChatElement(32);
        const scrollCalls = [];
        const optimizer = new ChatOptimizer({
            chat: Array.from({ length: 33 }, (_, id) => ({ id })),
            scrollToBottom: options => scrollCalls.push(options),
        });
        optimizer.started = true;
        optimizer.chatElement = chatElement;
        optimizer.powerUser = { auto_scroll_chat_to_bottom: false };
        optimizer.scrollActivity = { getFollow: () => true };
        optimizer.position.settleInitialBottom();

        const firstTimer = [...timers].sort((left, right) => left[1].delay - right[1].delay)[0];
        timers.delete(firstTimer[0]);
        firstTimer[1].callback();
        assert.deepEqual(scrollCalls, [{ waitForFrame: false }]);
        assert.deepEqual(chatElement.scrollCalls, [], 'native auto-scroll and Waifu positioning own the scroll');

        chatElement.dispatch('click');
        for (const [, task] of [...timers]) task.callback();
        assert.equal(scrollCalls.length, 1);
        assert.equal(chatElement.scrollCalls.length, 0);
        assert.equal(timers.size, 0);
        assert.equal(chatElement.listeners.size, 0);
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
    }
});

test('native autoscroll owns positioning without duplicate CloudMoon bottom tasks', () => {
    const optimizer = new ChatOptimizer({ chat: [{}], getCurrentChatId: () => 'chat-a' });
    optimizer.started = true;
    optimizer.chatElement = createChatElement(0);
    optimizer.powerUser = { auto_scroll_chat_to_bottom: true };
    optimizer.position.settleInitialBottom();
    assert.equal(optimizer.position.bottomSettleTimers.size, 0);
});

test('settles only once per actual chat entry and not for same-chat history updates', () => {
    let currentChatId = 'chat-a';
    const optimizer = new ChatOptimizer({
        chat: [{ id: 1 }],
        getCurrentChatId: () => currentChatId,
    });
    optimizer.started = true;
    optimizer.refreshChatBindings = () => {};
    let settleCalls = 0;
    let cancelCalls = 0;
    optimizer.position.settleInitialBottom = () => settleCalls++;
    optimizer.position.cancelInitialBottom = () => cancelCalls++;

    optimizer.handleChatChanged();
    optimizer.handleChatChanged();
    assert.equal(settleCalls, 1, 'same-chat events must not restart initial auto-scroll');

    currentChatId = 'chat-b';
    optimizer.handleChatChanged();
    assert.equal(settleCalls, 2, 'switching chats should settle the new chat once');

    currentChatId = null;
    optimizer.handleChatChanged();
    assert.equal(cancelCalls, 1, 'leaving chat cancels pending initial auto-scroll');

    currentChatId = 'chat-a';
    optimizer.handleChatChanged();
    assert.equal(settleCalls, 3, 're-entering a chat should settle it again');
});

test('claims history pagination as the current chat before a following chat event', () => {
    const optimizer = new ChatOptimizer({
        chat: [{ id: 1 }],
        getCurrentChatId: () => 'chat-a',
    });
    optimizer.started = true;
    optimizer.refreshChatBindings = () => {};
    let settleCalls = 0;
    let cancelCalls = 0;
    optimizer.position.settleInitialBottom = () => settleCalls++;
    optimizer.position.cancelInitialBottom = () => cancelCalls++;

    optimizer.handleMoreMessagesLoaded();
    optimizer.handleChatChanged();

    assert.equal(optimizer.activeChatKey, 'chat-a');
    assert.equal(cancelCalls, 1);
    assert.equal(settleCalls, 0, 'history pagination must not become an initial-entry bottom settle');
});

test('restores the rendered message anchor after an upstream delayed bottom scroll', () => {
    let anchorTop = 180;
    const anchor = {
        isConnected: true,
        getBoundingClientRect: () => ({ top: anchorTop }),
    };
    const chatElement = {
        scrollTop: 420,
        querySelector: selector => selector === '.mes[mesid]' ? anchor : null,
    };
    const optimizer = new ChatOptimizer({ getCurrentChatId: () => 'chat-a' });
    optimizer.started = true;
    optimizer.chatElement = chatElement;
    optimizer.position.cancelInitialBottom = () => {};

    optimizer.position.captureHistoryAnchor();
    chatElement.scrollTop = 2400;
    anchorTop = -1800;
    optimizer.position.restoreHistoryAnchor();

    assert.equal(chatElement.scrollTop, 420, 'the same rendered message must return to its pre-click screen position');
});

test('releases a history anchor as soon as the user starts another interaction', () => {
    const optimizer = new ChatOptimizer({ getCurrentChatId: () => 'chat-a' });
    optimizer.started = true;
    optimizer.chatElement = {
        querySelector: () => ({ getBoundingClientRect: () => ({ top: 100 }) }),
    };
    optimizer.position.cancelInitialBottom = () => {};
    optimizer.position.captureHistoryAnchor();
    assert.ok(optimizer.position.historyAnchor);

    optimizer.position.cancelHistoryAnchor();
    assert.equal(optimizer.position.historyAnchor, null);
});

test('one user-scroll cancellation releases every delayed positioning task', () => {
    const optimizer = new ChatOptimizer({});
    let layoutCleanups = 0;
    optimizer.position.bottomSettleTimers = new Set([1, 2]);
    optimizer.position.bottomSettleCleanup = () => layoutCleanups++;
    optimizer.position.historyAnchorTimers = new Set([3]);
    optimizer.position.historyAnchorFrame = 4;
    optimizer.position.historyAnchor = { chatKey: 'chat' };
    const originalCancel = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {};
    try {
        optimizer.position.cancelInitialBottom(); optimizer.position.cancelHistoryAnchor();
        assert.equal(optimizer.position.bottomSettleTimers.size, 0);
        assert.equal(optimizer.position.historyAnchorTimers.size, 0);
        assert.equal(optimizer.position.historyAnchor, null);
        assert.equal(optimizer.position.historyAnchorFrame, null);
        assert.equal(layoutCleanups, 1);
    } finally { globalThis.cancelAnimationFrame = originalCancel; }
});

test('does not force the welcome screen to the bottom', () => {
    const chatElement = createChatElement(1);
    const optimizer = new ChatOptimizer({
        chat: [{}, {}],
        getCurrentChatId: () => undefined,
        scrollToBottom: () => assert.fail('welcome screen must keep its native position'),
    });
    optimizer.started = true;
    optimizer.chatElement = chatElement;
    optimizer.position.settleInitialBottom();
    assert.deepEqual(chatElement.scrollCalls, []);
});

test('applies a changed chat page size to the active SillyTavern setting', () => {
    const optimizer = new ChatOptimizer({});
    optimizer.started = true;
    optimizer.powerUser = { chat_truncation: 5 };

    assert.equal(optimizer.setPageSize(12), 12);
    assert.equal(optimizer.powerUser.chat_truncation, 12);
    assert.equal(optimizer.setPageSize(999), 50);
    assert.equal(optimizer.powerUser.chat_truncation, 50);
});

test('a same-id chat whose original rows were replaced is treated as a new entry', () => {
    const oldFirst = { isConnected: true };
    const newFirst = { isConnected: true };
    let first = oldFirst;
    const optimizer = new ChatOptimizer({ getCurrentChatId: () => 'same' });
    optimizer.started = true;
    optimizer.refreshChatBindings = () => {};
    optimizer.chatElement = { querySelector: () => first, contains: node => node === first };
    let settles = 0;
    optimizer.position.settleInitialBottom = () => settles++;
    optimizer.handleChatChanged();
    optimizer.handleChatChanged();
    assert.equal(settles, 1);
    oldFirst.isConnected = false;
    first = newFirst;
    optimizer.handleChatChanged();
    assert.equal(settles, 2);
    optimizer.handleMoreMessagesLoaded();
    optimizer.handleChatChanged();
    assert.equal(settles, 2);
});

test('disabled native autoscroll schedules no entry work', () => {
    const optimizer = new ChatOptimizer({ chat: [{}], getCurrentChatId: () => 'chat-a' });
    optimizer.started = true;
    optimizer.chatElement = createChatElement(0);
    optimizer.powerUser = { auto_scroll_chat_to_bottom: false };
    optimizer.scrollActivity = { getFollow: () => false };
    optimizer.position.settleInitialBottom();
    assert.equal(optimizer.position.bottomSettleTimers.size, 0);
    assert.equal(optimizer.chatElement.listeners.size, 0);
});

test('independent follow positions only when native autoscroll is off and yields to the reader owner', () => {
    const optimizer = new ChatOptimizer({ chat: [{}], getCurrentChatId: () => 'chat-a', scrollToBottom: () => {} });
    optimizer.started = true;
    optimizer.chatElement = createChatElement(0);
    optimizer.powerUser = { auto_scroll_chat_to_bottom: false };
    optimizer.scrollActivity = { getFollow: () => true };
    optimizer.position.settleInitialBottom();
    assert.ok(optimizer.position.bottomSettleTimers.size > 0);
    optimizer.chatElement.dispatch('click');
    optimizer.scrollActivity = { reader: true };
    optimizer.position.settleInitialBottom();
    assert.equal(optimizer.position.bottomSettleTimers.size, 0);
    optimizer.position.captureHistoryAnchor();
    assert.equal(optimizer.position.historyAnchor, null);
});

test('same-length switch before CHAT_CHANGED revokes all entry timers', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let id = 'a';
    const optimizer = new ChatOptimizer({ chat: [{}], getCurrentChatId: () => id,
        scrollToBottom: () => assert.fail('old timer moved a new chat') });
    optimizer.chatElement = createChatElement(0);
    optimizer.powerUser = { auto_scroll_chat_to_bottom: false };
    optimizer.started = true;
    optimizer.position.settleInitialBottom();
    assert.ok(optimizer.position.bottomSettleTimers.size > 0);
    id = 'b';
    t.mock.timers.tick(80);
    assert.equal(optimizer.position.bottomSettleTimers.size, 0);
});
