import test from 'node:test';
import assert from 'node:assert/strict';
import { SettingsPanel } from '../ui/panel.js';

test('reuses an already mounted settings panel instead of recreating it at APP_READY', () => {
    const panel = new SettingsPanel({});
    panel.root = { isConnected: true };
    assert.equal(panel.mount(), true);
});

test('coalesces overlapping panel refreshes and never updates a removed panel', async () => {
    let resolveStatus;
    let calls = 0;
    let updates = 0;
    const panel = new SettingsPanel({ getStatus: () => {
        calls += 1;
        return new Promise(resolve => { resolveStatus = resolve; });
    } });
    const root = { isConnected: true, dataset: {}, querySelector: () => null };
    panel.root = root;
    panel.performance = { update: () => { updates += 1; } };
    const first = panel.refresh();
    const second = panel.refresh();
    assert.equal(first, second);
    assert.equal(calls, 1);
    resolveStatus({ performance: {} });
    await first;
    assert.equal(updates, 1);
    const afterRemoval = panel.refresh();
    panel.root = null;
    resolveStatus({ performance: {} });
    await afterRemoval;
    assert.equal(updates, 1);
});

test('a collapsed panel waits until opening to read status', async () => {
    let calls = 0;
    const panel = new SettingsPanel({ getStatus: async () => { calls++; return {}; } });
    panel.root = { isConnected: true, dataset: {}, querySelector: () => null };
    panel.drawerIcon = { classList: { contains: name => name === 'down' } };

    await panel.refresh();
    assert.equal(calls, 0);
    await panel.refresh({ opening: true });
    assert.equal(calls, 1);
});

test('every mini switch has one compatible boolean setting', async () => {
    const { MINI_SETTINGS } = await import('../ui/mini-settings.js');
    const { DEFAULT_SETTINGS, normalizeSettings } = await import('../settings.js');
    const keys = MINI_SETTINGS.map(([key]) => key);
    assert.equal(new Set(keys).size, keys.length);
    for (const key of keys) {
        assert.equal(typeof DEFAULT_SETTINGS[key], 'boolean', key);
        for (const value of [true, false]) assert.equal(normalizeSettings({ [key]: value })[key], value, key);
    }
});

test('late popup imports cannot reopen removed settings or close a newer popup', async () => {
    const panel = new SettingsPanel({});
    let release, shown = 0, closed = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const late = panel.openPopup(async scope => {
        await gate;
        await scope.show({ show() { shown++; } });
    });
    panel.remove();
    let finish;
    const current = panel.openPopup(scope => scope.show({
        show() { shown++; return new Promise(resolve => { finish = resolve; }); },
        complete() { closed++; finish(); },
    }));
    release();
    await late;
    assert.equal(shown, 1);
    assert.equal(closed, 0);
    panel.remove();
    await current;
    assert.equal(closed, 1);
});
