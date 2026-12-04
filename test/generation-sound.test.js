import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationSound } from '../modules/generation-sound.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../settings.js';

function fixture(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const handlers = new Map(), frames = new Map(); let frameId=0, mutations, plays=0, generating=false, chatId='a', processor=null;
    const visibility = new Map();
    const root={isConnected:true}, eventTypes=Object.fromEntries(['GENERATION_STARTED','GENERATION_ENDED','GENERATION_STOPPED','MESSAGE_RECEIVED','CHAT_CHANGED','GROUP_WRAPPER_FINISHED'].map(name=>[name,name]));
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

test('streaming/nonstreaming native event orders notify immediately once without DOM or paint',t=>{
    const f=fixture(t);f.sound.start();f.sound.start();
    assert.ok([...f.handlers.values()].every(list=>list.length===1));
    f.w.document.querySelector=()=>{assert.fail('must not inspect message DOM');};
    f.root.isConnected=false;
    for(const order of [['GENERATION_ENDED','MESSAGE_RECEIVED'],['MESSAGE_RECEIVED','GENERATION_ENDED']]){
        f.emit('GENERATION_STARTED','normal',{},false);
        const before=f.plays;
        f.emit(order[0],0,'normal');assert.equal(f.plays,before);
        f.emit(order[1],0,'normal');assert.equal(f.plays,before+1);
        f.emit('GENERATION_ENDED');f.emit('MESSAGE_RECEIVED',0,'normal');
        for(let i=0;i<50;i++){t.mock.timers.tick(350);f.mutate();}
        assert.equal(f.plays,before+1);assert.equal(f.frames.size,0);assert.equal(f.visibility.size,0);
        assert.equal(f.sound.getLifecycleDiagnostics().observer,false);
    }
});

test('stopped, failed, aborted, switched or disabled generations remain silent',t=>{
    const f=fixture(t);
    for(const reason of ['GENERATION_STOPPED','CHAT_CHANGED','failure','abort','identity','disable']){
        f.processor=null;f.chatId='a';f.sound.start();const signal={aborted:false};
        f.emit('GENERATION_STARTED','normal',{signal},false);f.emit('MESSAGE_RECEIVED',0,'normal');
        if(reason==='failure')f.processor={isStopped:true};
        if(reason==='abort')signal.aborted=true;
        if(reason==='identity')f.chatId='b';
        if(reason==='GENERATION_STOPPED'||reason==='CHAT_CHANGED')f.emit(reason);
        if(reason==='disable')f.sound.stop();
        f.emit('GENERATION_ENDED');assert.equal(f.plays,0);
    }
});

test('quiet requests, dry runs, first messages and missing or invalid replies never notify',t=>{
    const f=fixture(t);f.sound.start();
    for(const [type,dryRun]of [['quiet',false],['impersonate',false],['first_message',false],['normal',true]]){
        f.emit('GENERATION_STARTED',type,{},dryRun);f.emit('MESSAGE_RECEIVED',0,type);f.emit('GENERATION_ENDED');
        assert.equal(f.plays,0);
    }
    const original=f.sound.chat[0];
    for(const message of [{mes:''},{mes:'...'},{mes:'user',is_user:true},{mes:'system',is_system:true}]){
        f.sound.chat[0]=message;f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');f.emit('GENERATION_ENDED');
        t.mock.timers.tick(15000);assert.equal(f.plays,0);assert.equal(f.sound.session,null);
    }
    f.sound.chat[0]=original;
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'first_message');f.emit('GENERATION_ENDED');
    t.mock.timers.tick(15000);assert.equal(f.plays,0);
});

test('completed character replies do not wait for the global or group generating flag to unlock',t=>{
    const f=fixture(t);f.sound.start();f.generating=true;
    for(let i=0;i<2;i++){
        f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');f.emit('GENERATION_ENDED');
        assert.equal(f.plays,i+1);
    }
    f.emit('GROUP_WRAPPER_FINISHED');assert.equal(f.plays,2);
});

test('audio is created only by preview; disable during resume cannot revive or play it',async t=>{
    const f=fixture(t);let created=0,release,closed=0;
    f.w.AudioContext=class{constructor(){created++;this.state='suspended';}resume(){return new Promise(resolve=>{release=resolve;});}async close(){this.state='closed';closed++;}};
    f.sound.start();assert.equal(created,0);
    const preview=f.sound.preview();assert.equal(created,1);f.sound.stop();release();assert.equal(await preview,false);assert.equal(f.plays,0);assert.equal(closed,1);
    assert.ok([...f.handlers.values()].every(list=>list.length===0));
});

test('background completion is immediate and a new dry run invalidates an incomplete session',t=>{
    const f=fixture(t);f.sound.start();f.w.document.hidden=true;
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');f.emit('GENERATION_ENDED');
    assert.equal(f.plays,1);assert.equal(f.frames.size,0);
    f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');
    f.emit('GENERATION_STARTED','normal',{},true);f.emit('GENERATION_ENDED');assert.equal(f.plays,1);
});

test('an ended generation with no received reply releases its session at the bounded deadline', t => {
    const f = fixture(t); f.sound.start(); f.emit('GENERATION_STARTED', 'normal', {}, false); f.emit('GENERATION_ENDED');
    t.mock.timers.tick(15000); assert.equal(f.sound.session, null); assert.equal(f.plays, 0);
});
