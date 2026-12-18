import { isCloudMoonWorker } from '../modules/worker-ownership.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import * as webPush from 'web-push';
import { initializeKeys } from '../server/push-storage.js';
import { startPush } from '../server/web-push.js';
import { observeCompletion } from '../server/push-completion.js';
import { GenerationNotification } from '../modules/generation-notification.js';
import { GenerationFeedback } from '../modules/generation-feedback.js';
import { WebPushDevice } from '../modules/web-push.js';

const idOf = sub => createHash('sha256').update(sub.endpoint).digest('hex');
const subscription = () => ({
    endpoint: 'https://web.push.apple.com/' + randomUUID(),
    keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
});
const body = { type: 'normal', stream: false, chat_completion_source: 'openai', messages: [] };
const reply = { choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }] };
const upstream = { status: 200, ok: true };
const request = (handle, data) => ({ session: { handle, csrfToken: 'token' }, headers: { 'x-csrf-token': 'token' },
    user: { profile: { enabled: true, handle, created: 100 } }, body: data });

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cloudmoon-push-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await initializeKeys(root);
    await assert.rejects(initializeKeys(root), { code: 'EEXIST' });
    const keys = JSON.parse(await readFile(join(root, '_cloudmoon-push', 'vapid.json')));
    const routes = new Map(), bridge = {}, sent = [], errors = [];
    const transport = { ...webPush, async sendNotification(sub, json, options) {
        // Exercise real VAPID signing and payload encryption without contacting a provider.
        assert.equal(options.vapidDetails.subject, 'https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator');
        const details = webPush.generateRequestDetails(sub, json, options);
        assert.match(details.headers.Authorization, /^vapid /);
        sent.push({ sub, data: JSON.parse(json) });
        if (errors.length) throw errors.shift();
    } };
    const load = () => startPush({ post: (url, fn) => routes.set(url, fn) }, { root, bridge, transport, sleep: tick });
    await load();
    async function call(action, data = {}, handle = 'alice', overrides = {}) {
        let status = 200, result;
        const req = { ...request(handle, data), ...overrides };
        await routes.get('/push/' + action)(req, {
            set() {}, status(code) { status = code; return this; }, json(value) { result = value; },
        });
        assert.ok(!JSON.stringify(result).includes(keys.privateKey));
        assert.doesNotMatch(JSON.stringify(result), /endpoint|p256dh|auth"/);
        return { status, ...result };
    }
    const subscribe = (sub, handle) => call('subscribe', { subscription: sub, publicKey: keys.publicKey, accountId: 'bob' }, handle);
    return { call, subscribe, load, bridge, sent, errors, keys };
}

test('private VAPID initialization, accounts, CSRF, concurrent registration, persistence and removal', async t => {
    const { call, subscribe, load, keys } = await fixture(t);
    const unavailable = await call('status', {}, 'alice', { session: {} });
    assert.equal(unavailable.status, 200);
    assert.equal(unavailable.available, false);
    assert.deepEqual(unavailable.devices, []);
    assert.equal((await call('remove', { all: true }, 'alice', { session: {} })).status, 403);
    assert.equal((await call('status', {}, 'alice', { headers: {} })).status, 403);
    const a = subscription(), b = subscription();
    assert.equal((await subscribe({ ...a, endpoint: 'https://localhost/private' })).status, 400);
    assert.equal((await subscribe({ ...a, keys: {} })).status, 400);
    await Promise.all([subscribe(a), subscribe(a), subscribe(b)]);
    assert.equal((await subscribe(a, 'bob')).status, 409);
    assert.equal((await call('status', {}, 'bob')).devices.length, 0);
    await call('remove', { id: idOf(a) }, 'bob');
    await load();
    const status = await call('status');
    assert.equal(status.publicKey, keys.publicKey);
    assert.equal(status.devices.length, 2);
    assert.equal((await call('remove', { id: idOf(a) })).devices.length, 1);
    assert.equal((await call('remove', { all: true })).devices.length, 0);
});

test('404/410 expire a device, transient delivery retries are bounded and failure is visible', async t => {
    const { call, subscribe, errors, sent } = await fixture(t);
    for (const [index, codes] of [[410], [404], [429, 503], [0, 0, 0]].entries()) {
        const user = 'user' + index, sub = subscription();
        await subscribe(sub, user);
        errors.push(...codes.map(statusCode => ({ statusCode })));
        const result = await call('test', { id: idOf(sub) }, user);
        assert.equal(result.ok, index === 2);
        const devices = (await call('status', {}, user)).devices;
        if (index < 2) assert.equal(devices.length, 0);
        if (index === 3) assert.equal(devices[0].failure, 'network');
    }
    assert.equal(sent.length, 8);
    assert.equal(sent[2].data.generationId, sent[4].data.generationId);
});

function response() {
    return Object.assign(new Writable({ write(chunk, encoding, next) { next(); } }), { socket: {}, statusCode: 200 });
}
const delta = (content, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] }) + '\r\n\r\n';
const complete = delta('中文') + delta('', 'stop') + 'data: [DONE]\n\n';

test('only complete streamed and non-streamed responses can notify, independent of browser events', async () => {
    let count = 0;
    async function run({ stream, data, json = reply, stop, disconnect, error, failed } = {}) {
        const res = response(), controller = new AbortController(), source = new PassThrough();
        observeCompletion({ body: { ...body, stream: stream !== undefined, ...data } }, res, controller.signal,
            { ...upstream, body: source, ok: !failed }, json, () => { count++; });
        if (stop) controller.abort();
        if (disconnect) res.destroy();
        if (stream === undefined) res.end();
        else {
            source.pipe(res);
            for (const byte of Buffer.from(stream)) source.write(Buffer.from([byte]));
            if (error) source.emit('error', Error('upstream'));
            source.end();
        }
        await tick(); await tick();
    }
    await run();
    await run({ stream: complete });
    assert.equal(count, 2);
    for (const type of ['quiet', 'first_message', 'impersonate']) await run({ data: { type } });
    await run({ data: { dryRun: true } });
    await run({ data: { chat_completion_source: 'claude' } });
    await run({ failed: true });
    await run({ json: { error: {}, ...reply } });
    await run({ json: { choices: [{ message: { content: ' ' }, finish_reason: 'stop' }] } });
    for (const stream of [delta('partial'), delta('x', 'stop'), delta('', 'stop') + 'data: [DONE]\n\n',
        complete.replace('stop', 'length'), complete + 'data: garbage', 'data: {"error":true}\n\n' + complete]) await run({ stream });
    for (const flag of ['stop', 'disconnect', 'error']) await run({ stream: complete, [flag]: true });
    assert.equal(count, 2);
});

test('server bridge deduplicates across restart, fans out only to owner and accepts distinct concurrent jobs', async t => {
    const { subscribe, bridge, sent, load } = await fixture(t);
    await subscribe(subscription()); await subscribe(subscription()); await subscribe(subscription(), 'bob');
    const marker = () => ({ id: randomUUID(), at: Date.now() });
    function finish(cloudmoonGeneration) {
        const res = response();
        bridge.observe(request('alice', { ...body, cloudmoonGeneration }), res, new AbortController().signal, upstream, reply);
        res.end();
    }
    const same = marker();
    finish(same); finish(same); finish(marker()); finish({ ...marker(), at: 1 });
    assert.equal(sent.length, 0);
    for (let i = 0; i < 100 && sent.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(sent.length, 4);
    assert.equal(new Set(sent.map(item => item.sub.endpoint)).size, 2);
    assert.equal(new Set(sent.map(item => item.data.generationId)).size, 2);
    await load(); finish(same);
    await tick(); await tick();
    assert.equal(sent.length, 4);
});

test('explicit device activation, Worker version, iOS PWA, rotation, revoke, fallback and removal', async t => {
    const { keys, call } = await fixture(t);
    let sub, prompts = 0, subscriptions = 0, capable = false;
    const workerUrl = 'https://example.org/dist/notification-worker.js';
    const reg = { scope: 'https://example.org/dist/cloudmoon-notifications/', active: { scriptURL: workerUrl,
        postMessage(_, [port]) { port.postMessage({ cloudmoonNotifications: true, cloudmoonPush: capable ? 1 : 0 }); port.close(); } },
        async update() {}, pushManager: { getSubscription: async () => sub,
            async subscribe(options) {
                subscriptions++;
                const value = subscription();
                return sub = { ...value, options, toJSON: () => value, unsubscribe: async () => { sub = null; return true; } };
            } } };
    const w = { location: new URL('https://example.org'), navigator: { userAgent: 'iPhone', serviceWorker: { getRegistrations: async () => [reg] } },
        Notification: { permission: 'default', requestPermission() { prompts++; this.permission = 'granted'; } },
        MessageChannel, crypto, isSecureContext: true, setTimeout, clearTimeout,
        async fetch(url, options) {
            const json = await call(url.split('/').pop(), JSON.parse(options.body));
            return { ok: json.ok, json: async () => json };
        } };
    const note = new GenerationNotification({ ownsWorker: isCloudMoonWorker, windowRef: w, workerUrl });
    const device = new WebPushDevice(note, () => ({}));
    note.setEnabled(true);
    await device.refresh();
    assert.equal(prompts, 0);
    await assert.rejects(device.enable(), /主屏幕/);
    w.navigator.standalone = true;
    await assert.rejects(device.enable(), /环境不支持/);
    w.PushManager = class {};
    await assert.rejects(device.enable(), /版本过旧/);
    capable = true;
    note.setEnabled(false);
    await device.enable(() => note.setEnabled(true)); await device.enable(); await device.refresh();
    assert.equal(subscriptions, 1);
    assert.equal(device.active, true);
    const session = {}, data = { ...body };
    device.mark(data, session);
    assert.equal(session.push, true);
    assert.ok(data.cloudmoonGeneration.id);
    assert.equal(device.server.publicKey, keys.publicKey);
    sub.options.applicationServerKey = new Uint8Array(65);
    await device.refresh(); assert.equal(device.active, false);
    await device.enable(); await device.refresh();
    assert.equal(subscriptions, 2);
    w.Notification.permission = 'denied';
    await device.refresh(); assert.equal(device.active, false);
    await device.remove(device.id);
    assert.equal(sub, null);
});

test('same watcher keeps the cue but selects only one notification path per generation', () => {
    const events = new Map();
    const eventTypes = Object.fromEntries(['GENERATION_STARTED', 'CHAT_COMPLETION_SETTINGS_READY', 'MESSAGE_RECEIVED',
        'GENERATION_ENDED', 'GENERATION_STOPPED'].map(key => [key, key]));
    let cues = 0, local = 0;
    const w = { crypto, setTimeout, clearTimeout, navigator: {} };
    const notification = { w, setEnabled(value) { this.enabled = value; }, status: () => ({ state: 'granted' }),
        show() { local++; }, stop() {} };
    const push = new WebPushDevice(notification);
    Object.assign(push, { listen() {}, server: { available: true, devices: [{ id: 'a' }] }, active: true, offset: 0 });
    const feedback = new GenerationFeedback({ windowRef: w, notification, push, eventTypes,
        chat: [{ mes: 'ok' }], getCurrentChatId: () => 'chat',
        eventSource: { on: (key, fn) => events.set(key, fn), removeListener: key => events.delete(key) } });
    feedback.sound.cue = () => { cues++; };
    feedback.configure({ generationNotification: true, generationSound: true });
    feedback.start();
    for (const [source, active, remote] of [['openai', true, true], ['claude', true, false], ['openai', false, false]]) {
        push.active = active;
        const data = { ...body, chat_completion_source: source };
        events.get('GENERATION_STARTED')('normal', {}, false);
        events.get('CHAT_COMPLETION_SETTINGS_READY')(data);
        assert.equal(Boolean(feedback.session.push), remote);
        events.get('MESSAGE_RECEIVED')(0, 'normal');
        events.get('GENERATION_ENDED')();
        events.get('GENERATION_ENDED')();
    }
    assert.deepEqual([cues, local], [3, 2]);
    events.get('GENERATION_STARTED')('normal', {}, true);
    const data = { ...body };
    events.get('CHAT_COMPLETION_SETTINGS_READY')(data);
    assert.equal(data.cloudmoonGeneration, undefined);
    feedback.stop();
    assert.equal(events.size, 0);
});

test('device status shares one foreground listener and request, discards a late response after unmount', async () => {
    const listeners = new Set();
    const w = { addEventListener(type) { assert.ok(!listeners.has(type)); listeners.add(type); },
        removeEventListener(type) { listeners.delete(type); } };
    w.document = w;
    const device = new WebPushDevice({ w });
    let resolveStatus, calls = 0, renders = 0;
    device.api = () => { calls++; return new Promise(resolve => { resolveStatus = resolve; }); };
    device.render = () => { renders++; };
    device.listen(true);
    device.showPanel(true);
    device.listen(true);
    const pending = device.refresh();
    assert.equal(calls, 1);
    assert.equal(listeners.size, 2);
    device.listen(false);
    device.unmount();
    assert.equal(listeners.size, 0);
    resolveStatus({ available: true, devices: [] });
    await pending;
    assert.equal(device.server, null);
    assert.equal(renders, 1);
});

test('single-user host shares devices across sessions and restarts without weakening multi-user checks', async t => {
    const { call, bridge, keys, load, sent } = await fixture(t);
    bridge.accounts = false;
    const single = { session: { csrfToken: 'token' } };
    const host = (action, data, overrides) => call(action, data, 'default-user', { ...single, ...overrides });
    assert.equal((await host('status')).shared, true);
    assert.equal((await host('subscribe', {}, { headers: {} })).status, 403);
    assert.equal((await call('status')).available, false);
    for (let i = 0; i < 2; i++) assert.ok((await host('subscribe', { subscription: subscription(), publicKey: keys.publicKey })).ok);
    await load();
    const req = request('default-user', { ...body, cloudmoonGeneration: { id: randomUUID(), at: Date.now() } });
    req.user.profile.created++;
    delete req.session.handle;
    assert.equal((await host('status', {}, { user: req.user })).devices.length, 2);
    const res = response();
    bridge.observe(req, res, new AbortController().signal, upstream, reply);
    res.end();
    for (let i = 0; i < 50 && sent.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(sent.length, 2);
    bridge.accounts = true;
    assert.equal((await host('status')).available, false);
    assert.deepEqual((await call('status', {}, 'default-user')).devices, []);
});
