import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, link, stat, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createResourceRoutes } from '../server/resource-management.js';
import { ResourceClient, entryKey } from '../modules/resource-client.js';

async function fixture(t, { singleUserAdmin = false } = {}) {
    const top = await mkdtemp(path.join(tmpdir(), 'cla-resources-'));
    const install = path.join(top, 'install'), data = path.join(install, 'custom-state');
    const user = path.join(data, 'alice'), other = path.join(data, 'bob'), external = path.join(top, 'external');
    const globalCache = path.join(data, '_cache/characters');
    const directories = { root: user };
    for (const [key, folder] of Object.entries({
        chats: 'chats/nested', backups: 'backups', backgrounds: 'backgrounds', characters: 'characters',
        avatars: 'User Avatars', userImages: 'user/images', thumbnails: 'thumbnails',
        thumbnailsBg: 'thumbnails/bg', thumbnailsAvatar: 'thumbnails/avatar', thumbnailsPersona: 'thumbnails/persona',
    })) directories[key] = path.join(user, folder);
    for (const folder of [path.join(install, 'public'), ...Object.values(directories), other, external, globalCache]) {
        await mkdir(folder, { recursive: true });
    }
    const put = async (folder, file, text = 'fixture') => {
        const target = path.join(folder, file);
        await writeFile(target, text);
        return target;
    };
    await put(path.join(install, 'public'), 'script.js', 'boot');
    await put(user, 'secrets.json', 'SENSITIVE-NOT-RETURNED');
    await put(other, 'other-users-secret.txt', 'PRIVATE');
    await put(external, 'archive.zip', 'archive');
    await put(directories.chats, 'running.jsonl');
    await put(directories.backgrounds, 'valid.png');
    await put(directories.thumbnailsBg, 'valid.png');
    await put(directories.thumbnailsBg, 'orphan.png');
    await put(directories.thumbnailsBg, 'custom.tmp');
    await put(directories.backups, 'chat_fixture_20260101-123456.jsonl');
    await put(directories.userImages, 'example.png');
    await put(globalCache, 'a'.repeat(64));
    await put(globalCache, 'unknown-database');
    if (process.platform !== 'win32') {
        await symlink(other, path.join(user, 'shortcut'), 'dir');
        await link(path.join(directories.thumbnailsBg, 'valid.png'), path.join(user, 'duplicate.bin'));
    }
    const routes = new Map();
    const router = Object.fromEntries(['get', 'post'].map(method => [method, (name, handler) => routes.set(method + name, handler)]));
    const dispose = createResourceRoutes(router, {
        dataRoot: () => data, installRoot: install, singleUserAdmin, externalRoots: [external, path.parse(top).root, other],
    });
    t.after(async () => { dispose(); await rm(top, { recursive: true, force: true }); });
    const alice = { profile: { handle: 'alice', enabled: true, admin: false }, directories };
    const admin = { ...alice, profile: { ...alice.profile, admin: true } };
    const bob = { profile: { handle: 'bob', enabled: true, admin: false }, directories: { root: other } };
    const call = async (method, endpoint, { as = alice, input = {}, session = as?.profile.handle, trusted = true, stream = false } = {}) => {
        const chunks = [];
        const response = Object.assign(stream ? new Writable({write(chunk, _, done) {
            this.headersSent = true;
            chunks.push(Buffer.from(chunk));
            done();
        }}) : {}, {
            statusCode: 200, headers: {}, set(values) { Object.assign(this.headers, values); },
            status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; },
        });
        await routes.get(method + '/resources' + endpoint)({
            user: as, session: { handle: session }, query: input, body: input,
            is: () => trusted, get: () => trusted ? '1' : '',
        }, response);
        return { code: response.statusCode, ...response.body, ...(stream ? {headers:response.headers, bytes:Buffer.concat(chunks)} : {}) };
    };
    const scan = async (input, as = alice) => {
        const started = await call('post', '/scan/start', { as, input });
        assert.ok(started.id, JSON.stringify(started));
        for (let index = 0; index < 100; index++) {
            const result = await call('post', '/scan/step', { as, input: { id: started.id } });
            if (result.progress.done) return result;
        }
        assert.fail('scan failed to complete in its expected number of steps');
    };
    const list = (folder = '', options = {}) => call('get', '/list', { ...options, input: { root: 'user', path: folder, ...options.input } });
    return { call, list, scan, directories, alice, bob, admin, put, user };
}

test('uses native user scope, limits admin operations, and rejects unsafe paths', async t => {
    const { call, list, alice, bob, admin } = await fixture(t);
    assert.equal((await call('get', '/access', { as: null, input: { admin: true, user: alice } })).code, 403);
    assert.deepEqual((await call('get', '/access')).roots.map(root => root.id), ['user']);
    assert.equal((await call('get', '/system')).code, 403);
    assert.equal((await call('get', '/system', { as: admin, session: '' })).code, 403);
    const access = await call('get', '/access', { as: admin });
    assert.deepEqual(access.roots.map(root => root.id), ['user', 'install', 'character-cache', 'external-1']);
    assert.ok((await call('get', '/system', { as: admin })).system.process.rss > 0);
    assert.equal((await list('', { as: admin, input: { root: 'install', path: 'custom-state/bob' } })).code, 403);
    assert.equal((await list('', { input: { root: 'external-1' } })).code, 403);
    assert.equal((await list('', { as: { ...alice, directories: bob.directories } })).code, 403);
    assert.equal((await list('', { as: { ...alice, profile: { ...alice.profile, handle: '../bob' } } })).code, 403);
    for (const candidate of ['../bob', '/etc', 'C:/Windows', 'chats\\..', 'chats/..', 'chats//nested']) {
        assert.equal((await list(candidate)).code, 400, candidate);
    }
    if (process.platform !== 'win32') assert.equal((await list('shortcut')).code, 403);
    assert.equal((await list('secrets.json')).code, 403);
    assert.doesNotMatch(JSON.stringify(await list()), /SENSITIVE|secrets\.json|other-users-secret|shortcut/);
    assert.equal((await call('post', '/preview', { trusted: false })).code, 403);
});

test('lists a whole folder across pages and previews a selection of more than 200 files', async t => {
    const { list, call, directories, put } = await fixture(t);
    const files = await Promise.all(Array.from({ length: 205 }, (_, index) =>
        put(directories.userImages, `page-${index}.png`)));
    const nested = path.join(directories.userImages, 'nested');
    await mkdir(nested);
    const keep = await put(nested, 'keep.png');
    const now = Date.now() + 120000;
    t.mock.method(Date, 'now', () => now);
    const folder = 'user/images';
    assert.equal((await list(folder)).rows.length, 50);
    const snapshot = await list(folder, { input: { wholeFolder: '1', q: 'example' } });
    assert.equal(snapshot.wholeFolder, true);
    assert.equal(snapshot.partial, false);
    assert.equal(snapshot.rows.length, 206);
    assert.ok(snapshot.rows.every(item => !item.directory && item.risk === 'user-image'));
    const preview = await call('post', '/preview', { input: { entries: snapshot.rows } });
    assert.equal(preview.entries.length, 206);
    const result = await call('post', '/delete', { input: { plan: preview.plan, entries: preview.entries.map(entryKey), confirmUserData: true } });
    assert.equal(result.success, 206);
    await assert.rejects(stat(files.at(-1)), { code: 'ENOENT' });
    assert.ok(await stat(keep));
});

test('returns paginated, filtered directory metadata and cancels a scan for its owner', async t => {
    const { call, list, scan, put, directories, admin, bob } = await fixture(t);
    await Promise.all(Array.from({ length: 57 }, (_, index) => put(directories.chats, 'test-' + index + '.jsonl')));
    const first = await list('chats/nested', { input: { q: 'test-', direction: 'desc' } });
    assert.equal(first.rows.length, 50);
    assert.equal(first.rows[0].name, 'test-56.jsonl');
    const second = await list('chats/nested', { input: { q: 'test-', direction: 'desc', page: 1 } });
    assert.equal(second.rows.length, 7);
    assert.equal(second.files, 58);
    const started = await call('post', '/scan/start', { input: { mode: 'overview' } });
    assert.equal((await call('post', '/scan/step', { as: bob, input: { id: started.id } })).code, 404);
    await call('post', '/scan/cancel', { as: bob, input: { id: started.id } });
    assert.equal((await call('post', '/scan/start', { input: { mode: 'overview' } })).code, 429);
    await call('post', '/scan/cancel', { input: { id: started.id } });
    assert.equal((await call('post', '/scan/step', { input: { id: started.id } })).code, 404);
    const { progress } = await scan({ mode: 'overview' }, admin);
    const totals = Object.values(progress.totals);
    const sum = field => totals.reduce((total, item) => total + item[field], 0);
    assert.equal(sum('size'), Object.values(progress.categories).reduce((total, item) => total + item.size, 0));
    assert.equal(progress.totals.install.size, 4);
    assert.equal(progress.totals.data.size, 7);
    assert.doesNotMatch(JSON.stringify(progress), /other-users-secret|secrets\.json/);
});

test('sorts chat folders by contained bytes and applies decimal capacity filters', async t => {
    const { list, put, directories } = await fixture(t);
    const folder = 'chats/nested';
    const small = path.join(directories.chats, 'z-small');
    const large = path.join(directories.chats, 'a-large');
    await mkdir(small);
    await mkdir(path.join(large, 'sub'), { recursive: true });
    await put(small, 'first.jsonl', 'abc');
    const bigFile = await put(path.join(large, 'sub'), 'second.jsonl');
    await truncate(bigFile, 10_000_001);
    const normal = await list(folder);
    assert.equal(Object.hasOwn(normal.rows[0], 'folderBytes'), false);
    for (const [direction, expected] of [['asc', [3, 10_000_001]], ['desc', [10_000_001, 3]]]) {
        const result = await list(folder, { input: { sort: 'size', direction } });
        assert.deepEqual(result.rows.filter(row => row.directory).map(row => row.folderBytes), expected);
    }
    const filtered = await list(folder, { input: { min: '10MB' } });
    assert.deepEqual(filtered.rows.map(row => row.name), ['a-large']);
});

test('cleans only registered cache files and rechecks one-use plans after replacement', async t => {
    const { call, list, scan, directories, admin, bob } = await fixture(t);
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 2 * 86400000);
    const safe = await scan({ mode: 'safe' });
    assert.deepEqual(safe.entries.map(item => item.name), ['orphan.png']);
    const cached = await scan({ mode: 'deep', root: 'character-cache' }, admin);
    assert.deepEqual(cached.entries.map(item => item.name), ['a'.repeat(64)]);
    const orphan = safe.entries[0];
    // The administrator uses the same owner in the fixture, so the newer plan
    // invalidates the earlier one. Obtain a fresh explicit list preview.
    const preview = await call('post', '/preview', { input: { entries: [orphan] } });
    const body = { plan: preview.plan, entries: [entryKey(orphan)] };
    assert.equal((await call('post', '/delete', { as: bob, input: body })).code, 409);
    await writeFile(path.join(directories.thumbnailsBg, orphan.name), 'changed');
    const changed = await call('post', '/delete', { input: body });
    assert.equal(changed.success, 0);
    assert.equal(changed.skipped, 1);
    assert.equal((await call('post', '/delete', { input: body })).code, 409);
    const fresh = (await list('thumbnails/bg')).rows.find(item => item.name === orphan.name);
    const retry = await call('post', '/preview', { input: { entries: [fresh] } });
    const results = await Promise.all([1, 2].map(() => call('post', '/delete', { input: { plan: retry.plan, entries: [entryKey(fresh)] } })));
    assert.deepEqual(results.map(result => result.code).sort(), [200, 409]);
    assert.equal(results.find(result => result.code === 200).success, 1);
    await assert.rejects(stat(path.join(directories.thumbnailsBg, orphan.name)), { code: 'ENOENT' });
    assert.equal((await stat(path.join(directories.thumbnailsBg, 'valid.png'))).size, 7);
});

test('requires separate confirmation for explicit user-data deletion and protects live chats', async t => {
    const { call, list, scan, directories } = await fixture(t);
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 2 * 86400000);
    const chat = (await list('chats/nested')).rows[0];
    assert.equal(chat.risk, 'protected');
    assert.equal((await call('post', '/preview', { input: { entries: [chat] } })).code, 409);
    const backup = (await list('backups')).rows[0];
    const image = (await list('user/images')).rows[0];
    const deep = await scan({ mode: 'deep' });
    assert.ok(deep.entries.every(item => ['safe', 'rebuild'].includes(item.risk)));
    const preview = await call('post', '/preview', { input: { entries: [backup, image] } });
    const input = { plan: preview.plan, entries: [entryKey(backup), entryKey(image)] };
    assert.equal((await call('post', '/delete', { input })).code, 400);
    const result = await call('post', '/delete', { input: { ...input, confirmUserData: true } });
    assert.equal(result.success, 2);
    assert.equal((await stat(path.join(directories.chats, 'running.jsonl'))).size, 7);
});

test('UI-only capability is remembered without repeated server requests', async t => {
    let called = 0;
    t.mock.method(globalThis, 'fetch', async () => { called++; return new Response(null, { status: 404 }); });
    const client = new ResourceClient({ isBusy: () => false });
    const signal = new AbortController().signal;
    assert.equal((await client.access(signal)).available, false);
    assert.equal((await client.access(signal)).available, false);
    assert.equal(called, 1);
    const knownMissing = new ResourceClient({ cacheController: { backendMissing: true } });
    assert.equal((await knownMissing.access(signal)).available, false);
    assert.equal(called, 1);
});

test('closing the client capture cancels an active server scan', async t => {
    const controller = new AbortController();
    const client = new ResourceClient({ isBusy: () => false });
    const routes = [];
    t.mock.method(client, 'request', async (route, options) => {
        routes.push([route, options.body]);
        if (route === '/scan/start') return { id: 'scan-id' };
        if (route === '/scan/step') { controller.abort(); return { progress: { done: false } }; }
        return {};
    });
    await assert.rejects(client.scan({ mode: 'overview' }, controller.signal, () => {}), { name: 'AbortError' });
    assert.deepEqual(routes, [
        ['/scan/start', { mode: 'overview' }], ['/scan/step', { id: 'scan-id' }], ['/scan/cancel', { id: 'scan-id' }],
    ]);
});


test('image preview streams only current-user raster images with verified content and stamps', async t => {
    const { call, list, put, directories, bob } = await fixture(t);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64');
    await put(directories.userImages, '透明图片.png', png);
    const item = (await list('user/images')).rows.find(row=>row.name==='透明图片.png');
    const preview = options => call('get','/image',{input:item,stream:true,...options});
    const result = await preview();
    assert.equal(result.code,200);
    assert.deepEqual(result.bytes,png);
    assert.equal(result.headers['Content-Type'],'image/png');
    assert.equal(result.headers['X-Content-Type-Options'],'nosniff');
    assert.equal(result.headers['Cache-Control'],'no-store');
    assert.equal((await preview({as:bob})).code,403);
    assert.equal((await preview({input:{...item,stamp:''}})).code,403);
    await put(directories.userImages,'透明图片.png','changed');
    assert.equal((await preview()).code,409);
    const forged = (await list('user/images')).rows.find(row=>row.name==='透明图片.png');
    assert.equal((await preview({input:forged})).code,422);
    await put(directories.userImages,'active.svg','<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.equal((await preview({input:{path:'user/images/active.svg',stamp:'fake'}})).code,403);
    await put(directories.chats,'outside.png',png);
    const outside = (await list('chats/nested')).rows.find(row=>row.name==='outside.png');
    assert.equal((await preview({input:outside})).code,403);
    assert.equal((await preview({input:{path:'user/images/../../../bob/image.png',stamp:'fake'}})).code,400);
    const oversized = Buffer.from(png);
    oversized.writeUInt32BE(20000,16);
    oversized.writeUInt32BE(20000,20);
    await put(directories.userImages,'large.png',oversized);
    const large = (await list('user/images')).rows.find(row=>row.name==='large.png');
    assert.equal((await preview({input:large})).code,413);
});

async function presetFixture(t) {
    const f = await fixture(t);
    const active = f.directories.openAI_Settings = path.join(f.user, 'OpenAI Settings');
    const archive = path.join(active, 'CloudMoon Archive');
    await mkdir(active);
    const raw = '{ "extensions": {"fixture": "PRIVATE"}, "number": 1.200 }\r\n';
    const settings = activeName => f.put(f.user, 'settings.json', JSON.stringify({
        oai_settings: { preset_settings_openai: activeName },
        extension_settings: { connectionManager: { profiles: [{ preset: 'Linked' }] } },
    }));
    await settings('Current');
    for (const name of ['Current', 'Linked', 'A', '云月 B']) await f.put(active, name + '.json', raw);
    const list = async (action = 'archive') => (await f.call('get', '/presets', { input: { action } })).entries;
    const preview = (entries, action = 'archive') => f.call('post', '/presets/preview', { input: { entries, action, current: 'Current' } });
    const confirm = (plan, action = 'archive', options = {}) => f.call('post', '/presets/confirm',
        { input: { action, plan, current: 'Current', confirm: true }, ...options });
    return { ...f, active, archive, raw, settings, list, preview, confirm };
}

test('optional duplicate groups compare bytes within the account without changing presets or exposing hashes', async t => {
    const { active, put, raw, call, list } = await presetFixture(t);
    await put(active, 'Different.json', raw.replace('PRIVATE', 'CHANGED'));
    assert.ok((await list()).every(item => !item.duplicateGroup));
    const input = { action: 'archive', duplicates: '1' };
    const result = await call('get', '/presets', { input });
    assert.deepEqual(result.duplicates, { groups: 1, skipped: 0 });
    assert.equal(result.entries.filter(item => item.duplicateGroup === 1).length, 4);
    assert.ok(!result.entries.find(item => item.name === 'Different').duplicateGroup);
    assert.ok(result.entries.find(item => item.name === 'Current').reason);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|CHANGED|digest|sha256/);
    assert.equal((await call('get', '/presets', { input, session: 'bob' })).code, 403);
    assert.equal(await readFile(path.join(active, 'A.json'), 'utf8'), raw);
    const { archiveEstimate } = await import('../ui/preset-archive.js');
    assert.match(archiveEstimate([{ size: 1000 }], { encodedBodySize: 500, decodedBodySize: 2000 }), /少传 250 B/);
    assert.doesNotMatch(archiveEstimate([{ size: 1000 }]), /少传/);
});

test('OpenAI archive requires a scoped single-use confirmation and restores untouched original bytes', async t => {
    const { active, archive, raw, bob, call, list, preview, confirm } = await presetFixture(t);
    const files = await list();
    assert.doesNotMatch(JSON.stringify(files), /PRIVATE/);
    assert.equal(files.filter(item => item.reason).length, 2);
    for (const file of files.filter(item => item.reason)) assert.equal((await preview([file])).code, 409);
    assert.equal((await preview([{ ...files[0], name: '../outside' }])).code, 409);
    const { plan } = await preview(files.filter(item => !item.reason));
    assert.ok(plan);
    assert.equal((await call('post', '/presets/confirm', { input: { plan, action: 'archive' } })).code, 400);
    assert.equal((await confirm(plan, 'restore')).code, 409);
    assert.equal((await confirm(plan, 'archive', { as: bob })).code, 409);
    assert.equal((await confirm(plan, 'archive', { session: 'bob' })).code, 403);
    assert.equal((await confirm(plan, 'archive', { trusted: false })).code, 403);
    assert.equal((await call('post', '/delete', { input: { plan, entries: ['x'] } })).code, 409);
    await assert.rejects(stat(archive), { code: 'ENOENT' });
    assert.equal((await confirm(plan)).moved, 2);
    assert.equal((await confirm(plan)).code, 409);
    assert.equal((await list()).length, 2);
    const archived = await list('restore');
    assert.equal(archived.length, 2);
    for (const file of archived) assert.equal(await readFile(path.join(archive, file.name + '.json'), 'utf8'), raw);
    const restore = await preview(archived, 'restore');
    assert.equal((await confirm(restore.plan, 'restore')).moved, 2);
    for (const file of archived) assert.equal(await readFile(path.join(active, file.name + '.json'), 'utf8'), raw);
    assert.equal((await list('restore')).length, 0);
});

test('batch delete only removes confirmed, unchanged and unprotected active presets for this account', async t => {
    const { call, active, archive, put, raw, list, preview, confirm, bob, settings } = await presetFixture(t);
    assert.equal((await call('get', '/access')).presetDelete, true);
    await put(active, 'Default.json', raw);
    await mkdir(archive);
    await put(archive, 'A.json', raw);
    await link(path.join(active, 'Linked.json'), path.join(active, 'Alias.json'));
    const files = await list('delete');
    const chosen = files.filter(item => !item.reason);
    assert.equal(chosen.length, 2);
    for (const file of files.filter(item => item.reason)) assert.equal((await preview([file], 'delete')).code, 409);
    const cancelled = await preview(chosen, 'delete');
    await call('post', '/preview/cancel', { input: { plan: cancelled.plan } });
    assert.equal((await confirm(cancelled.plan, 'delete')).code, 409);
    const stale = await preview(chosen, 'delete');
    await put(active, 'A.json', 'new');
    assert.equal((await confirm(stale.plan, 'delete')).code, 409);
    const next = (await list('delete')).filter(item => !item.reason);
    const changed = await preview(next, 'delete');
    await settings('A');
    assert.equal((await confirm(changed.plan, 'delete')).code, 409);
    await settings('Current');
    const { plan } = await preview(next, 'delete');
    assert.ok(plan);
    assert.equal((await call('post', '/presets/confirm', { input: { plan, action: 'delete' } })).code, 400);
    assert.equal((await confirm(plan, 'archive')).code, 409);
    assert.equal((await confirm(plan, 'delete', { as: bob })).code, 409);
    assert.equal((await confirm(plan, 'delete', { session: 'bob' })).code, 403);
    assert.equal((await confirm(plan, 'delete')).deleted, 2);
    assert.equal((await confirm(plan, 'delete')).code, 409);
    assert.equal((await list('delete')).length, 4);
    for (const item of next) await assert.rejects(stat(path.join(active, item.name + '.json')), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(archive, 'A.json'), 'utf8'), raw);
});

test('archive rejects changed selections, stale files, destination collisions and linked directories', async t => {
    const { active, archive, raw, bob, call, put, settings, list, preview, confirm } = await presetFixture(t);
    const [file] = (await list()).filter(item => item.name === 'A');
    const { plan } = await preview([file]);
    await settings('A');
    assert.equal((await confirm(plan)).code, 409);
    await settings('Current');
    const changed = await preview([file]);
    await put(active, 'A.json', 'changed');
    assert.equal((await confirm(changed.plan)).code, 409);
    const next = (await list()).find(item => item.name === '云月 B');
    const clash = await preview([next]);
    await mkdir(archive);
    await put(archive, '云月 B.json', 'do not overwrite');
    assert.equal((await confirm(clash.plan)).code, 409);
    assert.equal(await readFile(path.join(active, '云月 B.json'), 'utf8'), raw);
    assert.equal(await readFile(path.join(archive, '云月 B.json'), 'utf8'), 'do not overwrite');
    if (process.platform !== 'win32') {
        await symlink(bob.directories.root, path.join(archive, 'link.json'));
        assert.equal((await call('get', '/presets', { input: { action: 'restore' } })).code, 403);
    }
});

test('a crash after exclusive link can be reversed with explicit confirmation, never by listing', async t => {
    const { active, archive, list, preview, confirm, raw } = await presetFixture(t);
    await mkdir(archive);
    const original = path.join(active, 'A.json');
    await link(original, path.join(archive, 'A.json'));
    const linked = await list('restore');
    assert.equal(linked[0].interrupted, true);
    assert.equal((await stat(original)).nlink, 2);
    const { plan } = await preview(linked, 'restore');
    assert.equal((await confirm(plan, 'restore')).moved, 1);
    assert.equal((await stat(original)).nlink, 1);
    assert.equal(await readFile(original, 'utf8'), raw);
});

test('live guards cover character and group bindings, profile changes and incomplete hosts', async () => {
    const { presetGuards } = await import('../ui/preset-archive.js');
    assert.throws(() => presetGuards({}));
    const ctx = { characters: [{ name: 'Card' }], groups: [{ name: 'Group' }],
        extensionSettings: { connectionManager: { profiles: [{ preset: 'Profile' }] } },
        chatCompletionSettings: { preset_settings_openai: 'Current' },
        getPresetManager: () => ({ getSelectedPresetName: () => 'Current' }) };
    const host = { getContext: () => ctx };
    for (const name of ['Card', 'group', 'Profile', 'Current']) assert.ok(presetGuards(host).reason(name));
    assert.equal(presetGuards(host).reason('unused'), undefined);
    ctx.chatCompletionSettings.preset_settings_openai = 'Other';
    assert.throws(() => presetGuards(host));
});
