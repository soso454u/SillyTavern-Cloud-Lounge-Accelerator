// Real loopback HTTP, Chrome Service Worker and notification APIs. Substitute
// only the host session, model, PushManager subscription and external provider.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import * as webPush from 'web-push';
import { startPush } from '../server/web-push.js';
import { initializeKeys } from '../server/push-storage.js';

const root = await mkdtemp(join(tmpdir(), 'cloudmoon-browser-'));
const routes = new Map(), bridge = {};
const script = await readFile(new URL('../dist/notification-worker.js', import.meta.url));
const scope = '/dist/cloudmoon-notifications/';
const wire = 'data: {"choices":[{"index":0,"delta":{"content":"reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const server = createServer(async (req, res) => {
    if (req.url === '/') return res.end('<!doctype html><title>Tavern</title>');
    if (req.url === '/dist/notification-worker.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
    req.session = { handle: 'tester', csrfToken: 'fixture' };
    req.user = { profile: { handle: 'tester', created: 1, enabled: true } };
    let text = '';
    for await (const chunk of req) text += chunk;
    req.body = JSON.parse(text || '{}');
    if (req.url === '/generate') {
        const body = Readable.from([Buffer.from(wire)]);
        bridge.observe(req, res, new AbortController().signal, { ok: true, status: 200, body });
        return body.pipe(res);
    }
    if (!routes.has(req.url)) return res.writeHead(404).end();
    res.set = headers => res.setHeaders(new Headers(headers));
    res.status = status => { res.statusCode = status; return res; };
    res.json = value => res.end(JSON.stringify(value));
    await routes.get(req.url)(req, res);
});

let browser;
try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CLA_BROWSER_EXECUTABLE || undefined });
    const page = await browser.newPage();
    await page.context().grantPermissions(['notifications'], { origin });
    const cdp = await page.context().newCDPSession(page);
    let registrationId;
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
        for (const entry of registrations) if (entry.scopeURL === origin + scope) registrationId = entry.registrationId;
    });
    await cdp.send('ServiceWorker.enable');
    await page.goto(origin);
    await page.evaluate(async scope => {
        const reg = window.reg = await navigator.serviceWorker.register('/dist/notification-worker.js', { scope, type: 'module' });
        const worker = reg.installing || reg.active;
        if (worker.state !== 'activated') await new Promise(resolve => worker.onstatechange = () => {
            if (worker.state === 'activated') resolve();
        });
    }, scope);
    assert.ok(registrationId);
    // Headless platforms may immediately dismiss notifications. Record only
    // successfully resolved calls to Chrome's real showNotification method.
    const [worker] = page.context().serviceWorkers();
    await worker.evaluate(() => {
        const show = self.registration.showNotification.bind(self.registration);
        self.shown = [];
        self.registration.showNotification = async (title, options) => {
            await show(title, options);
            self.shown.push([title, options.body, options.tag]);
        };
    });
    const dispatch = data => cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data });
    let payload;
    await initializeKeys(root);
    await startPush({ post: (path, handler) => routes.set(path, handler) }, {
        bridge, root, subject: 'mailto:test@example.org',
        transport: { ...webPush, async sendNotification(sub, data, options) {
            webPush.generateRequestDetails(sub, data, options);
            payload = data;
            await dispatch(data);
        } },
    });
    const post = (path, data, csrf = 'fixture') => fetch(origin + path, {
        method: 'POST', headers: { 'x-csrf-token': csrf }, body: JSON.stringify(data),
    });
    assert.equal((await post('/push/status', {}, 'invalid')).status, 403);
    const { publicKey } = await (await post('/push/status', {})).json();
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomUUID(),
        keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } };
    assert.equal((await post('/push/subscribe', { subscription, publicKey })).status, 200);
    const id = randomUUID();
    const reply = await post('/generate', { type: 'normal', stream: true, messages: [], chat_completion_source: 'openai',
        cloudmoonGeneration: { id, at: Date.now() } });
    assert.equal(await reply.text(), wire);
    for (let i = 0; i < 50 && !await worker.evaluate(() => self.shown.length); i++) await page.waitForTimeout(100);
    const [shown] = await worker.evaluate(() => self.shown);
    await page.evaluate(async () => { for (const item of await window.reg.getNotifications()) item.close(); });
    assert.deepEqual(shown, ['CloudMoon · 云月', '当前回复已生成，点击返回酒馆。', 'cloudmoon-push-' + id]);
    await dispatch(payload);
    await dispatch('{oops');
    await dispatch(JSON.stringify({ ...JSON.parse(payload), generationId: randomUUID(), expires: 1 }));
    await page.waitForTimeout(250);
    assert.equal(await worker.evaluate(() => self.shown.length), 1);
    console.log('PASS loopback generation → simulated provider → Chrome SW, private notification, replay and expiry');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
}
