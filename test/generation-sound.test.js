import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationSound } from '../modules/generation-sound.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../settings.js';

function fixture(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const handlers = new Map(), frames = new Map(); let frameId=0, mutations, plays=0, generating=false, chatId='a', processor=null;
    const visibility = new Map();
    const root={isConnected:true}, eventTypes=Object.fromEntries(['GENERATION_STARTED','GENERATION_ENDED','GENERATION_STOPPED','CHARACTER_MESSAGE_RENDERED','CHAT_CHANGED','GROUP_WRAPPER_FINISHED'].map(name=>[name,name]));
    const eventSource={on(key,fn){const list=handlers.get(key)??[];list.push(fn);handlers.set(key,list);},removeListener(key,fn){handlers.set(key,(handlers.get(key)??[]).filter(item=>item!==fn));}};
    const w={document:{hidden:false,querySelector:()=>root,addEventListener:(key, fn)=>visibility.set(key,fn),removeEventListener:key=>visibility.delete(key)},setTimeout:(...args)=>setTimeout(...args),clearTimeout:(id)=>clearTimeout(id),
        requestAnimationFrame(callback){const id=++frameId;frames.set(id,callback);return id;},cancelAnimationFrame(id){frames.delete(id);},
        MutationObserver:class{constructor(callback){mutations=callback;}observe(){}disconnect(){mutations=null;}}};
    const sound=new GenerationSound({eventSource,eventTypes,chat:[{mes:'new reply'}],getCurrentChatId:()=>chatId,isGenerating:()=>generating,getStreamingProcessor:()=>processor,windowRef:w});
    sound.play=()=>{plays++;return true;};
    const emit=(key,...args)=>{for(const fn of [...(handlers.get(key)??[])])fn(...args);};
    const paint=()=>{const callbacks=[...frames.values()];frames.clear();for(const callback of callbacks)callback();};
    t.after(()=>sound.stop());
    return {sound,w,root,handlers,emit,paint,frames,visibility,get plays(){return plays;},mutate(){mutations?.();},set generating(value){generating=value;},set chatId(value){chatId=value;},set processor(value){processor=value;}};
}

test('completion sound defaults off and requires an explicit boolean',()=>{
    assert.equal(DEFAULT_SETTINGS.generationSound,false);
    for(const value of [undefined,1,'true',false])assert.equal(normalizeSettings({generationSound:value}).generationSound,false);
    assert.equal(normalizeSettings({generationSound:true}).generationSound,true);
    assert.equal(DEFAULT_SETTINGS.generationSoundPreset,'soft');
    for(const preset of ['soft','bell','short','chime'])assert.equal(normalizeSettings({generationSoundPreset:preset}).generationSoundPreset,preset);
    for(const value of [undefined,'unknown','__proto__',true])assert.equal(normalizeSettings({generationSoundPreset:value}).generationSoundPreset,'soft');
});

test('changing the selected tone reuses the live controller without altering its listeners or session',t=>{
    const f=fixture(t);f.sound.start();f.emit('GENERATION_STARTED','normal',{},false);
    const session=f.sound.session, bindings=f.sound.bindings.length;
    for(const preset of ['bell','short','chime','soft']){
        f.sound.configure(normalizeSettings({generationSoundPreset:preset}));
        assert.equal(f.sound.preset,preset);assert.equal(f.sound.session,session);assert.equal(f.sound.bindings.length,bindings);
    }
    f.sound.configure({generationSoundPreset:'__proto__'});assert.equal(f.sound.preset,'soft');
});

test('streaming/nonstreaming event orders both wait for final render, DOM quiet and two paints, then notify once',t=>{
    const f=fixture(t);f.sound.start();f.sound.start();
    assert.ok([...f.handlers.values()].every(list=>list.length===1));
    for(const order of [['GENERATION_ENDED','CHARACTER_MESSAGE_RENDERED'],['CHARACTER_MESSAGE_RENDERED','GENERATION_ENDED']]){
        f.emit('GENERATION_STARTED','normal',{},false);
        const before=f.plays;
        for(const event of order)f.emit(event,0,'normal');
        t.mock.timers.tick(200);f.mutate();t.mock.timers.tick(300);
        assert.equal(f.plays,before);assert.equal(f.frames.size,0);
        t.mock.timers.tick(50);f.paint();assert.equal(f.plays,before);f.paint();assert.equal(f.plays,before+1);
        f.emit('GENERATION_ENDED');f.emit('CHARACTER_MESSAGE_RENDERED',0,'normal');t.mock.timers.tick(1000);f.paint();f.paint();
        assert.equal(f.plays,before+1);
    }
});

test('stops, stream failures, chat changes, detached messages and disable are silent and cancel pending work',t=>{
    const f=fixture(t);f.sound.start();
    for(const reason of ['GENERATION_STOPPED','CHAT_CHANGED','failure','detach','disable']){
        f.root.isConnected=true;f.processor=null;f.sound.start();
        f.emit('GENERATION_STARTED','normal',{},false);f.emit('CHARACTER_MESSAGE_RENDERED',0,'normal');
        if(reason==='failure')f.processor={isStopped:true};
        f.emit('GENERATION_ENDED');
        if(reason==='GENERATION_STOPPED'||reason==='CHAT_CHANGED')f.emit(reason);
        if(reason==='detach')f.root.isConnected=false;
        if(reason==='disable')f.sound.stop();
        t.mock.timers.tick(1000);f.paint();f.paint();assert.equal(f.plays,0);
    }
});

test('quiet generation, dry runs, first messages and incomplete generations never notify',t=>{
    const f=fixture(t);f.sound.start();
    for(const [type,dryRun]of [['quiet',false],['impersonate',false],['normal',true]]){
        f.emit('GENERATION_STARTED',type,{},dryRun);f.emit('CHARACTER_MESSAGE_RENDERED',0,type);f.emit('GENERATION_ENDED');
        t.mock.timers.tick(500);f.paint();f.paint();assert.equal(f.plays,0);
    }
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('CHARACTER_MESSAGE_RENDERED',0,'first_message');f.emit('GENERATION_ENDED');
    t.mock.timers.tick(500);f.paint();f.paint();assert.equal(f.plays,0);
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('GENERATION_ENDED');
    t.mock.timers.tick(500);f.paint();f.paint();assert.equal(f.plays,0);
});

test('group generation waits for group unlock; changing chat identity cancels a pending completion',t=>{
    const f=fixture(t);f.sound.start();f.generating=true;
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('CHARACTER_MESSAGE_RENDERED',0,'normal');f.emit('GENERATION_ENDED');
    t.mock.timers.tick(500);f.paint();f.paint();assert.equal(f.plays,0);
    f.generating=false;f.emit('GROUP_WRAPPER_FINISHED');t.mock.timers.tick(350);f.paint();f.paint();assert.equal(f.plays,1);
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('CHARACTER_MESSAGE_RENDERED',0,'normal');f.emit('GENERATION_ENDED');f.chatId='b';
    t.mock.timers.tick(350);f.paint();f.paint();assert.equal(f.plays,1);
});

test('a continuously mutating custom message expires silently instead of keeping an observer forever',t=>{
    const f=fixture(t);f.sound.start();f.emit('GENERATION_STARTED','normal',{},false);f.emit('CHARACTER_MESSAGE_RENDERED',0,'normal');f.emit('GENERATION_ENDED');
    for(let i=0;i<42;i++){t.mock.timers.tick(349);f.mutate();}
    t.mock.timers.tick(342);assert.equal(f.sound.session,null);assert.equal(f.sound.observer,null);assert.equal(f.frames.size,0);assert.equal(f.plays,0);
});

test('audio is created only by preview; disable during resume cannot revive or play it',async t=>{
    const f=fixture(t);let created=0,release,closed=0;
    f.w.AudioContext=class{constructor(){created++;this.state='suspended';}resume(){return new Promise(resolve=>{release=resolve;});}async close(){this.state='closed';closed++;}};
    f.sound.start();assert.equal(created,0);
    const preview=f.sound.preview();assert.equal(created,1);f.sound.stop();release();assert.equal(await preview,false);assert.equal(f.plays,0);assert.equal(closed,1);
    assert.ok([...f.handlers.values()].every(list=>list.length===0));
});

test('hiding after the quiet window cancels suspended paint callbacks and still completes once', t => {
    const f = fixture(t); f.sound.start();
    f.emit('GENERATION_STARTED', 'normal', {}, false); f.emit('CHARACTER_MESSAGE_RENDERED', 0, 'normal'); f.emit('GENERATION_ENDED');
    t.mock.timers.tick(350); f.paint(); assert.equal(f.frames.size, 1);
    f.w.document.hidden = true; f.visibility.get('visibilitychange')();
    assert.equal(f.plays, 1); assert.equal(f.frames.size, 0); assert.equal(f.visibility.size, 0);
    t.mock.timers.tick(16000); assert.equal(f.plays, 1);
});

test('a new dry run invalidates prior settling and an aborted native signal never completes', t => {
    const f = fixture(t); f.sound.start();
    f.emit('GENERATION_STARTED', 'normal', {}, false); f.emit('CHARACTER_MESSAGE_RENDERED', 0, 'normal'); f.emit('GENERATION_ENDED');
    f.emit('GENERATION_STARTED', 'normal', {}, true); t.mock.timers.tick(350); f.paint(); f.paint(); assert.equal(f.plays, 0);
    const signal = { aborted: false };
    f.emit('GENERATION_STARTED', 'normal', { signal }, false); f.emit('CHARACTER_MESSAGE_RENDERED', 0, 'normal'); f.emit('GENERATION_ENDED');
    signal.aborted = true; t.mock.timers.tick(350); f.paint(); f.paint(); assert.equal(f.plays, 0);
});

test('an ended generation with no final render releases its session at the bounded deadline', t => {
    const f = fixture(t); f.sound.start(); f.emit('GENERATION_STARTED', 'normal', {}, false); f.emit('GENERATION_ENDED');
    t.mock.timers.tick(15000); assert.equal(f.sound.session, null); assert.equal(f.plays, 0);
});
