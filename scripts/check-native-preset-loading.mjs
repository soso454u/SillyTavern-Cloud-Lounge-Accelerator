// Pass trusted local SillyTavern source roots. Only synthetic settings enter the
// fixture. The native save routine writes to an in-memory request recorder.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

function excerpt(source, start, end) {
    const offset = source.indexOf(start);
    const finish = source.indexOf(end, offset);
    assert.ok(offset >= 0 && finish > offset, 'Review changed upstream code at ' + start);
    return source.slice(offset, finish + end.length);
}

async function loadFixture(root) {
    const read = file => readFile(join(root, 'public/scripts', file), 'utf8');
    const [openai, manager] = await Promise.all([read('openai.js'), read('preset-manager.js')]);
    const methods = [
        'getPresetList', 'getSelectedPresetName', 'getCompletionPresetByName',
        'readPresetExtensionField', 'writePresetExtensionField', 'savePreset', 'selectPreset',
    ].map(name => excerpt(manager, '    ' + (manager.includes('    async ' + name + '(') ? 'async ' : '')
        + name + '(', '\n    }'));
    const init = excerpt(openai, 'openai_setting_names = data.openai_setting_names;', 'openai_setting_names = settingNames;');
    const change = excerpt(openai, 'function onSettingsPresetChange()', '\n}');
    return runInNewContext(`(data => {
        let openai_setting_names, openai_settings, presetApplicationPromise;
        const options = [], writes = [], before = [], oai_settings = { preset_settings_openai: 'A' };
        let selected = 0, settingsSaves = 0;
        const document = { createElement: () => ({}) };
        const $ = selector => ({
            empty() {}, append(option) { options.push(option); }, filter() { return this; },
            prop() { return this; }, find() { return this; }, text() { return options[selected].text; },
            val(value) { if (selector === 'picker') selected = value; return this; },
            trigger(event) { if (selector === 'picker' && event === 'change') onSettingsPresetChange(); },
        });
        const getRequestHeaders = () => ({});
        const fetch = async (url, init) => {
            const body = JSON.parse(init.body);
            writes.push({ url, body });
            return { ok: true, json: async () => ({ name: body.name }) };
        };
        const ensurePlainObject = value => value;
        const lodash = { set: (obj, key, value) => { obj[key] = value; } };
        const settingsToUpdate = { temperature: ['#temp', 'temperature'], extensions: ['', 'extensions'] };
        const event_types = { OAI_PRESET_CHANGED_BEFORE: 'before' };
        const eventSource = { async emit(type, event) { if (type === 'before') before.push(event.preset); } };
        const getPresetApplicationPromise = () => presetApplicationPromise;
        const saveOpenAIPreset = () => {}, migrateChatCompletionSettings = () => {};
        const saveSettingsDebounced = () => settingsSaves++;
        ${init}
        ${change}
        return { apiId: 'openai', select: 'picker', writes, before, saves: () => settingsSaves,
            ${methods.join(',\n')} };
    })`, { structuredClone });
}

const roots = process.argv.slice(2);
assert.ok(roots.length, 'Usage: node scripts/check-native-preset-loading.mjs <SillyTavern root> [...]');
const preset = n => ({ temperature: n, prompts: [{ content: 'fixture-' + n }], extensions: { existing: n } });
for (const root of roots) {
    const create = await loadFixture(root);
    for (const full of [true, false]) {
        const api = create({
            openai_setting_names: ['A', 'B'],
            openai_settings: [preset(1), full ? preset(2) : { name: 'B' }].map(value => JSON.stringify(value)),
        });
        // An extension may edit B without ever selecting it.
        assert.equal(api.readPresetExtensionField({ name: 'B', path: '' }).existing, full ? 2 : undefined);
        await api.writePresetExtensionField({ name: 'B', path: 'added', value: true });
        assert.equal(api.writes.length, 1);
        const [{ url, body }] = api.writes;
        assert.equal(url, '/api/presets/save');
        assert.equal(body.name, 'B');
        assert.equal(body.preset.extensions.added, true);
        assert.equal(body.preset.extensions.existing, full ? 2 : undefined);
        assert.equal(body.preset.prompts?.[0].content, full ? 'fixture-2' : undefined);

        const switching = api.selectPreset('1');
        assert.equal(api.before[0].temperature, full ? 2 : undefined);
        await switching;
        await new Promise(setImmediate); // 1.15.0 does not await preset application.
        assert.equal(api.getPresetList().settings.temperature, full ? 2 : undefined);
        await api.selectPreset('0');
        await new Promise(setImmediate);
        assert.equal(api.getPresetList().settings.temperature, 1);
        assert.equal(api.saves(), 2);
        console.log(root, full ? 'full: fields preserved' : 'name-only: missing prompt and existing extension in save',
            'select returns promise:', Boolean(switching?.then));
    }
}
