import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium, webkit } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.js': 'application/javascript', '.html': 'text/html' };
const server = createServer(async (request, response) => {
    try {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>ChatGuard isolated test</title>'); return; }
        if (pathname === '/api/chats/get') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify([{ chat_metadata: { integrity: 'fake' } }, { mes: 'one', extra: { reasoning: 'raw' }, swipes: ['one', 'alternative'] }])); return;
        }
        const file = path.resolve(root, '.' + pathname);
        if (!file.startsWith(path.resolve(root) + path.sep)) { response.writeHead(403).end(); return; }
        response.setHeader('Content-Type', types[path.extname(file)] ?? 'text/plain');
        response.end(await readFile(file));
    } catch (error) { response.writeHead(404).end(error.message); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const engine = process.env.CLA_BROWSER_ENGINE === 'webkit' ? webkit : chromium;
const executablePath = engine === chromium ? process.env.CHROME_PATH ?? (existsSync(systemChrome) ? systemChrome : undefined) : undefined;
const browser = await engine.launch({ headless: true, executablePath });
const chatCount = Math.max(2000, Number(process.env.CLA_CHAT_COUNT) || 2000);
const context = await browser.newContext(process.env.CLA_MOBILE === '1' ? {
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
} : {});
const page = await context.newPage();
try {
    await page.goto(url);
    const result = await page.evaluate(async () => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const { createSnapshotRecord } = await import('/modules/chat-snapshot-model.js');
        const { snapshotHash, snapshotToJsonl } = await import('/modules/chat-guard-core.js');
        const identity = { account: 'test-account', kind: 'character', avatar: 'fake.png', chatId: 'fake-chat', characterName: 'Fake' };
        const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.avatar, identity.chatId]),
            header: { chat_metadata: { integrity: 'fake' } }, messages: [{ mes: 'one', extra: { reasoning: 'raw' }, swipes: ['one', 'alternative'] }] };
        const base = createSnapshotRecord({ snapshot, id: 'base', now: 1, checkpoint: true, hash: await snapshotHash(snapshot) });
        const store = new ChatSnapshotStore(); await store.open(); await store.append(base);
        snapshot.messages = [snapshot.messages[0], { mes: 'two', extra: { media: ['fake.png'] } }];
        const delta = createSnapshotRecord({ snapshot, parent: base, id: 'delta', now: 2, hash: await snapshotHash(snapshot),
            changes: [{ index: 1, message: snapshot.messages[1] }] });
        await store.append(delta);
        const restored = await store.read('delta');
        const before = snapshotToJsonl(restored);
        const hash = await snapshotHash(restored);
        store.close();
        const reopened = new ChatSnapshotStore(); await reopened.open();
        const persisted = await reopened.read('delta');
        const after = snapshotToJsonl(persisted);
        const second = await reopened.append(createSnapshotRecord({ snapshot: persisted, id: 'checkpoint', now: 3,
            checkpoint: true, protected: true, hash: await snapshotHash(persisted) }));
        const usage = await reopened.usage(); reopened.close();
        return { same: before === after, hash, messages: persisted.messages.length, reasoning: persisted.messages[0].extra.reasoning,
            protected: second.record.protected, usage };
    });
    assert.equal(result.same, true); assert.equal(result.messages, 2); assert.equal(result.reasoning, 'raw');
    assert.match(result.hash, /^[a-f0-9]{64}$/); assert.equal(result.protected, true); assert.ok(result.usage > 0);

    const corruption = await page.evaluate(async () => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const store = new ChatSnapshotStore(); await store.open();
        const original = await store.get('delta');
        const damaged = structuredClone(original); damaged.changes[0].message.mes = 'corrupted';
        await store.put(damaged);
        let error = '';
        try { await store.read('delta'); } catch (reason) { error = reason.message; }
        await store.put(original); store.close(); return error;
    });
    assert.match(corruption, /哈希不匹配/);

    const onlineCheck = await page.evaluate(async () => {
        const { ChatSaveObserver } = await import('/modules/chat-save-observer.js');
        const identity = { account: 'test-account', kind: 'character', avatar: 'fake.png', chatId: 'fake-chat', characterName: 'Fake' };
        const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.avatar, identity.chatId]),
            header: { chat_metadata: { integrity: 'fake' } }, messages: [{ mes: 'one', extra: { reasoning: 'raw' }, swipes: ['one', 'alternative'] }] };
        const observer = new ChatSaveObserver({ getRequestHeaders: () => ({}), fetchImpl: (...args) => fetch(...args) });
        window.fakeObserver = observer; window.fakeSnapshot = snapshot;
        return observer.check(snapshot);
    });
    assert.equal(onlineCheck.state, 'saved');
    await context.setOffline(true);
    const offlineCheck = await page.evaluate(() => window.fakeObserver.check(window.fakeSnapshot));
    assert.equal(offlineCheck.state, 'unknown');
    await context.setOffline(false);

    const closingPage = await context.newPage(); await closingPage.goto(url);
    await closingPage.evaluate(async () => { const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js'); const store = new ChatSnapshotStore(); await store.open(); });
    await closingPage.close();
    const reopenedPage = await context.newPage(); await reopenedPage.goto(url);
    const afterClose = await reopenedPage.evaluate(async () => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const store = new ChatSnapshotStore(); await store.open(); const snapshot = await store.read('delta'); store.close(); return snapshot.messages.length;
    });
    assert.equal(afterClose, 2); await reopenedPage.close();

    const other = await context.newPage(); await other.goto(url);
    const concurrent = await Promise.all([page, other].map((tab, index) => tab.evaluate(async index => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const { createSnapshotRecord } = await import('/modules/chat-snapshot-model.js');
        const store = new ChatSnapshotStore(); await store.open();
        for (let i = 0; i < 8; i++) {
            const identity = { account: 'test-account', kind: 'group', groupId: 'fake-group', chatId: 'shared' };
            const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.groupId, identity.chatId]),
                header: { chat_metadata: {} }, messages: [{ mes: `tab-${index}-version-${i}` }] };
            await store.append(createSnapshotRecord({ snapshot, id: `tab-${index}-${i}`, now: 10 + i,
                checkpoint: true, protected: true, hash: `fake-${index}-${i}` }));
        }
        const count = (await store.list()).length; store.close(); return count;
    }, index)));
    const concurrentRecords = await page.evaluate(async () => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const store = new ChatSnapshotStore(); await store.open();
        const records = (await store.list()).map(record => ({ id: record.id, protected: record.protected, key: record.key }));
        store.close(); return records;
    });
    assert.equal(concurrentRecords.length, 19);
    for (let tab = 0; tab < 2; tab++) for (let i = 0; i < 8; i++) {
        assert.ok(concurrentRecords.some(record => record.id === `tab-${tab}-${i}` && record.protected));
    }

    const writeOrder = await page.evaluate(async () => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const { createSnapshotRecord } = await import('/modules/chat-snapshot-model.js');
        const store = new ChatSnapshotStore(); await store.open();
        const identity = { account: 'order', kind: 'character', avatar: 'order.png', chatId: 'order' };
        const make = (id, createdAt, mes) => {
            const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.avatar, identity.chatId]),
                header: { chat_metadata: {} }, messages: [{ mes }] };
            return createSnapshotRecord({ snapshot, id, now: createdAt, checkpoint: true, hash: id });
        };
        await store.append(make('newer-content-older-timestamp', 1, 'newer content'), { perChat: 1 });
        await store.append(make('stale-content-newer-timestamp', 999999, 'stale content'), { perChat: 1 });
        const latest = await store.latest(make('unused', 0, '').key);
        const baseIdentity = { account: 'divergent', kind: 'character', avatar: 'divergent.png', chatId: 'divergent' };
        const baseSnapshot = { identity: baseIdentity, key: JSON.stringify([baseIdentity.account, baseIdentity.kind, baseIdentity.avatar, baseIdentity.chatId]),
            header: { chat_metadata: {} }, messages: [{ mes: 'base' }] };
        const base = createSnapshotRecord({ snapshot: baseSnapshot, id: 'divergent-base', now: 1, checkpoint: true, hash: 'divergent-base' });
        await store.append(base);
        for (const [id, mes] of [['divergent-a', 'device A'], ['divergent-b', 'device B']]) {
            const snapshot = { ...baseSnapshot, messages: [{ mes }] };
            await store.append(createSnapshotRecord({ snapshot, parent: base, id, now: 2,
                hash: id, changes: [{ index: 0, message: { mes } }] }));
        }
        const divergentA = await store.get('divergent-a'), divergentB = await store.get('divergent-b');
        const fallback = new ChatSnapshotStore({ locks: null }); await fallback.open();
        let degraded = false;
        for (let i = 0; i < 10; i++) {
            const identity = { account: 'fallback', kind: 'character', avatar: 'fallback.png', chatId: 'fallback' };
            const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.avatar, identity.chatId]),
                header: { chat_metadata: {} }, messages: [{ mes: `fallback-${i}` }] };
            const result = await fallback.append(createSnapshotRecord({ snapshot, id: `fallback-${i}`, now: i + 1, checkpoint: true, hash: `fallback-${i}` }), { perChat: 1 });
            degraded ||= result.degradedPrune;
        }
        const fallbackCount = (await fallback.list()).filter(record => record.identity.account === 'fallback').length;
        let unavailable = '';
        fallback.onUnavailable = message => { unavailable = message; };
        fallback.db.onclose(); store.close(); return { latest: latest.id, degraded, fallbackCount, unavailable,
            divergent: [divergentA.protected, divergentB.protected] };
    });
    assert.equal(writeOrder.latest, 'stale-content-newer-timestamp');
    assert.equal(writeOrder.degraded, true); assert.equal(writeOrder.fallbackCount, 10);
    assert.match(writeOrder.unavailable, /意外关闭/);
    assert.deepEqual(writeOrder.divergent, [true, true]);

    const performance = await page.evaluate(async chatCount => {
        const { ChatSnapshotStore } = await import('/modules/chat-snapshot-store.js');
        const { createSnapshotRecord } = await import('/modules/chat-snapshot-model.js');
        const { snapshotHash } = await import('/modules/chat-guard-core.js');
        const identity = { account: 'perf', kind: 'character', avatar: 'large.png', chatId: 'large' };
        const snapshot = { identity, key: JSON.stringify([identity.account, identity.kind, identity.avatar, identity.chatId]),
            header: { chat_metadata: { integrity: 'perf' } }, messages: Array.from({ length: chatCount }, (_, index) => ({
                mes: `message-${index}-` + 'x'.repeat(180), extra: { reasoning: 'r'.repeat(40) }, swipes: [`message-${index}`] })) };
        const store = new ChatSnapshotStore(); await store.open();
        const started = performance.now();
        const base = createSnapshotRecord({ snapshot, id: 'large-base', now: 100, checkpoint: true, hash: await snapshotHash(snapshot) });
        await store.append(base);
        let parent = base;
        for (let i = 0; i < 12; i++) {
            snapshot.messages[i] = { ...snapshot.messages[i], mes: `edited-${i}` };
            const record = createSnapshotRecord({ snapshot, parent, id: `large-delta-${i}`, now: 101 + i,
                hash: await snapshotHash(snapshot), changes: [{ index: i, message: snapshot.messages[i] }] });
            await store.append(record); parent = record;
        }
        const restored = await store.read(parent.id);
        const elapsed = performance.now() - started;
        const bytes = await store.usage(); store.close();
        return { elapsed, bytes, messages: restored.messages.length, edited: restored.messages[11].mes };
    }, chatCount);
    assert.equal(performance.messages, chatCount); assert.equal(performance.edited, 'edited-11');
    console.log(JSON.stringify({ engine: process.env.CLA_BROWSER_ENGINE ?? 'chromium', mobile: process.env.CLA_MOBILE === '1',
        indexedDB: result, concurrentPages: concurrent, largeChat: performance }, null, 2));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
