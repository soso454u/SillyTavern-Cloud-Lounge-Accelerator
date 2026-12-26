import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let sequence = 0;
const dataUrl = source => `data:text/javascript,${encodeURIComponent(source)}`;
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, previous, { optionalChatApi = true } = {}) {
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
            export const saveSettingsDebounced = () => state.saves++;
            ${optionalChatApi ? `
                export const refreshSwipeButtons = () => {};
                export const scrollChatToBottom = () => {};
            ` : ''}
        `),
        '../../../extensions.js': stub(`export const extension_settings = {cloud_lounge_accelerator: globalThis.__claStartup.previous};`),
        './settings.js': new URL('../settings.js', import.meta.url).href,
        './client-core.js': stub(`export function mountPanelEntry() {
            const {state} = globalThis.__claStartup;
            return state.entry = { isConnected: true, remove() { this.isConnected = false; } };
        }`),
        './modules/chat-optimizer.js': stub(`
            const {state} = globalThis.__claStartup;
            export class ChatOptimizer {
                constructor(options) { state.chatOptions = options; }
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
        './modules/deferred-runtime.js': stub(`
            const {state} = globalThis.__claStartup;
            state.deferredLoads++;
            import {MiniFeatures} from '${new URL('../modules/mini-features.js', import.meta.url).href}';
            export function createDeferredRuntime() {
                const modules={
                    chatGuard:{start(){state.guardStarts=(state.guardStarts||0)+1;},stop(){return state.flush;}},
                    regexUiAdapter:{async start(){},stop(){},configure(){}},
                    presetEntryActions:{async start(){},stop(){}},presetTokenPreview:{async start(){},stop(){}},
                    chatHistoryBatch:{async start(){state.batchStarts++;await state.batchGate;},stop(){state.batchStops++;}},
                    secretKeyBatch:{async start(){state.secretStarts++;await state.secretGate;},stop(){state.secretStops++;}},
                    transferTools:{start(){state.transferStarts++;},stop(){state.transferStops++;}},
                    autoConnect:{async start(){state.autoStarts++;await state.autoGate;},stop(){state.autoStops++;}},
                };
                return {
                    ...modules,miniFeatures:new MiniFeatures({factories:Object.fromEntries(Object.entries(modules).map(([key,module])=>[key,()=>module]))}),
                    interactionOptimizer: {async start() { state.interactionStarts++; await state.interactionGate; }, stop() {}},
                    regexRefresh: {async start() { return true; }, stop() {}},
                    streamingRender: {start() {}, stop() {}},
                    cacheController: {
                        async startAfterLogin() { state.cacheStarts++; },
                        stop() {},
                    },
                    getResourceOptions() { return {}; },
                };
            }
            export class SettingsPanel {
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

test('missing optional chat helpers allow activation and deferred startup', async t => {
    const { plugin, state, events } = await fixture(t, oldSettings, { optionalChatApi: false });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.chatOptions.scrollToBottom, null);
    assert.equal(state.chatOptions.refreshSwipeButtons, null);
    assert.equal(state.chatStarts, 1);
    assert.equal(state.cacheStarts, 1);
    assert.equal(state.panels, 1);
    await plugin.onDisable();
    assert.equal(state.panels, 0);
});

test('activation avoids settings uploads and waits for a scheduled frame after APP_READY', async t => {
    const {plugin, state, events} = await fixture(t);
    plugin.onActivate();
    assert.ok(state.entry.isConnected);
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

test('the early panel is usable while optional initialization waits and removed on disable', async t => {
    const {plugin, state, events} = await fixture(t, oldSettings);
    let releaseInteraction;
    state.interactionGate = new Promise(resolve => { releaseInteraction = resolve; });
    plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.panels, 1);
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

test('disable awaits ChatGuard persistence before reactivation and duplicate cleanup shares the flush', async t => {
    const { plugin, state, events } = await fixture(t, { ...oldSettings, chatGuard: true });
    plugin.onActivate(); events.emit('ready'); await tick();
    let release, done = false;
    state.flush = new Promise(resolve => { release = resolve; });
    const first = plugin.onDisable().then(() => { done = true; });
    const second = plugin.onDelete();
    const next = plugin.onActivate();
    await tick();
    assert.equal(done, false);
    assert.equal(state.panels, 0);
    assert.equal(state.guardStarts, 1);
    release();
    await Promise.all([first, second, next]); await tick();
    assert.equal(state.guardStarts, 2);
    assert.equal(state.panels, 1);
});

test('extension updates do not repeat registration or force warmup in the old page', async t => {
    const { plugin, state, events } = await fixture(t, oldSettings);
    await plugin.onActivate();
    events.emit('ready');
    await tick();
    assert.equal(state.cacheStarts, 1);
    plugin.onUpdate();
    plugin.onUpdate();
    await tick();
    assert.equal(state.cacheStarts, 1);
    await plugin.onDisable();
});
