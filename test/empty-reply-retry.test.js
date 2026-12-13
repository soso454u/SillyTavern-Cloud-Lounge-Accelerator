import test from 'node:test';
import assert from 'node:assert/strict';
import { EmptyReplyRetry } from '../modules/empty-reply-retry.js';

function fixture(t, retries = 2) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const handlers = new Map();
    const eventSource = {
        on(name, callback) { handlers.set(name, [...(handlers.get(name) ?? []), callback]); },
        removeListener(name, callback) { handlers.set(name, (handlers.get(name) ?? []).filter(item => item !== callback)); },
    };
    const eventTypes = Object.fromEntries(['GENERATION_STARTED', 'MESSAGE_RECEIVED', 'GENERATION_ENDED',
        'GENERATION_STOPPED', 'CHAT_CHANGED', 'MESSAGE_EDITED'].map(name => [name, name]));
    const context = { characterId: 1, groupId: null, chatId: 'chat', chat: [{ is_user: true, mes: 'hello' }] };
    const swipe = { clicks: 0, click() { this.clicks++; } };
    const regenerate = { clicks: 0, click() { this.clicks++; } };
    const stop = {};
    const document = { querySelector(selector) {
        if (selector === '#mes_stop') return stop;
        if (selector === '#chat .last_mes .swipe_right') return swipe;
        if (selector === '#option_regenerate') return regenerate;
        return null;
    } };
    const notices = [];
    const toastr = { info: (...args) => notices.push(args), warning: (...args) => notices.push(args) };
    const windowRef = {
        setTimeout: (...args) => globalThis.setTimeout(...args),
        clearTimeout: (...args) => globalThis.clearTimeout(...args),
        getComputedStyle: () => ({ display: 'none' }),
    };
    const module = new EmptyReplyRetry({ eventSource, eventTypes, getContext: () => context, documentRef: document,
        windowRef, toastr });
    module.configure({ emptyReplyRetryCount: retries });
    module.start();
    const emit = (name, ...args) => { for (const callback of handlers.get(name) ?? []) callback(...args); };
    return { module, handlers, emit, context, swipe, regenerate, notices, tick: ms => t.mock.timers.tick(ms) };
}

function emptyRound(f) {
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.context.chat[0] = { is_user: false, mes: '', swipes: [''], swipe_id: 0 };
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    f.emit('GENERATION_ENDED');
    f.tick(1500);
}

test('retries empty replies only up to the configured count', t => {
    const f = fixture(t);
    emptyRound(f);
    assert.equal(f.swipe.clicks, 1);
    emptyRound(f);
    assert.equal(f.swipe.clicks, 2);
    emptyRound(f);
    assert.equal(f.swipe.clicks, 2);
    assert.match(f.notices.at(-1)[0], /上限/);
    f.module.stop();
    assert.equal([...f.handlers.values()].every(callbacks => callbacks.length === 0), true);
});

test('uses regenerate when generation ends without an AI message', t => {
    const f = fixture(t);
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('GENERATION_ENDED');
    f.tick(1500);
    assert.equal(f.regenerate.clicks, 1);
    assert.equal(f.swipe.clicks, 0);
});

test('does not retry non-empty, group, or manually stopped generations', t => {
    const f = fixture(t);
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.context.chat[0] = { is_user: false, mes: 'reply' };
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    f.emit('GENERATION_ENDED');
    f.tick(1500);
    assert.equal(f.swipe.clicks, 0);

    f.context.groupId = 'group';
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.context.chat[0] = { is_user: false, mes: '' };
    f.emit('GENERATION_ENDED');
    f.tick(1500);
    assert.equal(f.swipe.clicks, 0);

    f.context.groupId = null;
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('GENERATION_STOPPED');
    f.emit('GENERATION_ENDED');
    f.tick(1500);
    assert.equal(f.swipe.clicks, 0);
});
