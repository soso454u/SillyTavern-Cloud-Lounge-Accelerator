import test from 'node:test';
import assert from 'node:assert/strict';
import { PresetLayoutCache } from '../modules/preset-folder-model.js';
import { PresetNameFit } from '../modules/preset-name-fit.js';
import { PresetRowIndex } from '../modules/preset-row-index.js';
import { hookPresetMethod } from '../modules/preset-method-hooks.js';
import { withPresetHandleBatch } from '../modules/preset-sortable-setup.js';

test('layout cache detects in-place names/order/metadata, while replacing equal arrays reuses layout', () => {
    const cache = new PresetLayoutCache();
    const entries = [{ identifier:'a',name:'↓Test↓',content:'large text' },{ identifier:'b',name:'body' },{identifier:'c',name:'↑Test↑'}];
    const meta = { manual:[],names:{},hidden:[],showMarkers:false };
    const first = cache.get(entries,meta,'A');
    assert.equal(cache.get(structuredClone(entries),structuredClone(meta),'A'),first);
    assert.equal(first[0].children[0].entry.content,undefined, 'layout retains no prompt body or original object');
    entries[1].name = 'renamed';
    const renamed = cache.get(entries,meta,'A'); assert.notEqual(renamed,first);
    entries.reverse(); const reordered = cache.get(entries,meta,'A'); assert.notEqual(reordered,renamed);
    meta.manual.push({ start:'a',end:'c',name:'manual' }); const manual = cache.get(entries,meta,'A'); assert.notEqual(manual,reordered);
    meta.manual[0].name = 'changed'; const name = cache.get(entries,meta,'A'); assert.notEqual(name,manual);
    meta.showMarkers=true; assert.equal(cache.get(entries,meta,'A'),name, 'marker visibility does not recompute section boundaries');
    meta.fitNames=true; assert.equal(cache.get(entries,meta,'A'),name, 'font size is not part of section recognition');
    meta.automaticSubgroups=true; assert.notEqual(cache.get(entries,meta,'A'),name);
    const old=cache.layout;assert.notEqual(cache.get(entries,meta,'B'),old);
    cache.clear();assert.equal(cache.layout,null);assert.equal(cache.key,null);
});

test('switching back reuses only validated structure, with two slots and no bodies', () => {
    const cache = new PresetLayoutCache();
    const meta = { manual: [], autoContinue: true };
    const entries = ['↓Group↓', 'entry', '↑Group↑', 'tail'].map((name, i) =>
        ({ identifier: String(i), name, content: 'private text', extensions: { value: 'private field' } }));
    const a = cache.get(entries, meta, 'A');
    const b = cache.get(entries, meta, 'B');
    assert.notEqual(a, b);
    const edited = structuredClone(entries);
    edited[1].content = 'updated text';
    assert.equal(cache.get(edited, meta, 'A'), a);
    assert.equal(cache.get(entries, meta, 'B'), b);
    edited[3].content = ' ';
    const updated = cache.get(edited, meta, 'A');
    assert.notEqual(updated, a);
    assert.deepEqual(updated[0].attachedIds, []);
    assert.doesNotMatch(JSON.stringify(cache), /private|updated text/);
    cache.get(entries, meta, 'C');
    assert.notEqual(cache.get(entries, meta, 'B'), b);
    cache.clear();
    assert.equal(cache.previous, null);
});

test('layout cache tracks body presence and native marker flags without retaining body text', () => {
    const cache = new PresetLayoutCache(), meta = { manual: [], names: {}, hidden: [], autoContinue: true };
    const entries = [{ identifier: 'a', name: '↓A↓' }, { identifier: 'b', name: 'body', content: 'body' }, { identifier: 'c', name: '↑A↑' }, { identifier: 'd', name: 'trailing', content: 'first text' }];
    const first = cache.get(entries, meta, 'A');
    assert.deepEqual(first[0].attachedIds, ['d']);
    entries[3].content = 'different text'; assert.equal(cache.get(entries, meta, 'A'), first);
    entries[3].content = ' \n'; const empty = cache.get(entries, meta, 'A');
    assert.notEqual(empty, first); assert.deepEqual(empty[0].attachedIds, []);
    entries[3].content = 'body'; entries[3].marker = true;
    const marked = cache.get(entries, meta, 'A'); assert.deepEqual(marked[0].attachedIds, []);
    assert.ok(!JSON.stringify(cache.layout).includes('different text'));
});

test('row index shares lookups and releases rows on replacement/close without observers', () => {
    let queries=0;
    const list={isConnected:true,childElementCount:2,querySelectorAll(){queries++;return this.children}};
    list.children=['a','b'].map(id=>({parentElement:list,dataset:{pmIdentifier:id}}));
    const index=new PresetRowIndex(); const first=index.get(list);
    for(let i=0;i<20;i++)assert.equal(index.get(list),first);
    assert.equal(queries,1);
    list.childElementCount++; index.accept(); assert.equal(index.get(list),first,'folder insertion keeps row index');
    for(const row of list.children)row.parentElement=null;
    list.children=['a','b'].map(id=>({parentElement:list,dataset:{pmIdentifier:id}}));
    assert.notEqual(index.get(list),first);assert.equal(queries,2);
    list.isConnected=false;index.get(list);assert.equal(index.list,null);assert.equal(index.rows,null);
});

test('shared native hooks survive out-of-order consumer restart without adding wrapper layers', async () => {
    const calls=[];const native=async value=>{calls.push('native');return value};const manager={render:native};
    const releaseToken=hookPresetMethod(manager,'render',async(next,args)=>{const value=await next(...args);calls.push('token');return value});
    const wrapper=manager.render;
    for(let i=0;i<50;i++){
        const release=hookPresetMethod(manager,'render',async(next,args)=>{const value=await next(...args);calls.push('actions');return value});
        assert.equal(manager.render,wrapper);assert.equal(await manager.render(i),i);release();assert.equal(manager.render,wrapper);
    }
    assert.equal(calls.filter(x=>x==='native').length,50);assert.equal(calls.filter(x=>x==='actions').length,50);
    releaseToken();assert.equal(manager.render,native);
    const release=hookPresetMethod(manager,'render',(next,args)=>next(...args));const saved=manager.render;
    const foreign=function(...args){return saved.apply(this,args)};manager.render=foreign;release();assert.equal(manager.render,foreign);
    assert.equal(await manager.render(123),123);
});

test('batched handle setup uses native class helpers once and always restores the temporary prototype', () => {
    const list={contains(node){for(let current=node;current;current=current.parentElement)if(current===list)return true;return false}},other={};const native=function(){this.fallback=true};
    const prototype={version:'1.13.2',_setHandleClassName:native,_addClass(){},_removeClass(){}};
    const jquery=elements=>{const array=[...elements];return {...Object.fromEntries(array.map((item,i)=>[i,item])),length:array.length,get:()=>array,filter(fn){return jquery(array.filter((node,i)=>fn.call(node,i,node)))}}};jquery.ui={sortable:{prototype}};
    let adds=0,removes=0;
    const handles=Array.from({length:1200},()=>{const classes=new Set();return {parentElement:{parentElement:list},classes,classList:{contains:key=>classes.has(key)}}});
    const instance={options:{handle:'.drag-handle'},classesElementLookup:{},element:{0:list,find:selector=>jquery(selector==='.ui-sortable-handle'?handles.filter(n=>n.classes.has('ui-sortable-handle')):handles)},
        _addClass(collection,key){adds++;assert.equal(collection.length,1200);assert.equal(key,'ui-sortable-handle');for(const node of collection.get())node.classes.add(key);this.classesElementLookup[key]=collection},_removeClass(){removes++}};
    instance.items=handles.map(handle=>({instance,item:{0:handle.parentElement}}));
    withPresetHandleBatch(list,()=>{prototype._setHandleClassName.call(instance);prototype._setHandleClassName.call(instance);const foreign={element:{0:other}};prototype._setHandleClassName.call(foreign);assert.equal(foreign.fallback,true)},jquery);
    assert.equal(adds,1);assert.equal(removes,1);assert.equal(prototype._setHandleClassName,native);
    assert.throws(()=>withPresetHandleBatch(list,()=>{throw Error('init failed')},jquery));assert.equal(prototype._setHandleClassName,native);
    assert.equal(withPresetHandleBatch(list,()=>42,null),42,'unknown native implementations stay untouched');
});


test('name fitting measures intersecting names only, skips unchanged geometry and releases observers/frames', () => {
    const frames = new Map(), observers = []; let serial = 0, reads = 0, styleReads = 0;
    class Observer {
        constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
        observe(node) { this.targets.add(node); }
        disconnect() { this.targets.clear(); }
    }
    const win = { IntersectionObserver: Observer, ResizeObserver: Observer,
        requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; }, cancelAnimationFrame(id) { frames.delete(id); },
        getComputedStyle() { styleReads++; return { fontSize: '16px' }; } };
    const fonts = { addEventListener() {}, removeEventListener() {} }, list = { ownerDocument: { defaultView: win, fonts }, contains: () => true };
    const makeRow = () => {
        const props = new Map();
        const text = { isConnected: true, textContent: 'long name', hasAttribute: () => false, removeAttribute() {},
            style: { get length() { return props.size; }, getPropertyValue: key => props.get(key) || '', getPropertyPriority: key => props.has(key) ? 'important' : '', setProperty: (key,value) => props.set(key,value), removeProperty: key => props.delete(key) },
            get clientWidth() { reads++; return 100; }, get scrollWidth() { reads++; return props.size ? 99 : 200; } };
        return { isConnected: true, style: {}, hasAttribute: () => false, classList: { contains: () => false }, querySelector: () => text, text };
    };
    const rows = new Map(Array.from({ length: 1200 }, (_, i) => [String(i), makeRow()]));
    const fitting = new PresetNameFit(list, () => rows);
    const flush = () => { const pending = [...frames.values()]; frames.clear(); for (const fn of pending) fn(); };
    fitting.request(); assert.equal(frames.size, 0); assert.equal(reads, 0);
    const row = rows.get('10');
    observers[0].callback([{ target: row, isIntersecting: true }]); flush();
    assert.equal(styleReads, 1); assert.equal(reads, 3); assert.equal(fitting.saved.size, 1);
    fitting.request(); flush(); assert.equal(reads, 3, 'unchanged row needs no geometry reads');
    observers[1].callback([{ contentRect: { width: 350 } }]); flush(); assert.equal(styleReads, 2);
    fitting.request([row]); fitting.destroy();
    assert.equal(frames.size, 0); assert.equal(observers.every(o => o.targets.size === 0), true);
    assert.equal(row.text.style.length, 0); assert.equal(fitting.rows, null); assert.equal(fitting.saved.size, 0);
});


test('same-list handle replacement rebinds surviving native cleanup listeners without an old batch closure', () => {
    const list = {}, stale = {}, live = { parentElement: list }, calls = [];
    list.contains = node => node === live;
    const collection = nodes => ({ length: nodes.length, get: () => nodes,
        filter(fn) { return collection(nodes.filter((node,i) => fn.call(node,i,node))); } });
    const old = collection([stale, live]);
    const prototype = { version: '1.13.2', _setHandleClassName() {}, _addClass() {}, _removeClass() {} };
    const jquery = collection; jquery.ui = { sortable: { prototype } };
    const instance = { element: { 0: list, find: () => collection([]) }, options: { handle: null },
        classesElementLookup: { 'ui-sortable-handle': old }, items: [],
        _removeClass(nodes) { calls.push(['removeClass', nodes.get()]); }, _off(nodes, type) { calls.push(['off', nodes.get(), type]); },
        _on(nodes, handlers) { calls.push(['on', nodes.get(), handlers.remove]); }, _addClass() {} };
    withPresetHandleBatch(list, () => prototype._setHandleClassName.call(instance), jquery);
    assert.deepEqual(calls.slice(0,4), [['removeClass',[stale]],['off',[stale],undefined],['off',[live],'remove'],['on',[live],'_untrackClassesElement']]);
});


test('native positions are deferred only during safe setup and restored before native dragging', () => {
    const list = {}, foreign = {}; let measurements = 0;
    const native = function () { measurements++; return this; };
    const prototype = { version: '1.13.2', _setHandleClassName() {}, _addClass() {}, _removeClass() {}, _mouseStart() {}, refreshPositions: native };
    const jquery = { ui: { sortable: { prototype } } };
    const instance = { element: { 0: list }, options: {}, dragging: false };
    withPresetHandleBatch(list, () => {
        assert.equal(prototype.refreshPositions.call(instance), instance); assert.equal(measurements, 0);
        prototype.refreshPositions.call({ element: { 0: foreign }, options: {} });
        instance.dragging = true; prototype.refreshPositions.call(instance); instance.dragging = false;
        instance.options.connectWith = '.other'; prototype.refreshPositions.call(instance); delete instance.options.connectWith;
    }, jquery, { deferPositions: true });
    assert.equal(measurements, 3); assert.equal(prototype.refreshPositions, native);
    prototype.refreshPositions.call(instance); assert.equal(measurements, 4, 'drag start uses normal native measurements');
    assert.throws(() => withPresetHandleBatch(list, () => { throw Error('setup'); }, jquery, { deferPositions: true }));
    assert.equal(prototype.refreshPositions, native);
});

test('layout hits reuse the primitive row snapshot without serializing the row list', t => {
    const rows = Array.from({ length: 1200 }, (_, i) => ({ identifier: 'row-' + i, name: 'fixture-' + i, content: 'private body' }));
    const cache = new PresetLayoutCache();
    const layout = cache.get(rows, {}, 'fixture');
    const previous = cache.rows;
    const stringify = JSON.stringify;
    let serialized = 0;
    t.mock.method(JSON, 'stringify', (...args) => {
        const result = stringify(...args);
        serialized += result.length;
        return result;
    });
    const hit = cache.get(rows, {}, 'fixture');
    assert.equal(hit, layout);
    assert.equal(cache.rows, previous);
    assert.ok(serialized < 100, 'only the small metadata key is serialized');
    cache.clear();
    assert.equal(cache.rows, null);
});
