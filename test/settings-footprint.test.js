import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsFootprint, sharedSettingsFootprint } from '../modules/settings-footprint.js';

test('quickReplyV2 counts saved links without traversing live sets or calling serialization hooks', async () => {
    let reads = 0;
    const set = { name: '私有集合', graph: new Proxy({}, { ownKeys() { reads++; return []; } }) };
    set.self = set;
    const config = { setList: [{ set, isVisible: true, settingsDom: set }], dom: set, toJSON() { reads++; } };
    const quickReplyV2 = { isEnabled: true, config, characterConfigs: { person: config, empty: { setList: [] } } };
    const saved = { setList: [{ set: set.name, isVisible: true }] };
    const expected = { isEnabled: true, config: saved, characterConfigs: { person: saved } };
    for (const value of [quickReplyV2, expected]) {
        const report = await settingsFootprint({}, { quickReplyV2: value }, {});
        assert.equal(report.extensions.estimatedBytes, Buffer.byteLength(JSON.stringify(expected)));
        assert.equal(report.extensions.cycles, 0);
        assert.doesNotMatch(JSON.stringify(report), /私有集合|person/);
    }
    assert.equal(reads, 0);
    assert.equal(config.setList[0].set, set);
});

test('a late large preset survives 40k fields, deep nesting, shared objects and cycles', async () => {
    const shared = { value: '中文😃"\n\\' };
    const nested = Array.from({ length: 100 }).reduce(child => ({ child }), shared);
    const presets = [{ content: Array(43000).fill(0) }, { nested, shared }, { content: '云'.repeat(60000) }];
    const cycle = { ok: true };
    cycle.loop = cycle;
    const host = { getContext: () => ({ getPresetManager: id => id === 'openai' ? {
        getPresetList: () => ({ presets, preset_names: { alpha: 0, beta: 1, '名字': 2 } }),
        getSelectedPresetName: () => '名字',
    } : null }) };
    const local = new Map();
    const result = await settingsFootprint({}, { plugin: cycle }, host, { onCategory: (id, stats, rows, selected) => local.set(id, { rows, selected }) });
    assert.equal(result.presets.openai.truncated, false);
    assert.equal(result.presets.openai.count, 3);
    assert.equal(result.presets.openai.largest[0].index, 2);
    assert.equal(result.presets.openai.estimatedBytes, presets.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0));
    assert.equal(result.extensions.cycles, 1);
    assert.equal(local.get('openai').selected, '名字');
    assert.equal(local.get('openai').rows[2].name, '名字');
    assert.doesNotMatch(JSON.stringify(result), /alpha|beta|名字|中文|plugin/);
});

test('legacy name arrays, partial managers, inaccessible data and user cancellation are isolated', async () => {
    const rows = [];
    const script = { getContext: () => ({ getPresetManager(id) {
        if (id === 'novel') throw Error('unavailable');
        if (id === 'context') return { getPresetList: () => ({ presets: [{}], preset_names: ['fixture'] }) };
    } }) };
    const result = await settingsFootprint(script, {}, {}, { onCategory: (_, stats, items) => rows.push(...items) });
    assert.equal(result.presets.novel, null);
    assert.equal(rows[0].name, 'fixture');
    const cancelled = await settingsFootprint(script, {}, {}, { active: () => false, onCategory: () => assert.fail() });
    assert.deepEqual(cancelled.presets, {});
});

test('one scan serves the open ranking and export, then refreshes after closing', async () => {
    let loads = 0;
    const script = { settings: { first: 1 }, getContext() { loads++; } };
    const runtime = {}, target = { isConnected: true }, events = [];
    const view = {
        target,
        onProgress: (id, n, total) => events.push(`${id} ${n}/${total}`),
        onCategory: (id, stats, rows) => events.push(rows[0].name),
    };
    const ranking = sharedSettingsFootprint(runtime, script, { PrivateConfig: 1 }, view);
    assert.equal(sharedSettingsFootprint(runtime, script, {}), ranking);
    const result = await ranking;
    assert.equal(events[0], 'openai 1/10');
    assert.deepEqual(events.slice(-4), ['settings 9/10', 'first', 'extensions 10/10', 'PrivateConfig']);
    assert.doesNotMatch(JSON.stringify(result), /PrivateConfig|first/);
    assert.equal(await sharedSettingsFootprint(runtime, script, {}), result);
    assert.equal(loads, 1);
    target.isConnected = false;
    assert.equal((await sharedSettingsFootprint(runtime, script, {})).extensions.count, 0);
    assert.equal(loads, 2);
});

test('a late view gets earlier categories and closing it does not cancel the copying task', async () => {
    const runtime = {}, target = { isConnected: true }, seen = [];
    const script = { getContext: () => ({ getPresetManager: id => id === 'openai' ? {
        getPresetList: () => ({ presets: [{ first: 1 }] }),
    } : null }) };
    const copy = sharedSettingsFootprint(runtime, script, { second: 1 });
    await Promise.resolve();
    const ranking = sharedSettingsFootprint(runtime, script, {}, {
        target, onProgress() {}, onCategory(id) { seen.push(id); },
    });
    assert.deepEqual(seen, ['openai']);
    target.isConnected = false;
    assert.equal(ranking, copy);
    assert.equal((await copy).extensions.count, 1);
    assert.deepEqual(seen, ['openai']);
});

test('timeout keeps completed categories and whole entries of the interrupted category', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const extensions = { small: 1, big: new Proxy(Array(500), {
        getOwnPropertyDescriptor(array, key) {
            now = 8001;
            return Reflect.getOwnPropertyDescriptor(array, key);
        },
    }) };
    const rows = [];
    const result = await settingsFootprint({ settings: { ok: 1 } }, extensions, {}, {
        onCategory: (id, stats, items) => rows.push(...items.map(row => row.name)),
    });
    assert.equal(result.timedOut, 'extensions');
    assert.equal(result.settingsWithoutExtensions.count, 1);
    assert.equal(result.extensions.truncated, true);
    assert.equal(result.extensions.count, 1);
    assert.deepEqual(rows, ['ok', 'small']);
    assert.equal(result.presets.reasoning, null);
});

test('shared branches reuse sizes and count each occurrence without expanding a cyclic leaf', async () => {
    const leaf = {};
    leaf.self = leaf;
    let heavy = leaf, expected = '{"self":}'.length;
    for (let i = 0; i < 25; i++) {
        heavy = { a: heavy, b: heavy };
        expected = 2 * expected + '{"a":,"b":}'.length;
    }
    const { extensions } = await settingsFootprint({}, { first: 1, heavy, last: 2 }, {});
    assert.equal(extensions.count, 3);
    assert.equal(extensions.cycles, 1);
    assert.equal(extensions.estimatedBytes, expected + 2);
    const a = {}, b = { other: a };
    a.next = b;
    const mixed = await settingsFootprint({}, { a, b }, {});
    assert.equal(mixed.extensions.estimatedBytes, 2 * '{"next":{"other":}}'.length);
});

test('each slow configuration is skipped independently and only the local view receives names', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const slow = () => new Proxy({ value: 1 }, {
        ownKeys(target) { now += 251; return Reflect.ownKeys(target); },
    });
    const host = { getContext: () => ({ getPresetManager: id => id === 'openai' ? {
        getPresetList: () => ({ presets: [{ value: 1 }] }),
    } : null }) };
    const local = [];
    const report = await settingsFootprint({}, { PrivateA: slow(), ok: 2, PrivateB: slow(), last: 3 }, host, {
        onCategory: (id, stats, rows, selected, skipped) => local.push([id, skipped]),
    });
    assert.deepEqual(local, [['openai', []], ['extensions', ['PrivateA', 'PrivateB']]]);
    assert.equal(report.presets.openai.count, 1);
    assert.equal(report.extensions.timedOutCount, 2);
    assert.equal(report.extensions.count, 2);
    assert.equal(report.extensions.estimatedBytes, 2);
    assert.equal(report.timedOut, undefined);
    assert.doesNotMatch(JSON.stringify(report), /PrivateA|PrivateB/);
});
