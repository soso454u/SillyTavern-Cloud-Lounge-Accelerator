import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { createResourceRoutes } from '../server/resource-management.js';
import { entryKey, ResourceClient } from '../modules/resource-client.js';
import { prepareNativeDelete } from '../modules/resource-native.js';

function chunk(type, data) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    let crc = 0xffffffff;
    for (const byte of bytes.subarray(4, -4)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    bytes.writeUInt32BE((~crc) >>> 0, bytes.length - 4);
    return bytes;
}

function png(card, pixel = 255) {
    const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
    const meta = Buffer.concat([Buffer.from('ccv3\0'), Buffer.from(Buffer.from(JSON.stringify(card)).toString('base64'))]);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
        chunk('IDAT', deflateSync(Buffer.from([0, pixel, 0, 255]))), chunk('tEXt', meta), chunk('IEND', Buffer.alloc(0)),
    ]);
}

const baseCard = {
    spec: 'chara_card_v3', spec_version: '3.0', chat: 'same', data: {
        name: '测试角色', description: '<script>fixture()</script>', creator: '测试作者', character_version: '1',
        extensions: { world: 'shared' },
        character_book: { name: '内嵌示例', entries: [{ keys: ['keyword'], content: 'embedded', enabled: true }] },
    },
};
const book = { entries: { 0: { uid: 0, key: ['foo'], keysecondary: ['bar'], content: '<img src=x>', disable: false, caseSensitive: true } } };
function chat(world, count = 1) {
    return [{ character_name: '角色', chat_metadata: world ? { world_info: world } : {} },
        ...Array.from({ length: count }, (_, i) => ({
            name: i % 2 ? '角色' : '本人', mes: '正文 ' + i + '<iframe>plain</iframe>',
            is_user: i % 2 === 0, swipes: ['第一版', '第二版'],
        })),
    ].map(item => JSON.stringify(item)).join('\n') + '\n';
}

async function fixture(t, version = '1.18.0') {
    const top = await mkdtemp(path.join(tmpdir(), 'cla-related-fixture-'));
    const data = path.join(top, 'data'), user = path.join(data, 'alice'), install = path.join(top, 'install');
    const directories = { root: user };
    for (const key of ['characters', 'chats', 'groupChats', 'groups', 'worlds', 'thumbnailsAvatar']) {
        directories[key] = path.join(user, key === 'thumbnailsAvatar' ? 'thumbnails/avatar' : key);
        await mkdir(directories[key], { recursive: true });
    }
    await mkdir(install);
    await writeFile(path.join(install, 'package.json'), JSON.stringify({ name: 'sillytavern', version }));
    const put = async (relative, value) => {
        const target = path.join(user, relative);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    };
    const worldSettings = { world_info: { globalSelect: ['global'], charLore: [{ name: 'A', extraBooks: ['additional'] }] } };
    await put('settings.json', {
        secretFixture: 'HIDDEN-TEST-KEY',
        ...(version === '1.19.0' ? { world_info_settings: worldSettings } : worldSettings),
        power_user: { persona_descriptions: { 'tester.png': { lorebook: 'persona' } } },
    });
    const routes = new Map(), router = Object.fromEntries(['get', 'post'].map(method => [method, (name, handle) => routes.set(method + name, handle)]));
    const close = createResourceRoutes(router, { dataRoot: () => data, installRoot: install });
    t.after(async () => { close(); await rm(top, { recursive: true, force: true }); });
    const alice = { profile: { handle: 'alice', enabled: true }, directories };
    const call = async (endpoint, input = {}, method = 'get') => {
        const res = {
            code: 200, set() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; },
        };
        await routes.get(method + '/resources' + endpoint)({ user: alice, query: input, body: input, is: () => true, get: () => '1' }, res);
        return { code: res.code, ...res.body };
    };
    const all = async folder => (await call('/list', { root: 'user', path: folder })).rows;
    const get = file => readFile(path.join(user, file));
    const freeze = () => {
        const now = Date.now() + 120000;
        t.mock.method(Date, 'now', () => now);
    };
    const prepare = async (item, options = {}) => {
        const { plan } = await call('/preview', { entries: [item] }, 'post');
        assert.ok(plan);
        const key = entryKey(item);
        const { receipt } = await call('/native/prepare', { plan, key, confirmUserData: true, ...options }, 'post');
        assert.ok(receipt);
        return { plan, key, receipt };
    };
    return { put, call, all, get, prepare, freeze, user };
}

test('compares card metadata and images and keeps separately named chat histories', async t => {
    const { put, call, all } = await fixture(t);
    await put('characters/A.png', png(baseCard));
    await put('characters/B.png', png({ ...baseCard, chat: 'other' }));
    await put('characters/C.png', png(baseCard, 0));
    await put('characters/D.png', png({ ...baseCard, data: { ...baseCard.data, description: '新版', character_version: '2' } }));
    await put('worlds/shared.json', book);
    await put('worlds/additional.json', book);
    await put('groups/room.json', { name: '群组', members: ['A.png'], chats: ['room'] });
    await put('chats/A/same.jsonl', chat('shared', 23));
    await put('chats/A/same.jsonl.gz', gzipSync(chat('shared', 23)));
    await put('chats/B/other.jsonl', chat('global'));
    const [first, second, third, fourth] = await all('characters');
    assert.equal(first.edit.kind, 'character');
    assert.equal(first.native, null, 'a newly written card can open in the native editor before deletion becomes available');
    const settings = (await all('')).find(item => item.name === 'settings.json');
    assert.equal(settings.edit, null);
    assert.equal(settings.native, null);
    const preview = await call('/content', first);
    assert.equal(preview.type, 'character');
    assert.equal(preview.card.embedded.count, 1);
    assert.deepEqual(preview.refs.map(ref => ref.name), ['shared', 'additional']);
    assert.equal(preview.groups[0].name, '群组');
    assert.doesNotMatch(JSON.stringify(preview), /HIDDEN-TEST-KEY/);
    const embedded = await call('/content', { ...first, view: 'embedded' });
    assert.equal(embedded.book.rows[0].content, 'embedded');
    const relatives = await call('/related-chats', first);
    assert.equal(relatives.total, 2);
    assert.equal((await call('/related-chats', second)).rows[0].name, 'other.jsonl');
    const compare = (other) => call('/compare', { ...first, other: other.path, otherStamp: other.stamp });
    assert.equal((await compare(second)).verdict, 'exact');
    assert.equal((await compare(second)).bindingsEqual, false);
    assert.equal((await compare(third)).verdict, 'avatar');
    assert.equal((await compare(fourth)).verdict, 'revision');
    for (const file of relatives.rows) {
        const page = await call('/content', file);
        assert.equal(page.rows.length, 10, JSON.stringify(page));
        assert.match(page.rows[0].text, /正文 0.*<iframe>/u);
        assert.equal(page.world, 'shared');
        const next = await call('/content', { ...file, ...page.next, message: 0, swipe: 1 });
        assert.equal(next.rows[0].text, '第二版');
        assert.match(next.rows[1].text, /正文 11/u);
    }
    assert.equal((await call('/content', { path: 'settings.json' })).code, 403);
    assert.equal((await call('/content', { path: 'characters/../settings.json' })).code, 403);
});

test('blocks referenced or unreadable world info and rechecks on execution', async t => {
    const { put, call, all, prepare, freeze, user, get } = await fixture(t, '1.19.0');
    await put('characters/A.png', png(baseCard));
    for (const name of ['shared', 'global', 'chat-only', 'free', 'twin', 'persona', 'changed']) await put('worlds/' + name + '.json', book);
    await put('worlds/twin.json', { entries: { 0: { ...book.entries[0], caseSensitive: false } } });
    await put('groupChats/historical.jsonl.gz', gzipSync(chat('chat-only')));
    freeze();
    const items = await all('worlds');
    const byName = name => items.find(item => item.name === name + '.json');
    for (const name of ['shared', 'global', 'chat-only', 'persona']) {
        const refs = await call('/world-references', byName(name));
        assert.ok(refs.refs.length, JSON.stringify(refs));
        assert.equal((await call('/preview', { entries: [byName(name)] }, 'post')).code, 409);
    }
    const diff = await call('/compare', { ...byName('free'), other: byName('twin').path });
    assert.equal(diff.total, 1);
    const fresh = await prepare(byName('free'));
    await put('chats/A/late.jsonl', chat('free'));
    assert.equal((await call('/native/execute', fresh, 'post')).code, 409);
    assert.ok(await get('worlds/free.json'));
    const unlinked = await prepare(byName('changed'));
    if (process.platform === 'win32') await put('groupChats/unknown.jsonl', 'corrupt JSONL');
    else await symlink(path.join(user, 'settings.json'), path.join(user, 'groupChats', 'unknown.jsonl'));
    assert.equal((await call('/native/execute', unlinked, 'post')).code, 409);
    assert.ok(await get('worlds/changed.json'));
});

test('reads and filters long chat messages before searching or splitting visible text', async t => {
    const { put, call, all } = await fixture(t);
    const text = 'a'.repeat(16000) + '剩余正文';
    const source = [
        { chat_metadata: {} },
        { mes: `前言<PREWRITE>${'x'.repeat(530000)}隐藏词</PREWRITE><CONTENT note=">">${text}<think>过滤</think></CONTENT><choices>选项</choices>`,
            swipes: ['<content>其他版本<THINK>隐藏版本</think></content>'] },
        { mes: 'z'.repeat(9 * 1024 * 1024) },
        { mes: '<content>后续消息</content>' },
    ].map(value => JSON.stringify(value)).join('\n');
    await put('chats/A/long.jsonl', source);
    await put('chats/A/long.jsonl.gz', gzipSync(source));
    const filter = { includeTags: '<content> choices', excludeTags: '<prewrite>，think' };
    for (const item of await all('chats/A')) {
        const read = options => call('/content', { ...item, ...filter, ...options });
        const page = await read({});
        assert.equal(page.ok, true, JSON.stringify(page.error));
        assert.equal(page.rows[0].text, 'a'.repeat(16000));
        assert.equal(page.rows[1].omitted, true);
        assert.equal(page.rows[2].text, '后续消息');
        assert.equal((await read({ message: '0', textOffset: page.rows[0].textNext })).rows[0].text, '剩余正文\n\n选项');
        assert.equal((await read({ message: '0', swipe: '0' })).rows[0].text, '其他版本');
        assert.deepEqual((await read({ q: '隐藏词' })).rows, []);
        assert.equal((await read({ q: '剩余正文' })).rows.length, 1);
        const excludeOnly = await read({ includeTags: '', q: '前言' });
        assert.match(excludeOnly.rows[0].text, /^前言<CONTENT/u);
    }
});

test('reviews unknown and confirmed world references separately and requires an explicit choice for uncertainty', async t => {
    const { put, call, all, freeze, get } = await fixture(t);
    for (const name of ['old', 'kept', 'late']) await put(`worlds/${name}.json`, book);
    await put('chats/A/broken.jsonl', '{unreadable');
    await put('chats/A/referenced.jsonl', chat('kept'));
    freeze();
    const worlds = await all('worlds');
    const preview = await call('/preview', { entries: worlds, reviewWorlds: true }, 'post');
    assert.equal(preview.ok, true);
    const statuses = Object.fromEntries(preview.entries.map(item => [item.native.name, item.worldReferences]));
    assert.deepEqual(statuses, { old: 'unknown', kept: 'referenced', late: 'unknown' });
    const args = name => ({ plan: preview.plan, key: entryKey(worlds.find(item => item.native.name === name)), confirmUserData: true });
    const prepare = (name, confirmUnknownWorld) => call('/native/prepare', { ...args(name), confirmUnknownWorld }, 'post');
    assert.equal((await prepare('old', false)).code, 409);
    assert.equal((await prepare('kept', true)).code, 409);
    const late = await prepare('late', true);
    await put('chats/A/new-reference.jsonl', chat('late'));
    assert.equal((await call('/native/execute', { ...args('late'), receipt: late.receipt }, 'post')).code, 409);
    const old = await prepare('old', true);
    assert.equal((await call('/native/execute', { ...args('old'), receipt: old.receipt }, 'post')).ok, true);
    await assert.rejects(get('worlds/old.json'), { code: 'ENOENT' });
    assert.ok(await get('worlds/kept.json'));
    assert.ok(await get('worlds/late.json'));
});

test('manually selected worlds delete with one confirmation even when old references exist', async t => {
    const { put, call, all, freeze, get } = await fixture(t);
    await put('characters/A.png', png(baseCard));
    await put('worlds/shared.json', book);
    await put('chats/A/broken.jsonl', '{unreadable');
    await put('chats/A/referenced.jsonl', chat('shared'));
    freeze();
    const [world] = await all('worlds');
    const { plan, entries, worldDeleteChoices } = await call('/preview', { entries: [world], worldDeleteChoices: true }, 'post');
    assert.equal(worldDeleteChoices, true);
    assert.equal(entries[0].standaloneWorld, true);
    assert.equal((await call('/native/prepare', { plan, key: entryKey(world), confirmUserData: true }, 'post')).code, 400);
    const client = new ResourceClient({ isBusy: () => false });
    client.request = async (endpoint, { body }) => {
        const result = await call(endpoint, body, 'post');
        if (!result.ok) throw new Error(result.error);
        return result;
    };
    const result = await client.deleteItems(plan, entries, {
        confirmUserData: true, signal: new AbortController().signal,
        prepareNative: async (_action, options) => {
            assert.equal(options.standaloneWorld, true);
            return execute => execute();
        },
    });
    assert.equal(result.success, 1);
    await assert.rejects(get(world.path), { code: 'ENOENT' });
    assert.ok(await get('characters/A.png'));
    assert.equal(await get('chats/A/referenced.jsonl').then(String), chat('shared'));
});

test('scoped card removal keeps independent data and only deletes the opted-in thumbnail', async t => {
    const { put, call, all, get, prepare, freeze } = await fixture(t);
    for (const mode of ['keep', 'clean']) {
        await put('characters/' + mode + '.png', png(baseCard));
        await put('thumbnails/avatar/' + mode + '.png', png(baseCard));
        await put('chats/' + mode + '/same.jsonl', chat('shared'));
    }
    await put('chats/clean/same.jsonl.gz', gzipSync(chat('shared') + JSON.stringify({ mes: 'large'.repeat(2 * 1024 * 1024) })));
    await put('worlds/shared.json', book);
    freeze();
    const cards = await all('characters');
    const copies = [];
    for (const item of cards) {
        const clean = item.name === 'clean.png';
        const args = await prepare(item);
        assert.equal((await call('/native/execute', { ...args, confirmLinkedCache: clean }, 'post')).ok, true);
        const result = await call('/native/result', args, 'post');
        assert.equal(result.removed, true);
        assert.ok(result.savedEmbeddedWorld);
        copies.push(result.savedEmbeddedWorld);
        if (clean) {
            assert.ok(result.cache.size);
            await assert.rejects(get('thumbnails/avatar/' + item.name), { code: 'ENOENT' });
        } else assert.ok(await get('thumbnails/avatar/' + item.name));
        assert.ok(await get('chats/' + item.name.slice(0, -4) + '/same.jsonl'));
    }
    const [regular, archive] = await all('chats/clean');
    assert.equal(archive.risk, 'archived-chat');
    const broken = gzipSync(chat('shared'));
    broken[0] ^= 1;
    await put('chats/clean/broken.jsonl.gz', broken);
    const corrupted = (await all('chats/clean')).find(item => item.name === 'broken.jsonl.gz');
    assert.equal((await call('/preview', { entries: [corrupted] }, 'post')).code, 422);
    const preview = await call('/preview', { entries: [archive] }, 'post');
    assert.equal((await call('/delete', { plan: preview.plan, entries: [entryKey(archive)] }, 'post')).code, 400);
    const deleted = await call('/delete', { plan: preview.plan, entries: [entryKey(archive)], confirmUserData: true }, 'post');
    assert.equal(deleted.success, 1);
    assert.ok(await get(regular.path));
    assert.ok(await get('worlds/shared.json'));
    assert.equal(copies[0], copies[1], 'the identical embedded book is saved only once');
    const saved = JSON.parse(await get(`worlds/${copies[0]}.json`));
    assert.equal(saved.entries[0].content, 'embedded');
    assert.equal(saved.originalData.entries[0].content, 'embedded');
    await assert.rejects(get(archive.path), { code: 'ENOENT' });
});

test('discards the embedded book only when chosen, and preserves the card if the backup fails', async t => {
    const { put, call, all, get, freeze, prepare, user } = await fixture(t);
    await put('characters/keep.png', png(baseCard));
    await put('characters/discard.png', png(baseCard));
    freeze();
    const [discard, keep] = await all('characters');
    const optedIn = await prepare(discard, { discardEmbeddedWorld: true });
    assert.equal((await call('/native/execute', optedIn, 'post')).ok, true);
    assert.deepEqual(await all('worlds'), []);

    const normal = await prepare(keep);
    await rm(path.join(user, 'worlds'), { recursive: true });
    assert.match((await call('/native/execute', normal, 'post')).error, /无法另存内嵌世界书/);
    assert.ok(await get(keep.path));
});

test('combined delete skips the card if any selected history fails', async () => {
    const actions = [];
    const client = new ResourceClient({ isBusy: () => false });
    client.request = async method => {
        if (method === '/native/prepare') return { receipt: 'receipt' };
        if (method === '/native/result') return { removed: false, size: 0, allocated: 0 };
        return {};
    };
    const entries = [
        { root: 'user', path: 'characters/card.png', native: { kind: 'character', name: 'card.png' } },
        { root: 'user', path: 'chats/card/chat.jsonl', native: { kind: 'chat', avatar: 'card.png' } },
    ];
    const result = await client.deleteItems('opaque', entries, {
        confirmUserData: true, signal: new AbortController().signal,
        prepareNative: async action => async () => actions.push(action.kind),
    });
    assert.deepEqual(actions, ['chat']);
    assert.equal(result.failed, 1);
    assert.equal(result.skipped, 1);
});

test('an active card does not block deletion of other selected cards', async () => {
    const client = new ResourceClient({ isBusy: () => false });
    const removed = [];
    client.request = async (method, { body }) => {
        if (method === '/native/prepare') return { receipt: 'fixture' };
        if (method === '/native/execute') { removed.push(body.key); return {}; }
        if (method === '/native/result') return { removed: true, size: 1, allocated: 1 };
        return {};
    };
    const entries = ['active.png', 'other.png'].map(name => ({ root: 'user', path: 'characters/' + name, native: { kind: 'character', name } }));
    const result = await client.deleteItems('opaque', entries, {
        confirmUserData: true,
        signal: new AbortController().signal,
        prepareNative: async action => {
            if (action.name === 'active.png') throw new Error('角色正在当前聊天中使用');
            return execute => execute();
        },
    });
    assert.deepEqual(removed, [entryKey(entries[1])]);
    assert.deepEqual([result.success, result.failed, result.skipped], [1, 1, 0]);
});

test('previews a card and its world together, but only removes the world after the card', async t => {
    const { put, call, all, get, freeze } = await fixture(t, '1.19.0');
    await put('characters/A.png', png(baseCard));
    await put('characters/B.png', png(baseCard));
    await put('worlds/shared.json', book);
    freeze();
    const [a, b] = await all('characters');
    const [world] = await all('worlds');
    const preview = entries => call('/preview', { entries }, 'post');
    const setup = async (plan, item) => {
        const key = entryKey(item);
        const { receipt } = await call('/native/prepare', { plan, key, confirmUserData: true }, 'post');
        return { plan, key, receipt };
    };

    assert.equal((await preview([world, a])).code, 409, 'another card still references the world');
    await put('chats/A/retained.jsonl', chat('shared'));
    assert.equal((await preview([world, a, b])).code, 409, 'a retained chat still references the world');
    await put('chats/A/retained.jsonl', chat());
    const early = await preview([world, a, b]);
    assert.equal(early.ok, true);
    assert.equal((await call('/native/execute', await setup(early.plan, world), 'post')).code, 409);

    const cardOnly = await preview([a]);
    assert.deepEqual(cardOnly.entries.map(entryKey), [entryKey(a)]);
    await put('settings.json', { world_info_settings: { world_info: { charLore: [{ name: 'A', extraBooks: ['shared'] }] } } });
    const previewLinked = entries => call('/preview', { entries, includeLinkedWorlds: true }, 'post');
    const linkedEarly = await previewLinked([a, b]);
    const linked = linkedEarly.entries.at(-1);
    assert.equal(entryKey(linked), entryKey(world));
    assert.deepEqual(linked.linkedCards, [entryKey(a), entryKey(b)]);
    const earlyWorld = await call('/native/execute', await setup(linkedEarly.plan, linked), 'post');
    assert.match(earlyWorld.error, /关联角色卡尚未删除/);

    const { plan, entries } = await previewLinked([a, b]);
    const client = new ResourceClient({ isBusy: () => false });
    client.request = async (endpoint, { body }) => {
        const result = await call(endpoint, body, 'post');
        if (!result.ok) throw new Error(result.error);
        return result;
    };
    const actions = [];
    const result = await client.deleteItems(plan, entries, {
        confirmUserData: true,
        signal: new AbortController().signal,
        prepareNative: async (action, options) => async execute => {
            actions.push(action.kind);
            if (action.kind === 'world') assert.deepEqual(options.removedAvatars, new Set(['A.png', 'B.png']));
            await execute();
        },
    });
    assert.deepEqual(actions, ['character', 'character', 'world']);
    assert.equal(result.success, 3);
    assert.equal(result.failed, 0);
    await assert.rejects(get(world.path), { code: 'ENOENT' });
    assert.ok(await get('chats/A/retained.jsonl'));
});

test('keeps an optional linked world when a retained chat still references it', async t => {
    const { put, call, all, get, freeze } = await fixture(t);
    await put('characters/A.png', png(baseCard));
    await put('worlds/shared.json', book);
    freeze();
    const [card] = await all('characters');
    const { plan, entries } = await call('/preview', { entries: [card], includeLinkedWorlds: true }, 'post');
    assert.equal(entries.length, 2);
    const [, world] = entries;
    await put('chats/A/retained.jsonl', chat('shared'));

    const client = new ResourceClient({ isBusy: () => false });
    client.request = async (endpoint, { body }) => {
        const result = await call(endpoint, body, 'post');
        if (!result.ok) throw new Error(result.error);
        return result;
    };
    const result = await client.deleteItems(plan, entries, {
        confirmUserData: true, signal: new AbortController().signal,
        prepareNative: async () => execute => execute(),
    });
    assert.deepEqual([result.success, result.failed], [1, 1]);
    assert.match(result.issues[0].reason, /仍有引用（聊天绑定 · chats\/A\/retained\.jsonl）/);
    await assert.rejects(get(card.path), { code: 'ENOENT' });
    assert.ok(await get(world.path));
    assert.ok(await get('chats/A/retained.jsonl'));
});

test('deletes a selected orphan chat and protects active chats or restored characters', async t => {
    const { put, call, all, get, freeze } = await fixture(t);
    const orphanFolder = 'chats/顾冉';
    await put(orphanFolder + '/01.jsonl', chat());
    await put(orphanFolder + '/02.jsonl', chat());
    await put('chats/其他角色/01.jsonl', chat());
    freeze();
    const [first, second] = await all(orphanFolder);
    const preview = async item => call('/preview', { entries: [item] }, 'post');
    const client = new ResourceClient({ isBusy: () => false });
    client.request = async (endpoint, { body }) => {
        const result = await call(endpoint, body, 'post');
        if (!result.ok) throw new Error(result.error);
        return result;
    };
    let active = first.native.name;
    const events = [];
    const scriptApi = { characters: [], getCurrentChatId: () => active, event_types: { CHAT_DELETED: 'deleted' },
        eventSource: { emit: (...args) => events.push(args) } };
    const remove = ({ plan, entries }) => client.deleteItems(plan, entries, {
        confirmUserData: true, signal: new AbortController().signal,
        prepareNative: action => prepareNativeDelete(action, { scriptApi, checkIdle() {} }),
    });

    const blocked = await remove(await preview(first));
    assert.match(blocked.issues[0].reason, /当前聊天受保护/);
    assert.ok(await get(first.path));
    active = undefined;
    const orphan = await preview(first);
    assert.equal(orphan.entries[0].native.orphan, true);
    assert.equal((await remove(orphan)).success, 1);
    assert.deepEqual(events, [['deleted', first.native.name]]);
    await assert.rejects(get(first.path), { code: 'ENOENT' });
    assert.ok(await get('chats/其他角色/01.jsonl'));

    const outdated = await preview(second);
    await put('characters/顾冉.png', png(baseCard));
    const restored = await remove(outdated);
    assert.match(restored.issues[0].reason, /无法确认角色卡仍不存在/);
    assert.ok(await get(second.path));
    assert.equal((await preview(second)).entries[0].native.orphan, undefined);
});
