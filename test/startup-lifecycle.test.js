import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let sequence = 0;
const dataUrl = source => `data:text/javascript,${encodeURIComponent(source)}`;
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, previous) {
    const state = { saves: 0, chatStarts: 0, deferredLoads: 0, interactionStarts: 0, batchStarts: 0, batchStops: 0, secretStarts: 0, secretStops: 0, autoStarts: 0, autoStops: 0, transferStarts: 0, transferStops: 0, cacheStarts: 0, panels: 0 };
    const handlers = new Map();
    const events = {
        once(name, callback) { this.on(name, callback); },
        on(name, callback) { handlers.set(name, [...(handlers.get(name) || []), callback]); },
        emit(name) { for (const callback of handlers.get(name) || []) callback(); },
    };
    globalThis.__claStartup = { state, events, previous };
    const nonce = ++sequence;
    const stub = text => dataUrl(`${text}\n// fixture ${nonce}`);
    const replacements = {
        '../../../../script.js': stub(`
            const {state, events} = globalThis.__claStartup;
            export const chat = [];
            export const eventSource = events;
            export const event_types = {SETTINGS_LOADED: 'settings', APP_READY: 'ready'};
            export const getCurrentChatId = () => null;
            export const getRequestHeaders = () => ({});
            export const isGenerating = () => false;
            export const refreshSwipeButtons = () => {};
            export const saveSettingsDebounced = () => state.saves++;
            export const scrollChatToBottom = () => {};
        `),
        '../../../extensions.js': stub(`export const extension_settings = {cloud_lounge_accelerator: globalThis.__claStartup.previous};`),
        './settings.js': new URL('../settings.js', import.meta.url).href,
        './modules/chat-optimizer.js': stub(`
            const {state} = globalThis.__claStartup;
            export class ChatOptimizer {
                async start() { state.chatStarts++; await state.chatGate; }
                startCodeObservation() { state.codeObservationStarts = (state.codeObservationStarts || 0) + 1; }
                stop() {}
            }
        `),
        './modules/startup-optimizer.js': stub(`export class StartupOptimizer { start() {} stop() {} }`),
        './utils/scheduler.js': stub(`
            const {state} = globalThis.__claStartup;
            export class FrameScheduler {
                schedule(callback) { return Promise.resolve(state.frameGate).then(callback); }
                cancelAll() {}
                destroy() {}
            }
        `),
        './modules/tavern-helper-pagehide-guard.js': stub(`
            const {state} = globalThis.__claStartup;
            state.guardLoads = (state.guardLoads || 0) + 1;
            await state.guardGate;
            export class TavernHelperPagehideGuard {
                start() { state.guardStarts = (state.guardStarts || 0) + 1; return 'active'; }
                stop() { state.guardStops = (state.guardStops || 0) + 1; }
            }
        `),
        './modules/deferred-runtime.js': stub(`
            const {state} = globalThis.__claStartup;
            state.deferredLoads++;
            import {MiniFeatures} from '${new URL('../modules/mini-features.js', import.meta.url).href}';
            export function createDeferredRuntime() {
                const regexUiAdapter={async start(){},stop(){},setCollectionsEnabled(){}};
                const modules={
                    presetEntryActions:{async start(){},stop(){}},presetTokenPreview:{async start(){},stop(){}},
                    chatHistoryBatch:{async start(){state.batchStarts++;await state.batchGate;},stop(){state.batchStops++;}},
                    secretKeyBatch:{async start(){state.secretStarts++;await state.secretGate;},stop(){state.secretStops++;}},
                    transferTools:{start(){state.transferStarts++;},stop(){state.transferStops++;}},
                    autoConnect:{async start(){state.autoStarts++;await state.autoGate;},stop(){state.autoStops++;}},
                };
                return {
                    ...modules,regexUiAdapter,miniFeatures:new MiniFeatures({factories:Object.fromEntries(Object.entries(modules).map(([key,module])=>[key,()=>module])),regexUiAdapter}),
                    interactionOptimizer: {async start() { state.interactionStarts++; await state.interactionGate; }, stop() {}},
                    regexRefresh: {async start() { return true; }, stop() {}},
                    streamingRender: {start() {}, stop() {}},
                    cacheController: {async startAfterLogin() {state.cacheStarts++;}, stop() {}},
                    getResourceOptions() { return {}; },
                };
            }
            export class SettingsPanel {
                constructor(options) { state.changeSetting = options.onSettingChange; }
                mount() {state.panels++; return true;}
                refresh() {}
                remove() {state.panels--;}
            }
            export const copyDiagnosticText = () => {};
            export const repairAccelerator = () => {};
        `),
    };
    let source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    for (const [path, url] of Object.entries(replacements)) source = source.replaceAll(`'${path}'`, JSON.stringify(url));
    const plugin = await import(dataUrl(`${source}\n// fixture ${nonce}`));
    t.after(async () => { await plugin.onDisable(); delete globalThis.__claStartup; });
    return { plugin, state, events };
}

const oldSettings = {
    pageAcceleration: true, chatOptimization: true, interactionOptimization: true,
    regexCollections:true,transferTools:true,presetEntryActions:true,presetTokenPreview:true,secretKeyBatch:true,chatHistoryBatch:true,
    autoConnect: true, chatPageSize: 5, settingsVersion: '2.1.30',
};

test('pagehide guard stays unloaded by default and toggles without restarting other modules', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.guardLoads, undefined);
    const starts = () => [state.chatStarts, state.interactionStarts, state.cacheStarts,
        state.batchStarts, state.secretStarts, state.autoStarts, state.transferStarts, state.codeObservationStarts];
    const before = starts();
    await state.changeSetting('tavernHelperPagehideGuard', true);
    assert.equal(state.guardLoads, 1);
    assert.equal(state.guardStarts, 1);
    await state.changeSetting('tavernHelperPagehideGuard', false);
    assert.equal(state.guardStops, 1);
    await state.changeSetting('tavernHelperPagehideGuard', true);
    assert.equal(state.guardStarts, 2);
    assert.deepEqual(starts(), before);
    await plugin.onDisable();
    assert.equal(state.guardStops, 2);
});

test('pagehide guard enabled at startup waits for APP_READY and stops on disable', async t => {
    const {plugin, state, events} = await fixture(t, { ...oldSettings, tavernHelperPagehideGuard: true });
    plugin.onActivate();
    events.emit('settings');
    await tick();
    assert.equal(state.guardLoads, undefined);
    events.emit('ready');
    await tick();
    assert.equal(state.guardStarts, 1);
    assert.equal(state.panels, 1);
    await plugin.onDisable();
    assert.equal(state.guardStops, 1);
});

test('pagehide guard pending import cannot revive after disable', async t => {
    const {plugin, state, events} = await fixture(t, { ...oldSettings, tavernHelperPagehideGuard: true });
    let release;
    state.guardGate = new Promise(resolve => { release = resolve; });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.guardLoads, 1);
    await plugin.onDisable();
    release();
    await tick();
    assert.equal(state.guardStarts, undefined);
    assert.equal(state.cacheStarts, 0);
    assert.equal(state.panels, 0);
});

test('activation avoids settings uploads and waits for a scheduled frame after APP_READY', async t => {
    const {plugin, state, events} = await fixture(t);
    plugin.onActivate();
    assert.equal(state.saves, 0);
    assert.equal(state.chatStarts, 0);
    assert.equal(state.deferredLoads, 0);
    events.emit('settings');
    await tick();
    assert.equal(state.chatStarts, 1, 'chat limit must be prepared before native initial chat loading');
    assert.equal(state.deferredLoads, 0);
    assert.equal(state.interactionStarts, 0);
    assert.equal(state.batchStarts, 0);
    assert.equal(state.codeObservationStarts, undefined);
    assert.equal(state.saves, 0);
    let allowFrame;
    state.frameGate = new Promise(resolve => { allowFrame = resolve; });
    events.emit('ready');
    await tick();
    assert.equal(state.deferredLoads, 0);
    assert.equal(state.codeObservationStarts, undefined);
    allowFrame();
    await tick();
    assert.equal(state.codeObservationStarts, 1);
    assert.equal(state.deferredLoads, 1);
    assert.equal(state.cacheStarts, 1);
    assert.equal(state.panels, 1);
    assert.equal(state.batchStarts, 1);
    assert.equal(state.secretStarts, 1);
    assert.equal(state.saves, 0);
});

test('version-only upgrades do not request a full settings upload', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    plugin.onActivate();
    events.emit('settings');
    events.emit('ready');
    await tick();
    assert.equal(state.saves, 0);
});

test('overlapping settings and ready events share a pending chat start and optional initialization', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let releaseChat;
    let releaseInteraction;
    state.chatGate = new Promise(resolve => { releaseChat = resolve; });
    state.interactionGate = new Promise(resolve => { releaseInteraction = resolve; });
    plugin.onActivate();
    events.emit('settings');
    events.emit('ready');
    assert.equal(state.chatStarts, 1);
    releaseChat();
    await tick();
    assert.equal(state.deferredLoads, 1);
    assert.equal(state.interactionStarts, 1);
    releaseInteraction();
    await tick();
    assert.equal(state.cacheStarts, 1);
    plugin.onActivate();
    await tick();
    assert.equal(state.interactionStarts, 1);
    assert.equal(state.batchStarts, 1);
    assert.equal(state.cacheStarts, 1);
});

test('disable during early chat initialization prevents deferred downloads and UI revival', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let releaseChat;
    state.chatGate = new Promise(resolve => { releaseChat = resolve; });
    plugin.onActivate();
    events.emit('settings');
    events.emit('ready');
    await plugin.onDisable();
    releaseChat();
    await tick();
    assert.equal(state.deferredLoads, 0);
    assert.equal(state.cacheStarts, 0);
    assert.equal(state.panels, 0);
});

test('disable while optional initialization waits prevents cache and panel startup', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let releaseInteraction;
    state.interactionGate = new Promise(resolve => { releaseInteraction = resolve; });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    await plugin.onDisable();
    releaseInteraction();
    await tick();
    assert.equal(state.cacheStarts, 0);
    assert.equal(state.panels, 0);
    assert.equal(state.batchStarts, 0);
});

test('disable while batch actions initialize prevents cache startup and cleans up the batch adapter', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let release;
    state.batchGate = new Promise(resolve => { release = resolve; });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.batchStarts, 1);
    await plugin.onDisable();
    release();
    await tick();
    assert.ok(state.batchStops >= 1);
    assert.equal(state.cacheStarts, 0);
    assert.equal(state.panels, 0);
});

test('batch history actions follow their own mini-feature switch', async t => {
    const {plugin, state, events} = await fixture(t, { ...oldSettings, interactionOptimization: false, chatHistoryBatch:false,transferTools:false,secretKeyBatch:false });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.batchStarts, 0);
    assert.equal(state.secretStarts, 0);
    assert.equal(state.interactionStarts, 0);
    assert.equal(state.panels, 1);
});

test('entry dependency graph keeps optional UI and interaction modules off the activation path', async () => {
    const root = new URL('../', import.meta.url);
    const visited = new Set();
    let bytes = 0;
    async function visit(url) {
        if (!url.href.startsWith(root.href) || visited.has(url.href)) return;
        visited.add(url.href);
        const source = await readFile(url, 'utf8');
        bytes += Buffer.byteLength(source);
        for (const match of source.matchAll(/(?:import|export)\s+(?!\()[\s\S]*?\sfrom\s*['"]([^'"]+)['"]/g)) {
            if (match[1].startsWith('.')) await visit(new URL(match[1], url));
        }
    }
    await visit(new URL('../index.js', import.meta.url));
    assert.ok(visited.size <= 10, `activation graph grew to ${visited.size} modules`);
    assert.ok(bytes < 100000, `activation graph grew to ${bytes} bytes`);
    for (const url of visited) {
        assert.doesNotMatch(url, /deferred-runtime|interaction-|regex-|cache-controller|ui\/panel/);
    }
});


test('disable during secret batch initialization stops it and prevents cache/panel startup', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let release;
    state.secretGate = new Promise(resolve => { release = resolve; });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.secretStarts, 1);
    await plugin.onDisable();
    release();
    await tick();
    assert.ok(state.secretStops >= 1);
    assert.equal(state.cacheStarts, 0);
    assert.equal(state.panels, 0);
});


test('auto connect and transfer tools start only after APP_READY and follow their respective switches', async t => {
    const {plugin,state,events}=await fixture(t,{...oldSettings,autoConnect:false,transferTools:false,interactionOptimization:false});
    plugin.onActivate();events.emit('settings');await tick();
    assert.equal(state.autoStarts,0);assert.equal(state.transferStarts,0);
    events.emit('ready');await tick();
    assert.equal(state.autoStarts,0);assert.equal(state.transferStarts,0);
});

test('auto connect remains independent of interface optimization', async t => {
    const {plugin,state,events}=await fixture(t,{...oldSettings,interactionOptimization:false});
    plugin.onActivate();events.emit('ready');await tick();
    assert.equal(state.autoStarts,1);assert.equal(state.transferStarts,1);
});

test('disable during automatic connection imports prevents cache and panel revival', async t => {
    const {plugin,state,events}=await fixture(t,oldSettings);
    let release;state.autoGate=new Promise(resolve=>{release=resolve});
    plugin.onActivate();events.emit('ready');await tick();
    assert.equal(state.autoStarts,1);await plugin.onDisable();release();await tick();
    assert.ok(state.autoStops>=1);assert.equal(state.cacheStarts,0);assert.equal(state.panels,0);
});
