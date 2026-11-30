import test from 'node:test';
import assert from 'node:assert/strict';
import { PresetPanelAdapter } from '../adapters/preset-panel.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
    const listeners = new Set(), observations = [];
    let notify, disconnected = 0, hiddenReleases = 0;
    const body = { dataset: {}, parentElement: null };
    const drawer = { parentElement: body, style: {}, classList: { contains: key => key === 'closedDrawer' && drawer.closed }, closed: true };
    const container = { isConnected: true, parentElement: drawer, closest: () => drawer };
    const documentRef = { body, defaultView: { MutationObserver: class {
        constructor(callback) { notify = callback; }
        observe(node, options) { observations.push([node, options]); }
        disconnect() { disconnected++; }
    } }, addEventListener: (_type, fn) => listeners.add(fn), removeEventListener: (_type, fn) => listeners.delete(fn) };
    const work = { waits: 0, dryRuns: 0, headers: 0, lists: 0, drags: 0, latest: null };
    const manager = { containerElement: container, serviceSettings: { prompts: ['initial'] },
        async renderPromptManager() { work.headers++; },
        async renderPromptManagerListItems() { work.lists++; work.latest = this.serviceSettings.prompts; },
        makeDraggable() { work.drags++; },
        render(afterTryGenerate = true) {
            work.waits++;
            void Promise.resolve().then(async () => {
                if (afterTryGenerate === true) work.dryRuns++;
                await this.renderPromptManager();
                await this.renderPromptManagerListItems();
                this.makeDraggable();
            });
        },
    };
    const originals = Object.fromEntries(['render', 'renderPromptManager', 'renderPromptManagerListItems', 'makeDraggable'].map(key => [key, manager[key]]));
    const adapter = new PresetPanelAdapter({ manager, documentRef, onHidden: () => hiddenReleases++ });
    adapter.start();
    return { manager, adapter, drawer, container, body, documentRef, work, originals, observations, listeners,
        notify: () => notify(), get disconnected() { return disconnected; }, get releases() { return hiddenReleases; } };
}

test('closed native drawers coalesce live renders without waits or retaining prior prompt arrays', async () => {
    const f = fixture();
    for (let cycle = 0; cycle < 100; cycle++) {
        f.manager.serviceSettings = { prompts: [cycle] };
        f.manager.render(false);
        f.notify();
    }
    await tick();
    assert.equal(f.work.waits, 0);
    assert.equal(f.work.lists, 0);
    assert.equal(f.releases, 1);
    f.drawer.closed = false;
    f.notify(); f.notify();
    await tick();
    assert.deepEqual(f.work, { waits: 1, dryRuns: 0, headers: 1, lists: 1, drags: 1, latest: [99] });
    assert.equal(f.adapter.dirty, false);
    f.adapter.stop();
});

test('native dry runs and token/context work remain intact while only hidden DOM work is skipped', async () => {
    const f = fixture();
    f.manager.render(); f.manager.render(true);
    await tick();
    assert.equal(f.work.dryRuns, 2);
    assert.equal(f.work.waits, 2);
    assert.equal(f.work.headers, 0);
    assert.equal(f.work.drags, 0);
    f.drawer.closed = false;
    f.notify(); await tick();
    assert.equal(f.work.dryRuns, 2);
    assert.equal(f.work.lists, 1);
    f.adapter.stop();
});

test('live renders wait for the native generation marker without adding timers or polling', async () => {
    const f = fixture(); f.drawer.closed = false; f.body.dataset.generating = 'true';
    for (let i = 0; i < 50; i++) f.manager.render(false);
    f.notify(); await tick();
    assert.equal(f.work.waits, 0);
    delete f.body.dataset.generating;
    f.notify(); await tick();
    assert.equal(f.work.waits, 1);
    assert.equal(f.work.lists, 1);
    assert.equal(f.observations.length, 3);
    assert.ok(f.observations.every(([, options]) => !options.subtree && !options.childList));
    f.adapter.stop();
    assert.equal(f.disconnected, 1);
    assert.equal(f.listeners.size, 0);
    for (const [key, original] of Object.entries(f.originals)) assert.equal(f.manager[key], original);
});

test('disable cancels the queued plugin replay and restores native ownership once', async () => {
    const f = fixture(); f.manager.render(false); f.drawer.closed = false; f.notify();
    f.adapter.stop();
    await tick();
    assert.equal(f.work.waits, 1);
    assert.equal(f.work.lists, 1);
    assert.equal(f.adapter.queued, false);
    assert.equal(f.adapter.dirty, false);
});

test('unknown containers and later third-party wrappers retain native behavior', async () => {
    const f = fixture(); f.adapter.stop();
    f.container.closest = () => null;
    f.adapter.start(); f.manager.render(false); await tick();
    assert.equal(f.work.lists, 1);
    assert.equal(f.adapter.started, false);
    f.container.closest = () => f.drawer;
    f.adapter.start();
    const saved = f.manager.render;
    const thirdParty = function (...args) { return saved.apply(this, args); };
    f.manager.render = thirdParty;
    f.adapter.stop();
    assert.equal(f.manager.render, thirdParty);
    f.manager.render(false); await tick();
    assert.equal(f.work.lists, 2);
});

test('unchanged drawer/tab switches never dirty or replay the native list', async () => {
    const f = fixture();
    for (let i = 0; i < 10; i++) {
        f.drawer.closed = false; f.notify(); await tick();
        f.documentRef.hidden = true; f.notify(); await tick();
        f.documentRef.hidden = false; f.notify(); await tick();
        f.drawer.closed = true; f.notify(); await tick();
    }
    assert.equal(f.work.lists, 0);
    assert.equal(f.work.waits, 0);
    assert.equal(f.adapter.dirty, false);
    assert.equal(f.releases, 21, 'one stop per hidden transition, including initial hidden state');
    f.adapter.stop();
});

test('a cancelled visibility replay can resume once on the next visible transition', async () => {
    const f = fixture();
    f.manager.render(false);
    f.drawer.closed = false; f.notify();
    f.documentRef.hidden = true; f.notify();
    await tick(); assert.equal(f.work.lists, 0);
    f.documentRef.hidden = false; f.notify(); f.notify();
    await tick(); assert.equal(f.work.lists, 1);
    f.adapter.stop();
});
