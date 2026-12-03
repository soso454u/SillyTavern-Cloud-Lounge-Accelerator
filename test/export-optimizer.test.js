import test from 'node:test';
import assert from 'node:assert/strict';
import { ExportOptimizer, needsExportWorker, serializeWorldInWorker } from '../modules/export-optimizer.js';
import { ExportDownloads } from '../modules/export-download.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../settings.js';

function fixture() {
    const calls = [], offers = [], listeners = new Map();
    const form = new EventTarget(), select = new EventTarget(); select.value = '0';
    const native = { click() { calls.push('native-world'); } };
    const w = { Blob, setTimeout, clearTimeout, document: { getElementById: id => ({ form_create: form, world_editor_select: select, world_popup_export: native })[id] },
        fetch: async (url, options) => { calls.push({ url, options }); return new Response(new Blob(['native sanitized bytes'])); } };
    const scriptApi = { this_chid: 0, characters: [{ avatar: 'a.png' }, { avatar: 'b.png' }],
        event_types: { CHARACTER_EDITOR_OPENED: 'opened', CHAT_CHANGED: 'chat' },
        eventSource: { on(key, callback) { listeners.set(key, callback); }, removeListener(key) { listeners.delete(key); } },
        createOrEditCharacter() { throw new Error('Must not save or redraw'); } };
    const downloads = { available: true, offer(...args) { offers.push(args); }, detach() {} };
    const optimizer = new ExportOptimizer({ scriptApi, getRequestHeaders: () => ({ 'X-CSRF-Token': 'test' }), windowRef: w, downloads });
    optimizer.start();
    return { optimizer, calls, offers, scriptApi, w, listeners, form, select };
}

test('export optimization is strictly opt-in', () => {
    assert.equal(DEFAULT_SETTINGS.exportOptimization, false);
    for (const value of [undefined, false, 1, 'true']) assert.equal(normalizeSettings({ exportOptimization: value }).exportOptimization, false);
    assert.equal(normalizeSettings({ exportOptimization: true }).exportOptimization, true);
    assert.equal(needsExportWorker({ entries: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [i, i])) }), false);
});

test('PNG and JSON saved-version exports preserve native bytes and never edit, read back or emit edited', async () => {
    const f = fixture();
    for (const format of ['png', 'json']) {
        const bytes = new Uint8Array([137, 80, 78, 71, 0, 255, 12]);
        f.w.fetch = async (url, options) => { f.calls.push({ url, options }); return new Response(bytes); };
        assert.equal(await f.optimizer.exportCharacter(format), true);
        const request = f.calls.at(-1);
        assert.equal(request.url, '/api/characters/export');
        assert.deepEqual(JSON.parse(request.options.body), { format, avatar_url: 'a.png' });
        assert.equal(request.options.headers['X-CSRF-Token'], 'test');
        assert.deepEqual(new Uint8Array(await f.offers.at(-1)[0].arrayBuffer()), bytes);
        assert.equal(f.offers.at(-1)[1], 'a.' + format);
        assert.equal(f.listeners.size, 0);
    }
    assert.equal(f.calls.length, 2);
});

test('duplicate exports, switching away and back, edits and stop cannot publish a stale download', async () => {
    for (const action of ['switch', 'edit', 'stop']) {
        const f = fixture(); let release;
        f.w.fetch = () => new Promise(resolve => { release = () => resolve(new Response('old')); });
        const pending = f.optimizer.exportCharacter('png');
        assert.equal(await f.optimizer.exportCharacter('json'), false);
        assert.equal(await f.optimizer.exportWorld(), false);
        if (action === 'switch') { f.scriptApi.this_chid = 1; f.listeners.get('opened')(); f.scriptApi.this_chid = 0; }
        if (action === 'edit') f.form.dispatchEvent(new Event('input'));
        if (action === 'stop') f.optimizer.stop();
        release();
        assert.equal(await pending, false);
        assert.equal(f.offers.length, 0);
        assert.equal(f.listeners.size, 0);
        assert.equal(f.optimizer.job, null);
    }
});

test('current complete world data includes unsaved text, hidden entries, pages and extension fields without mutation', async () => {
    const f = fixture();
    const snapshot = { schema: 1, name: 'book', data: { entries: {
        0: { uid: 0, content: 'unsaved newest text', disable: false },
        101: { uid: 101, content: 'hidden other page', disable: true, extensions: { custom: 'kept' } },
    }, originalData: { name: 'embedded', extensions: { nested: ['keep'] } } } };
    f.optimizer.worldApi = { world_names: ['book'], getCloudMoonWorldInfoEditor: () => snapshot };
    const original = structuredClone(snapshot);
    assert.equal(needsExportWorker(snapshot.data), false);
    assert.equal(await f.optimizer.exportWorld(), true);
    assert.deepEqual(JSON.parse(await f.offers[0][0].text()), snapshot.data);
    assert.deepEqual(snapshot, original);
    assert.equal(f.calls.length, 0);
});

test('missing live-data bridge or unavailable worker uses native closure, never cached/disk/visible data', async () => {
    const f = fixture();
    f.optimizer.worldApi = { worldInfoCache: { get() { throw new Error('unsafe cache'); } } };
    assert.equal(await f.optimizer.exportWorld(), true);
    const snapshot = { schema: 1, name: 'book', data: { entries: { 0: { content: 'x'.repeat(1024 * 1024) } } } };
    assert.equal(needsExportWorker(snapshot.data), true);
    f.optimizer.worldApi = { world_names: ['book'], getCloudMoonWorldInfoEditor: () => snapshot };
    assert.equal(await f.optimizer.exportWorld(), true);
    assert.deepEqual(f.calls, ['native-world', 'native-world']);
    assert.equal(f.offers.length, 0);
    f.optimizer.stop();
    assert.equal(await f.optimizer.exportWorld(), false);
    assert.equal(await f.optimizer.exportCharacter('png'), false);
});

test('download URL is not revoked on click/disable and expires within a bounded grace period', () => {
    const timers = [], revoked = [], links = [];
    const documentRef = { createElement() { const link = { style: {}, click() { assert.deepEqual(revoked, []); }, remove() { this.removed = true; } }; links.push(link); return link; }, body: { append() {} } };
    const downloads = new ExportDownloads({ documentRef, urlApi: { createObjectURL: () => 'blob:' + links.length, revokeObjectURL: url => revoked.push(url) }, setTimer: (callback, delay) => { assert.equal(delay, 60000); timers.push(callback); } });
    for (let i = 0; i < 4; i++) downloads.offer(new Blob(['body']), 'test.json');
    assert.equal(downloads.available, false);
    assert.throws(() => downloads.offer(new Blob(), 'fifth.json'));
    downloads.detach();
    assert.deepEqual(revoked, []);
    assert.ok(links.every(link => link.removed));
    timers.forEach(callback => callback());
    assert.equal(revoked.length, 4);
    assert.equal(downloads.available, true);
});

test('custom JSON serializers/accessors cannot silently lose fields through structured clone', async () => {
    let calls = 0;
    const custom = { entries: {}, toJSON() { return { entries: {}, kept: 'custom data' }; } };
    await assert.rejects(serializeWorldInWorker(custom, new AbortController().signal), /原生/);
    const accessor = { entries: {} };
    Object.defineProperty(accessor, 'content', { enumerable: true, get() { calls++; return 'latest'; } });
    await assert.rejects(serializeWorldInWorker(accessor, new AbortController().signal), /原生/);
    assert.equal(calls, 0);
});
