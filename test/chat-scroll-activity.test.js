import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatScrollActivity } from '../modules/chat-scroll-activity.js';

function fixture(t, onOwnerChange = () => {}) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const listeners = new Map();
    const chatListeners = new Map();
    let resumes = 0;
    let cancellations = 0;
    const target = {};
    const chat = {
        addEventListener(name, callback, options) {
            assert.deepEqual(options, { passive: true });
            chatListeners.set(name, callback);
        },
        removeEventListener(name, callback) {
            if (chatListeners.get(name) === callback) chatListeners.delete(name);
        },
        getBoundingClientRect() { assert.fail('must not measure layout'); },
    };
    const document = {
        hidden: false,
        body: { dataset: { fqScrollOwner: null } },
        addEventListener(name, callback) { listeners.set(name, callback); },
        removeEventListener(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); },
    };
    const activity = new ChatScrollActivity({ documentRef: document, now: () => Date.now(), onIdle: () => resumes++, onUserScroll: () => cancellations++, onOwnerChange });
    activity.start(chat);
    t.after(() => activity.stop());
    return { activity, chat, target, document, listeners, chatListeners, get resumes() { return resumes; }, get cancellations() { return cancellations; },
        emit: (name, target) => listeners.get(name)?.({ target }),
        emitChat: (name, event = {}) => chatListeners.get(name)?.({ target: chat, type: name, ...event }),
    };
}

test('chat momentum scrolling holds background code work until the last scroll settles', t => {
    const f = fixture(t);
    for (let frame = 0; frame < 30; frame++) {
        f.emitChat('scroll', f.chat);
        t.mock.timers.tick(16);
        assert.equal(f.activity.active, true);
        assert.equal(f.resumes, 0);
    }
    t.mock.timers.tick(163);
    assert.equal(f.resumes, 0);
    t.mock.timers.tick(1);
    assert.equal(f.resumes, 1);
    assert.equal(f.activity.active, false);
    t.mock.timers.tick(5000);
    assert.equal(f.resumes, 1, 'idle pages have no recurring wakeups');
});

test('wheel inside chat reserves the first frame; other plugin scrolling does not block chat work', t => {
    const f = fixture(t);
    f.emit('scroll', {});
    f.emit('wheel', {});
    assert.equal(f.activity.active, false);
    f.emitChat('wheel', f.target);
    assert.equal(f.activity.active, true);
    t.mock.timers.tick(180);
    assert.equal(f.resumes, 1);
});

test('background, stop and reenable release pending waits and listeners', t => {
    const f = fixture(t);
    f.emitChat('scroll', f.chat);
    f.document.hidden = true;
    f.emit('visibilitychange');
    t.mock.timers.tick(1000);
    assert.equal(f.activity.active, false);
    assert.equal(f.resumes, 0);
    f.document.hidden = false;
    f.emit('visibilitychange');
    assert.equal(f.resumes, 1);
    f.emitChat('scroll', f.chat);
    f.activity.stop();
    t.mock.timers.tick(1000);
    assert.equal(f.resumes, 1);
    assert.equal(f.listeners.size, 0);
    assert.equal(f.chatListeners.size, 0);
    f.activity.start(f.chat);
    f.activity.start(f.chat);
    assert.equal(f.listeners.size, 1);
    assert.equal(f.chatListeners.size, 7);
    f.activity.bind(null);
    assert.equal(f.chatListeners.size, 0);
});

test('touch gestures cancel delayed positioning immediately and momentum ends only after scroll idle', t => {
    const f = fixture(t);
    f.emitChat('scroll');
    assert.equal(f.cancellations, 0, 'native programmatic scrolling does not cancel positioning');
    f.emitChat('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 100 }] });
    assert.equal(f.cancellations, 0, 'a plain touch does not cancel positioning');
    f.emitChat('touchend', { touches: [] });
    assert.equal(f.cancellations, 0);
    f.emitChat('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 100 }] });
    f.emitChat('touchmove', { touches: [{ identifier: 1, clientX: 20, clientY: 70 }] });
    assert.equal(f.cancellations, 1);
    assert.equal(f.activity.userActive, true);
    f.emitChat('touchmove', { touches: [{ identifier: 1, clientX: 20, clientY: 70 }] });
    f.emitChat('touchend', { touches: [] });
    assert.equal(f.activity.userActive, true, 'momentum remains reserved after the finger lifts');
    t.mock.timers.tick(100);
    f.emitChat('scroll');
    t.mock.timers.tick(179);
    assert.equal(f.resumes, 0);
    t.mock.timers.tick(1);
    assert.equal(f.resumes, 1);
    assert.equal(f.activity.userActive, false);
    f.emitChat('touchstart', { touches: [{ identifier: 2, clientX: 20, clientY: 100 }] });
    f.emitChat('touchmove', { touches: [{ identifier: 2, clientX: 20, clientY: 70 }] });
    assert.equal(f.cancellations, 2, 'a new gesture cancels again even after the previous inertia');
});

test('scrollend finishes touch inertia before the compatibility timeout', t => {
    const f = fixture(t);
    f.emitChat('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 100 }] });
    f.emitChat('touchmove', { touches: [{ identifier: 1, clientX: 20, clientY: 70 }] });
    f.emitChat('touchend', { touches: [] });
    assert.equal(f.activity.userActive, true);
    f.emitChat('scrollend');
    assert.equal(f.activity.userActive, false);
    assert.equal(f.resumes, 1);
});

test('reader ownership uses one body attribute observer and releases cleanly', t => {
    const previous = globalThis.MutationObserver;
    const observers = [];
    globalThis.MutationObserver = class {
        constructor(callback) { this.callback = callback; observers.push(this); }
        observe(target, options) { this.target = target; this.options = options; }
        disconnect() { this.disconnected = true; }
    };
    t.after(() => { globalThis.MutationObserver = previous; });
    const owners = [];
    const f = fixture(t, owned => owners.push(owned));
    assert.equal(observers.length, 1);
    assert.deepEqual(observers[0].options, { attributes: true, attributeFilter: ['data-fq-scroll-owner'] });
    f.document.body.dataset.fqScrollOwner = 'reader'; observers[0].callback();
    assert.equal(f.activity.reader, true);
    f.document.body.dataset.fqScrollOwner = null; observers[0].callback();
    assert.equal(f.activity.reader, false);
    assert.deepEqual(owners, [true, false]);
    f.activity.stop();
    assert.equal(observers[0].disconnected, true);
});

test('scrollend and idle cannot release a finger still reading history', t => {
    const f = fixture(t);
    f.emitChat('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 100 }] });
    f.emitChat('touchmove', { touches: [{ identifier: 1, clientX: 20, clientY: 70 }] });
    f.emitChat('scrollend');
    t.mock.timers.tick(500);
    assert.equal(f.activity.userActive, true);
    f.emitChat('touchend', { touches: [] });
    t.mock.timers.tick(180);
    assert.equal(f.activity.userActive, false);
});
