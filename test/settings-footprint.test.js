import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsFootprint } from '../modules/settings-footprint.js';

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
