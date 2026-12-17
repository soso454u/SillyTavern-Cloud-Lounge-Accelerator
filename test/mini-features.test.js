import test from 'node:test';
import assert from 'node:assert/strict';
import { MiniFeatures } from '../modules/mini-features.js';
import { normalizeSettings } from '../settings.js';
const keys=['regexCollections','transferTools','presetEntryActions','presetTokenPreview','secretKeyBatch','chatHistoryBatch','autoConnect','separatePresetConnection','modelListPreview'];
function fixture(){
 const events=[],modules={};
 for(const key of keys.filter(key=>key!=='regexCollections'))modules[key]={started:false,async start(){if(this.started)return;this.started=true;events.push(key+':start');await this.gate},stop(){this.started=false;events.push(key+':stop')}};
 const regexUiAdapter={started:false,collections:true,configure({regexCollections}){this.collections=regexCollections!==false},async start(){this.started=true},stop(){this.started=false}};
 return {events,modules,regexUiAdapter,features:new MiniFeatures({factories:Object.fromEntries(Object.entries({...modules,regexUiAdapter}).map(([key, module]) => [key, () => module]))})};
}
test('all mini features default on, preserve explicit off, and are independent of performance switches',()=>{
 const defaults=normalizeSettings({pageAcceleration:false,chatOptimization:false,interactionOptimization:false});
 for(const key of keys)assert.equal(defaults[key],true,key);
 const off=normalizeSettings(Object.fromEntries(keys.map(key=>[key,false])));for(const key of keys)assert.equal(off[key],false,key);
});
test('default startup enables tools even when all three performance switches are off',async()=>{
 const f=fixture();await f.features.apply(normalizeSettings({pageAcceleration:false,chatOptimization:false,interactionOptimization:false}));
 assert.ok(Object.values(f.modules).every(module=>module.started));assert.equal(f.regexUiAdapter.started,true);
});
test('optional export and completion sound stay unconstructed until opted in and stop independently', async () => {
    for (const key of ['exportOptimization', 'generationSound', 'emptyReplyRetry', 'chatGuard']) {
        const f = fixture(); let factories = 0, starts = 0, stops = 0;
        f.features.factories[key] = async () => {
            factories++;
            return { start() { starts++; }, stop() { stops++; } };
        };
        const settings = normalizeSettings({});
        await f.features.apply(settings);
        assert.equal(factories, 0);
        await f.features.apply({ ...settings, [key]: true });
        assert.equal(factories, 1); assert.equal(starts, 1);
        await f.features.apply(settings);
        assert.equal(stops, 1);
        assert.ok(Object.values(f.modules).every(module => module.started));
    }
});
test('turning one tool off leaves every other tool active',async()=>{
 const f=fixture(),settings=normalizeSettings({});await f.features.apply(settings);await f.features.apply({...settings,transferTools:false});
 assert.equal(f.modules.transferTools.started,false);assert.equal(f.modules.autoConnect.started,true);assert.equal(f.modules.secretKeyBatch.started,true);assert.equal(f.regexUiAdapter.collections,true);
});
test('classification off retains native regex operation adapter while chat optimization is on',async()=>{
 const f=fixture();await f.features.apply(normalizeSettings({regexCollections:false}));assert.equal(f.regexUiAdapter.collections,false);assert.equal(f.regexUiAdapter.started,true);
 await f.features.apply(normalizeSettings({regexCollections:false,chatOptimization:false}));assert.equal(f.regexUiAdapter.started,false);
});
test('preset wrappers restart in reverse stop order when an independent switch changes',async()=>{
 const f=fixture(),settings=normalizeSettings({});await f.features.apply(settings);f.events.length=0;
 await f.features.apply({...settings,presetEntryActions:false});
 assert.ok(f.events.indexOf('presetTokenPreview:stop')<f.events.indexOf('presetEntryActions:stop'));
 assert.equal(f.modules.presetTokenPreview.started,true);assert.equal(f.modules.presetEntryActions.started,false);
 await f.features.apply(settings);assert.equal(f.modules.presetEntryActions.started,true);assert.equal(f.modules.presetTokenPreview.started,true);
});
test('disable during pending imports prevents late startup and cleans up all tools',async()=>{
 const f=fixture();let release;f.modules.presetEntryActions.gate=new Promise(resolve=>release=resolve);
 const pending=f.features.apply(normalizeSettings({}));await new Promise(resolve=>setImmediate(resolve));f.features.stop();release();await pending;
 assert.ok(Object.values(f.modules).every(module=>!module.started));assert.equal(f.regexUiAdapter.started,false);
});
test('a newer off preference wins while the previous apply is pending',async()=>{
 const f=fixture();let release;f.modules.transferTools.gate=new Promise(resolve=>release=resolve);
 const settings=normalizeSettings({});const first=f.features.apply(settings);await new Promise(resolve=>setImmediate(resolve));const second=f.features.apply({...settings,transferTools:false});release();await Promise.all([first,second]);
 assert.equal(f.modules.transferTools.started,false);assert.equal(f.modules.autoConnect.started,true);
});

test('disabled tools are not constructed until enabled', async () => {
    const f = fixture();
    await f.features.apply(normalizeSettings({ transferTools: false }));
    assert.equal(Object.hasOwn(f.features.modules, 'transferTools'), false);
    await f.features.apply(normalizeSettings({ transferTools: true }));
    assert.equal(f.features.modules.transferTools, f.modules.transferTools);
});

test('stop during an asynchronous factory never starts or retains its late instance', async () => {
    let release, starts = 0;
    const f = fixture();
    f.features.factories = { delayed: () => new Promise(resolve => { release = resolve; }) };
    const pending = f.features.apply({});
    await new Promise(resolve => setImmediate(resolve));
    f.features.stop();
    release({ start() { starts++; }, stop() {} });
    await pending;
    assert.equal(starts, 0);
    assert.equal(f.features.modules.delayed, undefined);
});

test('closed regions skip imports and stop immediately; repeated openings reuse one instance', async () => {
    const f = fixture();
    let open = false, imports = 0;
    const regions = { configure() {}, stop() {}, allows: key => key !== 'chatHistoryBatch' || open };
    f.features.regions = regions;
    const factory = f.features.factories.chatHistoryBatch;
    f.features.factories.chatHistoryBatch = async () => { imports++; return factory(); };
    const settings = normalizeSettings({});
    await f.features.apply(settings);
    assert.equal(imports, 0);
    for (let index = 0; index < 20; index++) {
        open = true; await f.features.apply(settings);
        open = false; const closing = f.features.apply(settings);
        assert.equal(f.modules.chatHistoryBatch.started, false);
        await closing;
    }
    assert.equal(imports, 1);
});


test('new entry preferences preserve old switches and keep the wand opt-in', () => {
    const settings = normalizeSettings({ transferTools: false, characterManagement: false });
    assert.equal(settings.transferTools, false);
    assert.equal(settings.characterManagement, false);
    assert.equal(settings.worldBookManagement, true);
    assert.equal(settings.transferWandShortcut, false);
    assert.equal(normalizeSettings({ transferWandShortcut: true }).transferWandShortcut, true);
});

test('changing an entry preference configures the existing module without restarting it', async () => {
    const f = fixture(), configurations = [];
    f.modules.transferTools.configure = settings => configurations.push(settings.transferWandShortcut);
    const settings = normalizeSettings({});
    await f.features.apply(settings);
    await f.features.apply({ ...settings, transferWandShortcut: true });
    await f.features.apply(settings);
    assert.deepEqual(configurations, [false, true, false]);
    assert.equal(f.events.filter(event => event === 'transferTools:start').length, 1);
});

test('unrelated settings and region events schedule no starts or configuration; only the changed output configures', async () => {
    const f = fixture(); let scheduled = 0, configurations = 0;
    const settings = normalizeSettings({});
    f.modules.transferTools.configure = () => configurations++;
    await f.features.apply(settings, { scheduleStart(callback) { scheduled++; return callback(); } });
    const initial = scheduled;
    for (let i = 0; i < 20; i++) await f.features.apply({ ...settings, generationSoundVolume: i });
    assert.equal(scheduled, initial); assert.equal(configurations, 1);
    await f.features.apply({ ...settings, transferWandShortcut: true });
    assert.equal(scheduled, initial + 1); assert.equal(configurations, 2);
});

test('notification alone shares the sound factory; disabling one output keeps the same six listeners alive', async () => {
    const f = fixture(); let starts = 0, stops = 0, configured = 0;
    f.features.factories.generationSound = () => ({ start() { starts++; }, stop() { stops++; }, configure() { configured++; } });
    const settings = normalizeSettings({ generationNotification: true });
    await f.features.apply(settings);
    await f.features.apply({ ...settings, generationSound: true });
    await f.features.apply({ ...settings, generationSound: true, generationNotification: false });
    assert.equal(starts, 1); assert.equal(stops, 0); assert.equal(configured, 3);
    await f.features.apply(normalizeSettings({})); assert.equal(stops, 1);
});

test('regex adapter is constructed only when the native region opens and either regex feature is enabled', async () => {
    const f = fixture();
    let open = false, imports = 0;
    f.features.regions = { configure() {}, stop() {}, allows: key => key !== 'regexUiAdapter' || open };
    f.features.factories.regexUiAdapter = async () => { imports++; return f.regexUiAdapter; };
    const settings = normalizeSettings({ regexCollections: false });
    await f.features.apply(settings);
    assert.equal(imports, 0);
    open = true;
    await f.features.apply({ ...settings, chatOptimization: false });
    assert.equal(imports, 0);
    await f.features.apply(settings);
    assert.equal(imports, 1);
    assert.equal(f.regexUiAdapter.started, true);
    assert.equal(f.regexUiAdapter.collections, false);
});

test('failure containment covers factories, partial starts and sync/async cleanup', async () => {
    const events = [];
    const features = new MiniFeatures({ onError: key => events.push(key), factories: {
        broken() { throw new Error('import'); },
        partial: () => ({ start() { throw new Error('start'); }, stop() { events.push('unwind'); } }),
        live: () => ({ start() { events.push('started'); }, stop() { events.push('stopped'); } }),
        asyncError: () => ({ start() {}, async stop() { throw new Error('flush'); } }),
        syncError: () => ({ start() {}, stop() { throw new Error('cleanup'); } }),
    } });
    await features.apply({});
    await features.stop();
    assert.deepEqual(events, ['broken', 'unwind', 'partial', 'started', 'syncError', 'stopped', 'asyncError']);
    assert.equal(features.active.size, 0);
});

test('quick off/on waits for pending snapshot before restarting', async () => {
    let release, starts = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const f = new MiniFeatures({ factories: { chatGuard: () => ({ start() { starts++; }, stop: () => gate }) } });
    await f.apply({ chatGuard: true });
    const off = f.apply({ chatGuard: false });
    const on = f.apply({ chatGuard: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts, 1);
    release();
    await Promise.all([off, on]);
    assert.equal(starts, 2);
    await f.stop();
});
