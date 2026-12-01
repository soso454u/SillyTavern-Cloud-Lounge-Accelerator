import test from 'node:test';
import assert from 'node:assert/strict';
import { PresetLayoutCache } from '../modules/preset-folder-model.js';
import { PresetRowIndex } from '../modules/preset-row-index.js';
import { hookPresetMethod } from '../modules/preset-method-hooks.js';
import { withPresetHandleBatch } from '../modules/preset-sortable-setup.js';

test('one-preset layout cache detects in-place names/order/metadata, while replacing equal arrays reuses layout', () => {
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
