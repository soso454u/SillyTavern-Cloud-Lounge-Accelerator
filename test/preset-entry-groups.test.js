import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { folderLayout, PresetLayoutCache, PRESET_GROUPS_KEY } from '../modules/preset-folder-model.js';
import { findPresetSections } from '../modules/preset-section-boundaries.js';
import { PresetEntryGroups } from '../modules/preset-entry-groups.js';

const entries = (...names) => names.map((name, index) => ({ name, identifier: String(index) }));
const flatten = nodes => nodes.flatMap(node => node.entry ? [node.entry] : flatten(node.children));

test('nested main sections become disjoint flat ranges without losing any native rows', () => {
    const prompts = entries('身份1', '身份2', '『 写作规则', '正文', '====↓[内层]↓====', '内文', '====↑[内层]↑====', '写作规则 』', '收尾');
    const before = JSON.stringify(prompts);
    const layout = folderLayout(prompts);
    const folders = layout.filter(node => node.children);
    assert.deepEqual(folders.map(node => node.name), ['写作规则', '内层']);
    assert.ok(folders.every(node => node.children.every(child => child.entry)));
    assert.deepEqual(folders.map(node => node.total), [1, 1]);
    assert.equal(layout.find(node => node.entry?.name === '写作规则 』').marker, true);
    assert.deepEqual(flatten(layout), prompts);
    assert.equal(JSON.stringify(prompts), before);
});

test('manual ranges stay independent and deeper automatic dividers add no more headers', () => {
    const prompts = entries('↓外层↓', '甲', '↓内层↓', '↓深层↓', '乙', '↑深层↑', '↑内层↑', '丙', '丁', '↑外层↑', '↓相邻↓', '戊', '↑相邻↑');
    const manual = [{ start: '7', end: '8', name: '我的分区' }];
    const layout = folderLayout(prompts, manual);
    const folders = layout.filter(node => node.children);
    assert.deepEqual(folders.map(node => node.name), ['外层', '内层', '我的分区', '相邻']);
    assert.deepEqual(folders[1].children.map(node => node.entry.name), ['↓内层↓', '↓深层↓', '乙', '↑深层↑', '↑内层↑']);
    assert.equal(folders[1].children[1].marker, undefined, 'a divider without a duplicate header remains editable inline');
    assert.deepEqual(flatten(layout), prompts);
});

test('parent continuations keep stable source metadata and disjoint drag boundaries', () => {
    const prompts = entries('↓外层↓', '甲', '↓内层↓', '乙', '↑内层↑', '丙', '↑外层↑');
    const sourceId = JSON.stringify(['0', '6']);
    const layout = folderLayout(prompts, [], { [sourceId]: '我的规则' });
    assert.deepEqual(layout.map(node => node.name), ['我的规则', '内层', '我的规则']);
    assert.deepEqual(layout.map(node => JSON.parse(node.id)), [['0', '1'], ['2', '4'], ['5', '6']]);
    assert.equal(layout[0].sourceId, sourceId);
    assert.equal(layout[2].sourceId, sourceId);
    assert.equal(layout[0].rank, 1, 'split ranges have no paired closing marker for insertion');
    assert.deepEqual(folderLayout(prompts, [], {}, [sourceId]).filter(n => n.children).map(n => n.name), ['内层']);
    assert.deepEqual(flatten(layout), prompts);
});

test('the marker visibility preference is preset-scoped and preserves existing metadata', () => {
    const a = { key: 'a', presetName: 'A' }, b = { key: 'b', presetName: 'B' };
    const groups = new PresetEntryGroups({ extensionSettings: {} });
    const parent = JSON.stringify(['1', '6']);
    const manual = [{ start: '2', end: '3', name: '已保存' }];
    groups.saveMeta(a, { manual, names: {}, hidden: [], automaticSubgroups: true }, { expand: parent });
    assert.equal(groups.meta(a).showMarkers, false);
    groups.saveMeta(a, { ...groups.meta(a), showMarkers: true });
    assert.equal(groups.meta(b).showMarkers, false);
    assert.equal(groups.meta(a).showMarkers, true);
    assert.equal(groups.meta(a).automaticSubgroups, true);
    assert.deepEqual(groups.meta(a).manual, manual);
    assert.deepEqual([...groups.expanded(a)], [parent]);
});

test('ordinary ungrouped prompts visually continue the preceding section without changing formal ranges or native order', () => {
    const prompts = entries('前置正文', '↓A↓', '甲', '↑A↑', '接续1', '空白', '↓孤立标记↓', '接续2', '系统标记', '手动1', '手动2', '接续3');
    for (const prompt of prompts) prompt.content = 'real prompt';
    prompts[5].content = ' \n\t'; prompts[8].marker = true;
    const manual = [{ start: '9', end: '10', name: '我的规则' }];
    const before = JSON.stringify([prompts, manual]);
    const layout = new PresetLayoutCache().get(prompts, { manual, names: {}, hidden: [], autoContinue: true }, 'A');
    assert.equal(layout[0].attachedTo, undefined, 'no previous section');
    const folders = layout.filter(node => node.children);
    assert.deepEqual(folders.map(node => node.name), ['A', '我的规则']);
    assert.deepEqual(folders[0].attachedIds, ['4', '7']);
    assert.deepEqual(folders[1].attachedIds, ['11']);
    assert.deepEqual(folders[0].ids, ['1', '2', '3', '4', '7']);
    assert.deepEqual(JSON.parse(folders[0].id), ['1', '3'], 'moveEntries retains formal boundary semantics');
    for (const id of ['5', '6', '8']) assert.equal(layout.find(node => node.entry?.identifier === id).attachedTo, undefined);
    assert.equal(folders[1].custom, true);
    assert.deepEqual(flatten(layout).map(p => p.identifier), prompts.map(p => p.identifier));
    assert.ok(flatten(layout).every(p => !('content' in p)), 'cache contains no prompt body');
    assert.equal(JSON.stringify([prompts, manual]), before);
});

test('continuation is opt-in and standalone segments keep their native positions between every pair of groups', () => {
    const prompts = entries('开头', '↓A↓', '甲', '↑A↑', '散项1', '空白', '散项2', '↓B↓', '乙', '↑B↑', '散项3');
    for (const prompt of prompts) prompt.content = '正文';
    prompts[5].content = '  ';
    const before = JSON.stringify(prompts), cache = new PresetLayoutCache();
    const meta = { names: {}, manual: [], hidden: [] };
    const layout = cache.get(prompts, meta, 'A');
    const folders = layout.filter(node => node.children);
    assert.deepEqual(folders.map(node => node.attachedIds), [[], []]);
    assert.deepEqual(folders.map(node => node.ids), [['1', '2', '3'], ['7', '8', '9']]);
    assert.deepEqual(layout.filter(node => node.unassigned).map(node => [node.entry.identifier, node.unassignedSection]), [['0', '0'], ['4', '4'], ['6', '4'], ['10', '10']]);
    assert.equal(layout.find(node => node.entry?.identifier === '5').unassignedSection, '4', 'blank rows receive a gap separator but never join the previous group');
    assert.ok(layout.every(node => node.attachedTo === undefined));
    assert.deepEqual(flatten(layout).map(node => node.identifier), prompts.map(node => node.identifier));
    meta.autoContinue = true;
    const continued = cache.get(prompts, meta, 'A');
    assert.notEqual(continued, layout);
    assert.deepEqual(continued.filter(node => node.children).map(node => node.attachedIds), [['4', '6'], ['10']]);
    meta.autoContinue = false;
    assert.deepEqual(cache.get(prompts, meta, 'A'), layout);
    assert.equal(JSON.stringify(prompts), before);
});

test('continuation, name fitting and compact rows are independent preset display preferences', () => {
    const groups = new PresetEntryGroups({ extensionSettings: {} });
    const a = { key: 'a', presetName: 'A' }, b = { key: 'b', presetName: 'B' };
    assert.equal(groups.meta(a).autoContinue, false); assert.equal(groups.meta(a).fitNames, false);
    groups.saveMeta(a, { ...groups.meta(a), autoContinue: true, fitNames: true });
    assert.equal(groups.meta(a).compactRows, true, 'existing presets get the compact layout');
    assert.equal(groups.meta(a).compactDensity, 'medium');
    groups.saveMeta(a, { autoContinue: false, compactRows: false, compactDensity: 'tight' });
    assert.equal(groups.meta(a).autoContinue, false); assert.equal(groups.meta(a).fitNames, true);
    assert.equal(groups.meta(a).compactRows, false);
    assert.equal(groups.meta(a).compactDensity, 'tight');
    assert.equal(groups.meta(b).compactDensity, 'medium');
    groups.saveMeta(b, { compactDensity: 'invalid' });
    assert.equal(groups.meta(b).compactDensity, 'medium');
    assert.equal(groups.meta(b).autoContinue, false); assert.equal(groups.meta(b).fitNames, false);
    assert.equal(groups.meta(b).compactRows, true);
    assert.equal(groups.extensionSettings[PRESET_GROUPS_KEY].schema, 5);
});

test('automatic child recognition remains optional and flat, and never divides a saved manual range', () => {
    const prompts = entries('↓A↓', '甲', '↓B↓', '乙', '↓C↓', '丙', '↑C↑', '↑B↑', '↑A↑');
    const defaultLayout = folderLayout(prompts);
    assert.deepEqual(defaultLayout.filter(n => n.children).map(n => n.name), ['A', 'B']);
    const fine = folderLayout(prompts, [], {}, [], { automaticSubgroups: true });
    assert.deepEqual(fine.filter(n => n.children).map(n => n.name), ['A', 'B', 'C']);
    assert.ok(fine.filter(n => n.children).every(n => n.children.every(child => child.entry)));
    const manual = [{ start: '2', end: '7', name: '已保存手动组' }];
    assert.deepEqual(folderLayout(prompts, manual, {}, [], { automaticSubgroups: true }).filter(n => n.children).map(n => n.name), ['A', '已保存手动组']);
    assert.deepEqual(flatten(fine), prompts);
});

test('existing create/rename/remove methods preserve preset data and all metadata fields, and reject duplicate ranges', async () => {
    const prompts = entries('甲', '乙', '丙', '丁', '戊');
    const context = { key: 'A', presetName: 'A', prompts, order: prompts.map(p => ({ identifier: p.identifier, enabled: true })) };
    const native = JSON.stringify(context);
    const stored = { schema: 5, expandedByPreset: { A: ['old'] }, presets: { '["openai","A"]': {
        names: { old: '保留名称' }, manual: [{ start: '0', end: '1', name: '已有分组' }], hidden: ['hidden'], automaticSubgroups: true, extra: '保留扩展字段',
    } } };
    const groups = new PresetEntryGroups({ host: { prompt: async () => '新名称' }, extensionSettings: { [PRESET_GROUPS_KEY]: stored } });
    groups.context = () => context; groups.valid = ctx => ctx === context; groups.render = () => {};
    assert.throws(() => groups.createGroup(new Set(['0', '1'])), /该范围已有分组/);
    assert.throws(() => groups.createGroup(new Set(['1', '2'])), /已有手动分组交叉/);
    assert.throws(() => groups.createGroup(new Set()), /选择连续范围/);
    await groups.createGroup(new Set(['4', '2']));
    assert.deepEqual(groups.meta(context).manual.at(-1), { start: '2', end: '4', name: '新名称' });
    await groups.renameFolder({ id: '["0","1"]', name: '已有分组', original: '已有分组' });
    assert.equal(stored.presets['["openai","A"]'].manual[0].name, '已有分组', 'read/rename does not mutate the previous settings object');
    groups.removeGroup({ id: '["2","4"]' });
    const meta = groups.meta(context);
    assert.equal(meta.manual.length, 1); assert.equal(meta.manual[0].name, '新名称');
    assert.equal(meta.automaticSubgroups, true); assert.equal(meta.extra, '保留扩展字段');
    assert.deepEqual(meta.names, { old: '保留名称' }); assert.deepEqual(meta.hidden, ['hidden']);
    assert.deepEqual([...groups.expanded(context)], ['old']);
    assert.equal(groups.extensionSettings[PRESET_GROUPS_KEY].schema, 5);
    assert.equal(JSON.stringify(context), native, 'metadata operations do not write prompt_order, body, or enabled');
});
test('unpaired, mismatched and crossed boundaries do not create folders', () => {
    const prompts = entries('=== 基调等 ===', '『 写作规则', '====↓[A]↓====', '写作规则 』',
        '====↑[A]↑====', '↓没有结尾↓', '正文', '↑不同名↑', '末尾');
    assert.deepEqual(findPresetSections(prompts).filter(s => s.name !== '基调等'), []);
    assert.deepEqual(flatten(folderLayout(prompts)), prompts);
});

test('a one-sided heading groups rows until the next divider or its parent end', () => {
    const prompts = entries('---- 外层 ----', '----孤立标题----', '正文', '---- 外层结束 ----', '=== 基调 ===', '甲', '乙', '---- 下一段 ----', '丙', '---- 下一段结束 ----');
    assert.deepEqual(findPresetSections(prompts).map(s => [s.name, s.start, s.end]),
        [['外层', 0, 3], ['基调', 4, 6], ['下一段', 7, 9]]);
    assert.deepEqual(flatten(folderLayout(prompts)), prompts);
});

test('neighbours sharing a name stem fold together; manual groups win', () => {
    const prompts = entries('开头', '身份1', '身份2', '身份3', '「写卡」甲', '「写卡」乙', '「写卡」丙', '单独');
    assert.deepEqual(findPresetSections(prompts).map(s => [s.name, s.start, s.end]), [['身份', 1, 3], ['写卡', 4, 6]]);
    const layout = folderLayout(prompts, [{ start: '2', end: '5', name: '我的' }], {});
    assert.deepEqual(layout.map(n => n.name ?? n.entry.name), ['开头', '身份1', '我的', '「写卡」丙', '单独']);
    assert.deepEqual(flatten(layout), prompts);
});

test('deleted auto groups are hidden without touching rows', () => {
    const prompts = entries('↓A↓', '甲', '↑A↑');
    const layout = folderLayout(prompts, [], {}, [JSON.stringify(['0', '2'])]);
    assert.deepEqual(layout.map(n => n.entry.name), ['↓A↓', '甲', '↑A↑']);
});

test('renamed folders keep their original name for reset', () => {
    const prompts = entries('↓A↓', '甲', '↑A↑');
    const [folder] = folderLayout(prompts, [], { [JSON.stringify(['0', '2'])]: '新名' });
    assert.equal(folder.name, '新名'); assert.equal(folder.original, 'A');
});

test('same-named pairs on separate intervals get independent fold identities', () => {
    const layout = folderLayout(entries('↓A↓', '甲', '↑A↑', '无分组', '↓A↓', '乙', '↑A↑'));
    assert.deepEqual(layout.map(node => node.name ?? node.entry.name), ['A', '无分组', 'A']);
    assert.notEqual(layout[0].id, layout[2].id);
});

test('upgrading clears the old rule and manual grouping store once', () => {
    const legacy = { schema: 4, assignments: { a: { folderId: 'manual' } }, recognition: { rules: [{ id: 'old' }] } };
    const native = { unrelated: { setting: 1 }, [PRESET_GROUPS_KEY]: { a: legacy, b: legacy } };
    let saves = 0;
    const groups = new PresetEntryGroups({ extensionSettings: native, saveSettings: () => saves++ });
    groups.start();
    groups.start();
    assert.equal(saves, 1);
    assert.deepEqual(native, { unrelated: { setting: 1 }, [PRESET_GROUPS_KEY]: { schema: 5, expandedByPreset: {} } });
});

test('rebuilding native rows in the same list releases removed row style references', () => {
    const list = { isConnected: true, dataset: {}, classList: { add() {}, toggle() {}, contains: () => false }, querySelectorAll: () => [], contains: () => false };
    const groups = new PresetEntryGroups({ host: { manager: { listElement: list } } });
    const context = { key: 'same-preset', order: [], prompts: [] };
    groups.key = context.key;
    groups.list = list;
    groups.context = () => context;
    groups.entries = () => [];
    groups.meta = () => ({});
    groups.expanded = () => new Set();
    groups.groupedDrag = { reconcile() {} };
    groups.sortable = () => null;
    for (const method of ['renderToolbar', 'protectSortable', 'watchMultiDrag', 'watchStatus']) groups[method] = () => {};
    for (let rebuild = 0; rebuild < 50; rebuild++) {
        // Native PromptManager replaces list children without replacing the list.
        const removedRow = { isConnected: false };
        groups.rowStyles.set(removedRow, [{ property: 'display', value: '', applied: 'none' }]);
        groups.render();
        assert.equal(groups.rowStyles.size, 0, `removed rows retained after native rebuild ${rebuild}`);
    }
});

test('real v1.35 recognizes paired dividers and keeps identity rows above writing', { skip: !process.env.CLA_PRESET_FIXTURE }, async () => {
    const preset = JSON.parse(await readFile(process.env.CLA_PRESET_FIXTURE, 'utf8'));
    const byId = new Map(preset.prompts.map(prompt => [prompt.identifier, prompt]));
    const ordered = preset.prompt_order[0].order.map(row => byId.get(row.identifier));
    const before = JSON.stringify(preset);
    assert.deepEqual(findPresetSections(ordered).map(x => x.name),
        ['身份', '写卡', '写作规则', '基调等', '不要动', '规则', '小剧场', 'NSFW', '缱绻 (二选一)', '姿势库', 'CP', '⦉ User攻 ⦊', '文风', '肉文', '视角模式', '双视角', '群像', '剧情选项', '选一', '思维链', '不一定管用的破限']);
    const layout = folderLayout(ordered);
    assert.ok(layout.filter(node => node.children).every(node => node.children.every(child => child.entry)));
    for (const name of ['小剧场', 'NSFW', '文风', '视角模式']) assert.equal(layout.filter(node => node.name === name).length, 1);
    const writing = layout.findIndex(node => node.name === '写作规则');
    assert.deepEqual(layout.slice(0, writing).find(node => node.name === '身份').children.map(node => node.entry.name),
        ['身份1', '身份2', '身份3', '身份4', '身份5']);
    assert.deepEqual(flatten(layout), ordered);
    assert.equal(JSON.stringify(preset), before);
});

test('clearing a preset view releases toolbar children and their captured preset context', () => {
    const groups = new PresetEntryGroups({ host: {} });
    groups.clearDisplay = () => {};
    let removed = 0;
    groups.root = { remove() { removed++; } };
    const fields = ['search', 'statusFilter', 'showMarkers', 'automaticSubgroups', 'autoContinue', 'fitNames', 'compactRows', 'compactDensity', 'groupViewButton', 'rawViewButton'];
    const oldContext = { prompts: [{ content: 'old preset' }] };
    for (const field of fields) groups[field] = { listener: () => oldContext };
    groups.clear();
    assert.equal(removed, 1);
    assert.equal(groups.root, null);
    for (const field of fields) assert.equal(groups[field], null, field);
});
