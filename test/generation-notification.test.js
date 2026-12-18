import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { GenerationNotification } from '../modules/generation-notification.js';
import { GenerationFeedback } from '../modules/generation-feedback.js';
import { isCloudMoonWorker } from '../modules/worker-ownership.js';
import { createServiceWorkerSource } from '../server/worker-template.js';
import { normalizeSettings } from '../settings.js';

function fixture(t, mobile = false) {
    let permissions = 0, focused = 0;
    const shown = [];
    const w = { isSecureContext: true, location: new URL('https://tavern.test/?private=secret#role'),
        navigator: { userAgent: mobile ? 'Android' : '' }, document: { hidden: true, hasFocus: () => true },
        setTimeout, clearTimeout, focus() { focused++; },
        Notification: class {
            static permission = 'default';
            static async requestPermission() { permissions++; this.permission = 'granted'; }
            constructor(title, options) { this.title = title; this.options = options; shown.push(this); queueMicrotask(() => this.onshow?.()); }
            close() { this.closed = true; }
        },
    };
    const notification = new GenerationNotification({ ownsWorker: isCloudMoonWorker, windowRef: w, workerUrl: 'https://tavern.test/extensions/cloudmoon/dist/notification-worker.js' });
    t.after(() => notification.stop());
    return { w, shown, notification, get permissions() { return permissions; }, get focused() { return focused; } };
}

test('permission is explicit, denied stays denied, and actual browser state overrides the preference', async t => {
    const f = fixture(t);
    assert.equal(normalizeSettings({}).generationNotification, false);
    assert.equal(normalizeSettings({ generationNotification: 'true' }).generationNotification, false);
    f.notification.setEnabled(true);
    assert.equal(f.permissions, 0);
    assert.equal(f.notification.status().state, 'default');
    assert.equal((await f.notification.show()).ok, false);
    await f.notification.requestPermission(); assert.equal(f.permissions, 1);
    assert.equal(f.notification.status().state, 'granted');
    f.w.Notification.permission = 'denied';
    assert.equal((await f.notification.requestPermission()).state, 'denied'); assert.equal(f.permissions, 1);
    f.w.isSecureContext = false; assert.equal(f.notification.status().state, 'environment');
    f.w.isSecureContext = true; f.w.Notification = undefined; assert.equal(f.notification.status().state, 'unsupported');
});

test('background/unfocused conditions, private payload, explicit foreground test and disable cleanup', async t => {
    const f = fixture(t); f.notification.setEnabled(true); await f.notification.requestPermission();
    f.w.document.hidden = false;
    assert.equal((await f.notification.show()).ok, false);
    assert.equal((await f.notification.show({ test: true })).ok, true);
    assert.equal(f.shown[0].title, 'CloudMoon · 云月');
    assert.equal(f.shown[0].options.body, '当前回复已生成，点击返回酒馆。');
    assert.equal(f.shown[0].options.data.url, 'https://tavern.test/');
    assert.equal(f.shown[0].options.silent, true);
    f.shown[0].onclick(); assert.equal(f.focused, 1); assert.equal(f.shown[0].closed, true);
    f.w.document.hasFocus = () => false;
    assert.equal((await f.notification.show()).ok, true);
    f.notification.stop(); assert.equal(f.shown[1].closed, true);
    assert.equal((await f.notification.show({ test: true })).ok, false);
});

test('mobile keeps foreign root worker and uses a narrow extension scope; registration reused', async t => {
    const f = fixture(t, true); let registrations = 0, enumerations = 0;
    const active = { scriptURL: 'https://tavern.test/extensions/cloudmoon/dist/notification-worker.js' };
    const own = { active, async showNotification(title, options) { f.shown.push({ title, options }); }, async getNotifications() { return []; } };
    f.w.navigator.serviceWorker = {
        async getRegistrations() { enumerations++; return [{ scope: 'https://tavern.test/', active: { scriptURL: 'https://tavern.test/other.js' } }]; },
        async register(url, options) { registrations++; assert.equal(url, active.scriptURL);
            assert.equal(options.scope, 'https://tavern.test/extensions/cloudmoon/dist/cloudmoon-notifications/');
            assert.equal(options.type, 'module'); return own; },
    };
    f.notification.setEnabled(true); await f.notification.requestPermission();
    assert.equal((await f.notification.show()).ok, true);
    assert.equal((await f.notification.show()).ok, true);
    assert.equal(registrations, 1); assert.equal(enumerations, 1);
    assert.notEqual(f.shown[0].options.tag, f.shown[1].options.tag, 'separate replies must not silently replace one another');
});

test('CloudMoon cache worker is preferred only after capability acknowledgement; ownership is exact', async t => {
    const f = fixture(t, true); f.w.MessageChannel = MessageChannel;
    const active = { scriptURL: 'https://tavern.test/api/plugins/cloud-lounge-accelerator/service-worker.js?v=2.4.6',
        postMessage(data, [port]) { assert.equal(data.type, 'CLOUDMOON_NOTIFICATION_CAPABILITY'); port.postMessage({ cloudmoonNotifications: true }); port.close(); } };
    const registration = { scope: 'https://tavern.test/', active, async showNotification() {}, async getNotifications() { return []; } };
    f.w.navigator.serviceWorker = { async getRegistrations() { return [registration]; }, register() { assert.fail('reuse root worker'); } };
    assert.equal(isCloudMoonWorker(registration, f.w.location.href), true);
    for (const scriptURL of ['https://else.test/api/plugins/cloud-lounge-accelerator/service-worker.js', 'https://tavern.test/evil.js?/api/plugins/cloud-lounge-accelerator/service-worker.js']) {
        assert.equal(isCloudMoonWorker({ active: { scriptURL } }, f.w.location.href), false);
    }
    f.notification.setEnabled(true); await f.notification.requestPermission();
    assert.equal((await f.notification.show()).ok, true);
});

test('late Worker work cannot notify after disable, chat change, or return to foreground', async t => {
    const f = fixture(t, true); let release;
    f.w.navigator.serviceWorker = { getRegistrations: () => new Promise(resolve => { release = resolve; }), register: () => assert.fail('late registration') };
    f.notification.setEnabled(true); await f.notification.requestPermission();
    const pending = f.notification.show(); f.notification.stop(); release([]);
    assert.equal((await pending).ok, false); assert.equal(f.shown.length, 0);
    for (const invalidation of ['chat', 'foreground']) {
        let valid = true;
        f.w.document.hidden = true; f.notification.setEnabled(true);
        f.notification.registration = () => new Promise(resolve => { release = resolve; });
        const waiting = f.notification.show({ isValid: () => valid });
        if (invalidation === 'chat') valid = false; else f.w.document.hidden = false;
        release({ active: {}, showNotification() { assert.fail('obsolete completion'); } });
        assert.equal((await waiting).ok, false); f.notification.stop();
    }
});

test('Worker errors are reported, iOS ordinary tabs are ineligible, and independent scope conflicts never register', async t => {
    const f = fixture(t, true);
    f.w.navigator.serviceWorker = { async getRegistrations() { return [{ scope: 'https://tavern.test/extensions/cloudmoon/dist/cloudmoon-notifications/', active: { scriptURL: 'https://tavern.test/foreign.js' } }]; }, register() { assert.fail('foreign scope'); } };
    f.notification.setEnabled(true); await f.notification.requestPermission();
    assert.equal((await f.notification.show()).ok, false);
    assert.match(f.notification.status().detail, /未覆盖/);
    f.w.navigator.userAgent = 'iPhone'; assert.equal(f.notification.status().state, 'environment');
    f.w.navigator.standalone = true; assert.equal(f.notification.status().state, 'granted');
});

test('shared native completion immediately triggers independent outputs without observers or an unlocked generation flag', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t); await f.notification.requestPermission();
    const handlers = new Map(); let observers = 0, sounds = 0;
    const events = ['GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED', 'MESSAGE_RECEIVED', 'CHAT_CHANGED', 'CHAT_COMPLETION_SETTINGS_READY'];
    f.w.MutationObserver = class { constructor() { observers++; } observe() {} disconnect() { observers--; } };
    f.w.document.querySelector = () => ({ isConnected: true });
    const feedback = new GenerationFeedback({ notification: f.notification, windowRef: f.w,
        eventSource: { on(key, fn) { assert.equal(handlers.has(key), false); handlers.set(key, fn); }, removeListener(key) { handlers.delete(key); } },
        eventTypes: Object.fromEntries(events.map(key => [key, key])), chat: [{ mes: 'private reply' }], getCurrentChatId: () => 'chat', isGenerating: () => true });
    feedback.sound.play = () => { sounds++; };
    t.after(() => feedback.stop());
    for (const [sound, notification] of [[true, false], [false, true], [true, true]]) {
        feedback.configure(normalizeSettings({ generationSound: sound, generationNotification: notification })); feedback.start();
        if(sound) feedback.sound.context={state:"running",async close(){this.state="closed";}};
        const beforeSound = sounds, beforeNotification = f.shown.length;
        handlers.get('GENERATION_STARTED')('normal', {}, false);
        handlers.get('MESSAGE_RECEIVED')(0, 'normal'); handlers.get('GENERATION_ENDED')();
        assert.equal(observers, 0);
        assert.equal(observers, 0); assert.equal(sounds - beforeSound, Number(sound));
        assert.equal(f.shown.length - beforeNotification, Number(notification));
        handlers.get('GENERATION_ENDED')(); assert.equal(f.shown.length - beforeNotification, Number(notification));
        assert.equal(handlers.size, 5);
        handlers.get('GENERATION_STARTED')('normal', {}, false);
        handlers.get('GENERATION_ENDED')();
        t.mock.timers.tick(350);
        assert.equal(sounds - beforeSound, 2 * Number(sound));
        assert.equal(f.shown.length - beforeNotification, Number(notification));
        handlers.get('CHAT_CHANGED')();
    }
    feedback.stop(); assert.equal(handlers.size, 0); assert.equal(observers, 0);
});

test('cache worker notification click focuses an existing page and rejects cross-origin targets', async () => {
    const listeners = new Map(); let focused = 0, opened = 0, closed = 0;
    runInNewContext(createServiceWorkerSource(), { URL, self: { location: { origin: 'https://tavern.test' },
        addEventListener: (type, fn) => listeners.set(type, fn), clients: {
            async matchAll() { return [{ url: 'https://tavern.test/', async focus() { focused++; } }]; },
            async openWindow() { opened++; },
        } } });
    for (const url of ['https://tavern.test/', 'https://evil.test/']) {
        let waiting;
        listeners.get('notificationclick')({ notification: { data: { cloudmoon: true, url }, close() { closed++; } }, waitUntil(promise) { waiting = promise; } });
        await waiting;
    }
    assert.equal(focused, 1); assert.equal(opened, 0); assert.equal(closed, 2);
});

test('desktop asynchronous display errors never report success and release callbacks', async t => {
    const f = fixture(t); f.notification.setEnabled(true); await f.notification.requestPermission();
    const pending = f.notification.show({ test: true });
    f.shown[0].onerror();
    assert.equal((await pending).ok, false); assert.equal(f.shown[0].closed, true);
    assert.equal(f.notification.cancellations.size, 0); assert.equal(f.shown[0].onclick, null);
    assert.match(f.notification.status().detail, /未显示/);
});

test('old CloudMoon cache workers fall back after one bounded capability check', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, true); let checked = 0, registered = 0;
    f.w.MessageChannel = class { constructor() { this.port1 = { close() {} }; this.port2 = { close() {} }; } };
    f.w.navigator.serviceWorker = {
        async getRegistrations() { return [{ scope: 'https://tavern.test/', active: {
            scriptURL: 'https://tavern.test/api/plugins/cloud-lounge-accelerator/service-worker.js?v=2.4.6',
            postMessage() { checked++; },
        } }]; },
        async register() { registered++; return { active: { scriptURL: f.notification.workerUrl }, async showNotification() {}, async getNotifications() { return []; } }; },
    };
    f.notification.setEnabled(true); await f.notification.requestPermission();
    const pending = f.notification.show(); await Promise.resolve(); await Promise.resolve();
    t.mock.timers.tick(800);
    assert.equal((await pending).ok, true); assert.equal(checked, 1); assert.equal(registered, 1);
    assert.equal(f.notification.cancellations.size, 0);
});

test('disable during showNotification closes the late notification using its old lifecycle tag', async t => {
    const f = fixture(t, true); f.w.navigator.serviceWorker = {};
    let release, sent, closed = 0; const items = [];
    const started = new Promise(resolve => { sent = resolve; });
    const registration = { active: {}, async showNotification(_title, options) {
        sent(); await new Promise(resolve => { release = resolve; });
        items.push({ tag: options.tag, close() { closed++; } });
    }, async getNotifications({ tag }) { return items.filter(item => item.tag === tag); } };
    f.notification.registration = async () => registration;
    f.notification.setEnabled(true); await f.notification.requestPermission();
    const oldEpoch = f.notification.epoch, pending = f.notification.show();
    await started; f.notification.stop(); f.notification.setEnabled(true); release();
    assert.equal((await pending).ok, false); assert.equal(closed, 1);
    assert.ok(items[0].tag.startsWith(`${f.notification.tag}-${oldEpoch}-`));
});

test('one watcher keeps local delivery available after a sound error and cancels stale sessions', t => {
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    const events = new Map();
    const chat = [{ mes: 'reply' }];
    const eventTypes = { GENERATION_STARTED: 'start', MESSAGE_RECEIVED: 'message', GENERATION_ENDED: 'end', CHAT_CHANGED: 'switch' };
    let checks = 0, valid;
    const feedback = new GenerationFeedback({
        eventSource: { on(name, callback) { assert.ok(!events.has(name)); events.set(name, callback); },
            removeListener(name) { events.delete(name); } },
        eventTypes, chat, getCurrentChatId: () => 'fixture',
        notification: { setEnabled() {}, stop() {}, show({ isValid }) { checks++; valid = isValid; } },
    });
    feedback.configure({ generationSound: true, generationNotification: true });
    feedback.sound.complete = () => { throw new Error('blocked'); };
    feedback.start(); feedback.start();
    events.get('start')('normal'); events.get('message')(0); events.get('end')(); events.get('end')();
    assert.equal(checks, 1);
    assert.equal(warnings.length, 1);
    assert.equal(valid(), true);
    events.get('switch')();
    assert.equal(valid(), false);
    feedback.stop();
    assert.equal(events.size, 0);
});

test('desktop onerror falls back once, while success, timeout and return to foreground never resend', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    const sent = [];
    f.w.navigator.serviceWorker = {};
    f.notification.registration = async () => ({
        async showNotification(_title, options) { sent.push(options.tag); },
        async getNotifications() { return []; },
    });
    f.notification.setEnabled(true);
    await f.notification.requestPermission();
    const first = f.notification.show();
    f.shown[0].onerror();
    assert.equal((await first).ok, true);
    assert.deepEqual(sent, [f.shown[0].options.tag]);
    assert.equal(f.notification.status().detail, '');
    assert.equal((await f.notification.show()).ok, true);
    const timed = f.notification.show();
    t.mock.timers.tick(5000);
    assert.equal((await timed).ok, false);
    const stale = f.notification.show();
    f.shown.at(-1).onerror();
    f.w.document.hidden = false;
    assert.equal((await stale).ok, false);
    assert.equal(sent.length, 1);
});

test('disabling closes only this tab’s local notifications from the previous lifecycle', async t => {
    const f = fixture(t, true);
    const items = [], closed = [];
    const registration = {
        async showNotification(_title, { tag }) { items.push({ tag, close: () => closed.push(tag) }); },
        async getNotifications({ tag } = {}) { return items.filter(item => !tag || item.tag === tag); },
    };
    f.w.navigator.serviceWorker = {};
    f.notification.registration = async () => registration;
    f.notification.setEnabled(true);
    await f.notification.requestPermission();
    await f.notification.show();
    await f.notification.show();
    const own = items.map(item => item.tag);
    for (const tag of ['cloudmoon-push-other', 'cloudmoon-generation-elsewhere-1-1']) {
        items.push({ tag, close: () => closed.push(tag) });
    }
    f.notification.stop();
    f.notification.setEnabled(true);
    await f.notification.show();
    assert.deepEqual(closed, own);
});
