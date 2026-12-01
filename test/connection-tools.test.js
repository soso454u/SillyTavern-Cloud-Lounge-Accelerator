import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelListPreview, PresetConnectionSeparation } from '../modules/connection-tools.js';

test('preset separation uses the native preference, restores ownership, and never changes a preset or secret', async () => {
    const settings = { bind_preset_to_connection: true, prompts: [{ content: 'unchanged' }], custom_url: 'https://example.invalid' };
    const original = structuredClone(settings);
    let saves = 0;
    const control = { checked: true, dispatchEvent(event) {
        assert.equal(event.type, 'input'); settings.bind_preset_to_connection = this.checked; saves++;
    } };
    const documentRef = { getElementById: () => control, defaultView: { Event } };
    const feature = new PresetConnectionSeparation({ documentRef, loadApi: async () => ({ oai_settings: settings }) });
    await feature.start(); await feature.start();
    assert.equal(settings.bind_preset_to_connection, false);
    assert.deepEqual(settings.prompts, original.prompts);
    assert.equal(settings.custom_url, original.custom_url);
    assert.equal(saves, 1);
    feature.stop(); feature.stop();
    assert.deepEqual(settings, original);
    assert.equal(saves, 2);
});

test('stop during native preference loading never changes the checkbox or settings', async () => {
    let release;
    const feature = new PresetConnectionSeparation({ documentRef: { getElementById: () => assert.fail('stopped import') }, loadApi: () => new Promise(resolve => { release = resolve; }) });
    const starting = feature.start(); feature.stop(); release({ oai_settings: {} }); await starting;
    assert.equal(feature.started, false);
});

test('model snapshots expire and have both entry and UTF-8 byte limits', () => {
    let now = 0;
    const feature = new ModelListPreview({ now: () => now });
    const options = [{ value: 'model', text: 'model' }];
    for (let index = 0; index < 10; index++) feature.remember(String(index), options);
    assert.deepEqual([...feature.cache.keys()], ['6', '7', '8', '9']);
    const large = Array.from({ length: 90 }, (_, index) => ({ value: 'id' + index, text: '模'.repeat(500) }));
    feature.remember('oversize', large);
    assert.equal(feature.cache.has('oversize'), false);
    const medium = Array.from({ length: 40 }, (_, index) => ({ value: 'id' + index, text: '模'.repeat(500) }));
    for (const key of ['one', 'two', 'three']) feature.remember(key, medium);
    assert.ok([...feature.cache.values()].reduce((total, entry) => total + entry.bytes, 0) <= 128 * 1024);
    now = 300001; feature.prune(); assert.equal(feature.cache.size, 0);
});
