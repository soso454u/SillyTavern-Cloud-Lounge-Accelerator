import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerationSound } from '../modules/generation-sound.js';
import { normalizeSettings, DEFAULT_SETTINGS } from '../settings.js';

function fixture(t, windowOptions = {}) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const handlers = new Map(), frames = new Map(); let frameId=0, mutations, plays=0, generating=false, chatId='a', processor=null;
    const visibility = new Map();
    const root={isConnected:true}, eventTypes=Object.fromEntries(['GENERATION_STARTED','GENERATION_ENDED','GENERATION_STOPPED','MESSAGE_RECEIVED','CHAT_CHANGED','GROUP_WRAPPER_FINISHED'].map(name=>[name,name]));
    const eventSource={on(key,fn){const list=handlers.get(key)??[];list.push(fn);handlers.set(key,list);},removeListener(key,fn){handlers.set(key,(handlers.get(key)??[]).filter(item=>item!==fn));}};
    const w={...windowOptions,document:{hidden:false,querySelector:()=>root,addEventListener:(key, fn)=>visibility.set(key,fn),removeEventListener:key=>visibility.delete(key)},setTimeout:(...args)=>setTimeout(...args),clearTimeout:(id)=>clearTimeout(id),
        requestAnimationFrame(callback){const id=++frameId;frames.set(id,callback);return id;},cancelAnimationFrame(id){frames.delete(id);},
        MutationObserver:class{constructor(callback){mutations=callback;}observe(){}disconnect(){mutations=null;}}};
    const sound=new GenerationSound({eventSource,eventTypes,chat:[{mes:'new reply'}],getCurrentChatId:()=>chatId,isGenerating:()=>generating,getStreamingProcessor:()=>processor,windowRef:w});
    sound.context={state:"running",async close(){this.state="closed";}};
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
    const session=f.sound.watcher.session, bindings=f.sound.watcher.bindings.length;
    for(const preset of ['bell','short','chime','soft']){
        f.sound.configure(normalizeSettings({generationSoundPreset:preset}));
        assert.equal(f.sound.preset,preset);assert.equal(f.sound.watcher.session,session);assert.equal(f.sound.watcher.bindings.length,bindings);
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
        assert.equal(f.plays,before+1);assert.equal(f.frames.size,0);assert.equal(f.visibility.size,3);
        assert.equal(f.sound.getLifecycleDiagnostics().observer,false);
    }
});

test('manual stop remains silent even when generation ended first', t => {
    const f = fixture(t);
    f.sound.start();
    for (const endedFirst of [true, false]) {
        f.emit('GENERATION_STARTED', 'normal', {}, false);
        if (endedFirst) f.emit('GENERATION_ENDED');
        f.emit('GENERATION_STOPPED');
        if (!endedFirst) f.emit('GENERATION_ENDED');
        f.emit('MESSAGE_RECEIVED', 0, 'normal');
        t.mock.timers.tick(15000);
        assert.equal(f.plays, 0);
    }
});

test('empty, missing and interrupted replies cue once when the native generation ends', t => {
    const f = fixture(t);
    f.sound.start();
    for (const [text, processor] of [['', null], ['...', null], [null, null], ['partial reply', { isStopped: true }]]) {
        f.processor = processor;
        f.emit('GENERATION_STARTED', 'normal', {}, false);
        if (text !== null) {
            f.sound.chat[0] = { mes: text };
            f.emit('MESSAGE_RECEIVED', 0, 'normal');
        }
        const before = f.plays;
        f.emit('GENERATION_ENDED');
        assert.equal(f.plays, before);
        t.mock.timers.tick(350);
        assert.equal(f.plays, before + 1);
        f.emit('GENERATION_ENDED');
        f.processor = null;
        f.sound.chat[0] = { mes: 'late reply' };
        f.emit('MESSAGE_RECEIVED', 0, 'normal');
        t.mock.timers.tick(15000);
        assert.equal(f.plays, before + 1);
        assert.equal(f.sound.watcher.session, null);
    }
});

test('quiet requests, dry runs, first messages and obsolete sessions stay silent', t => {
    const f = fixture(t);
    f.sound.start();
    for (const [type, dryRun] of [['quiet', false], ['impersonate', false], ['first_message', false], ['normal', true]]) {
        f.emit('GENERATION_STARTED', type, {}, dryRun);
        f.emit('MESSAGE_RECEIVED', 0, type);
        f.emit('GENERATION_ENDED');
        t.mock.timers.tick(15000);
        assert.equal(f.plays, 0);
    }
    for (const cancel of ['CHAT_CHANGED', 'disable']) {
        f.sound.start();
        f.emit('GENERATION_STARTED', 'normal', {}, false);
        f.emit('GENERATION_ENDED');
        if (cancel === 'disable') f.sound.stop();
        else f.emit(cancel);
        t.mock.timers.tick(15000);
        assert.equal(f.plays, 0);
    }
});

test('completed character replies do not wait for the global or group generating flag to unlock',t=>{
    const f=fixture(t);f.sound.start();f.generating=true;
    for(let i=0;i<2;i++){
        f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');f.emit('GENERATION_ENDED');
        assert.equal(f.plays,i+1);
    }
    f.emit('GROUP_WRAPPER_FINISHED');assert.equal(f.plays,2);
});

test('disable during preview resume cannot revive or play audio',async t=>{
    const f=fixture(t);f.sound.context=null;let created=0,release,closed=0;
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

function installAudio(f) {
    let created=0, resumes=0, notes=0;
    f.sound.context=null;
    f.sound.play=GenerationSound.prototype.play;
    f.w.AudioContext=class {
        constructor(){created++;this.state='suspended';this.currentTime=0;this.destination={};}
        async resume(){resumes++;this.state='running';}
        async close(){this.state='closed';}
        createOscillator(){return {frequency:{},connect(){},disconnect(){},start(){notes++;},stop(){}};}
        createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}
    };
    return {get created(){return created;},get resumes(){return resumes;},get notes(){return notes;}};
}

test('ordinary foreground gestures unlock silently and suspended/interrupted completions recover without preview',async t=>{
    const f=fixture(t),audio=installAudio(f);f.sound.start();
    assert.equal(audio.created,0);
    f.visibility.get('click')({isTrusted:true});
    await Promise.resolve();assert.equal(audio.created,1);assert.equal(audio.notes,0);
    for(const state of ['running','suspended','interrupted','closed']){
        f.sound.context.state=state;
        const before=audio.notes;
        f.emit('GENERATION_STARTED','normal',{},false);f.emit('MESSAGE_RECEIVED',0,'normal');f.emit('GENERATION_ENDED');
        await settle();
        assert.equal(audio.notes,before+2,state);
    }
    assert.equal(f.w.document.hidden,false);assert.equal(audio.created,2);assert.equal(audio.resumes,4);
    f.sound.stop();assert.equal(f.visibility.size,0);
});

test('foreground return and keyboard resume silently; notification-only settings release all audio resources',async t=>{
    const f=fixture(t),audio=installAudio(f);f.sound.start();
    f.visibility.get('keydown')({isTrusted:true});await Promise.resolve();
    f.sound.context.state='interrupted';f.visibility.get('visibilitychange')();await Promise.resolve();
    assert.equal(f.sound.context.state,'running');assert.equal(audio.notes,0);
    const context=f.sound.context;
    f.sound.configure(normalizeSettings({generationSound:false,generationNotification:true}));
    assert.equal(context.state,'closed');assert.equal(f.sound.context,null);assert.equal(f.visibility.size,0);
    f.sound.configure(normalizeSettings({generationSound:true}));f.sound.start();
    assert.equal(f.visibility.size,3);assert.equal(f.sound.audioBindings.length,3);
});

test('slow resume never plays an obsolete completion after chat change, new generation, disable or expiry',async t=>{
    const f=fixture(t);f.sound.start();
    for(const reason of ['chat','new','disable','expired']){
        f.sound.configure(normalizeSettings({generationSound:true}));
        let release;
        f.sound.context={state:'suspended',resume(){return new Promise(resolve=>{release=()=>{this.state='running';resolve();};});},async close(){this.state='closed';}};
        const before=f.plays;
        const now=Date.now;
        const pending=f.sound.playCompletion();
        if(reason==='chat')f.emit('CHAT_CHANGED');
        if(reason==='new')f.emit('GENERATION_STARTED','normal',{},false);
        if(reason==='disable')f.sound.configure(normalizeSettings({generationSound:false}));
        try{
            if(reason==='expired')Date.now=()=>now()+3000;
            release();assert.equal(await pending,false);assert.equal(f.plays,before);
        }finally{Date.now=now;}
    }
});

function iPhone(t) {
    const sources = new Map(), attempts = [];
    let nextUrl = 0, gesture = false, mode = 'playing';
    const mounted = new Set();
    const f = fixture(t, {
        navigator: { userAgent: 'iPhone' },
        Blob,
        URL: {
            createObjectURL(blob) { const url = String(++nextUrl); sources.set(url, blob); return url; },
            revokeObjectURL(url) { sources.delete(url); },
        },
        AudioContext: class { constructor() { assert.fail('iPhone cue must use the media element'); } },
        Audio: class {
            currentTime = 0;
            paused = true;
            listeners = new Map();
            attrs = new Set();
            setAttribute(key) { this.attrs.add(key); }
            addEventListener(key, handler) { this.listeners.set(key, handler); }
            removeEventListener(key, handler) { if (this.listeners.get(key) === handler) this.listeners.delete(key); }
            emit(key) { this.listeners.get(key)?.(); }
            get currentSrc() { return this.src; }
            async play() {
                attempts.push({ audio: this, blob: sources.get(this.src) });
                this.unlocked ||= gesture;
                if (!this.unlocked || mode === 'denied') throw Object.assign(new Error('gesture required'), { name: 'NotAllowedError' });
                if (mode === 'block') await new Promise(() => {});
                else if (mode === 'playing') {
                    this.paused = false;
                    this.emit('playing');
                }
            }
            begin() { this.paused = false; this.emit('playing'); }
            pause() { this.paused = true; }
            removeAttribute() { this.src = ''; }
            load() {}
            remove() { mounted.delete(this); }
        },
    });
    f.w.document.body = { appendChild: audio => mounted.add(audio) };
    // Use the real iOS branch rather than the shared fixture's Web Audio stub.
    f.sound.context = null;
    f.sound.start();
    return {
        ...f, attempts, sources, mounted,
        tap(action = () => f.visibility.get('click')({ isTrusted: true })) {
            gesture = true;
            try { return action(); }
            finally { gesture = false; }
        },
        block() { mode = 'block'; },
        set mode(value) { mode = value; },
    };
}

test('iPhone unlocks one silent media element and reuses it for completion in the configured volume', async t => {
    const f = iPhone(t);
    f.tap();
    await Promise.resolve();
    const [{ audio, blob: silence }] = f.attempts;
    assert.equal(f.mounted.has(audio), true);
    assert.equal(audio.playsInline, true);
    assert.equal(audio.preload, 'auto');
    assert.ok(audio.attrs.has('playsinline') && audio.attrs.has('webkit-playsinline'));
    assert.equal(new Uint8Array(await silence.arrayBuffer()).slice(44).some(Boolean), false);
    f.w.document.hidden = true;
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    f.emit('GENERATION_ENDED');
    assert.equal(f.attempts.length, 2);
    assert.equal(f.attempts[1].audio, audio);
    const peak = async blob => {
        const view = new DataView(await blob.arrayBuffer());
        let max = 0;
        for (let i = 44; i < view.byteLength; i += 2) max = Math.max(max, Math.abs(view.getInt16(i, true)));
        return max;
    };
    const full = await peak(f.attempts[1].blob);
    f.sound.configure({ generationSound: true, generationSoundVolume: 25 });
    assert.equal(await f.sound.playCompletion(), true);
    assert.ok(Math.abs(await peak(f.attempts[2].blob) / full - 0.25) < 0.01);
    assert.equal(f.attempts[2].audio, audio);
    assert.equal(f.sources.size, 1);
    f.sound.stop();
    assert.equal(audio.paused, true);
    assert.equal(f.sources.size, 0);
    assert.equal(f.mounted.size, 0);
    assert.equal(audio.listeners.size, 0);
});

test('iPhone releases a blocked preview and cancels a still-pending completion when the chat changes', async t => {
    const f = iPhone(t);
    f.block();
    const preview = f.tap(() => f.sound.preview());
    t.mock.timers.tick(2000);
    assert.equal(await preview, false);
    assert.equal(f.attempts[0].audio.paused, true);
    const completion = f.sound.playCompletion();
    f.emit('CHAT_CHANGED');
    assert.equal(await completion, false);
    assert.equal(f.attempts.length, 2);
});


const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('late real completion keeps a pending incomplete cue and does not play twice', async t => {
    const f = iPhone(t);
    f.tap();
    await settle();
    f.mode = 'resolve-only';
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('GENERATION_ENDED');
    t.mock.timers.tick(350);
    const audio = f.attempts.at(-1).audio;
    assert.equal(f.attempts.length, 2);
    await settle();
    assert.equal(f.sound.iosAudio.lastResult, 'pending', 'play promise is not playback proof');
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    assert.equal(f.sound.iosAudio.getStatus().pending, true, 'the final message must not cancel its own pending cue');
    audio.begin();
    await settle();
    assert.equal(f.attempts.length, 2);
    assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'started');
    assert.equal(audio.listeners.size, 0);
});

test('a failed incomplete attempt can retry on a late real completion, not on an unrelated gesture', async t => {
    const f = iPhone(t);
    f.tap();
    await settle();
    f.mode = 'denied';
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('GENERATION_ENDED');
    t.mock.timers.tick(350);
    await settle();
    assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'blocked');
    assert.equal(f.sound.iosAudio.unlocked, false);
    // The next actual user gesture re-arms silently; it must not replay the old cue.
    f.mode = 'playing';
    f.tap();
    await settle();
    assert.equal(f.attempts.length, 3);
    assert.equal(f.sound.iosAudio.lastResult, 'primed');
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    await settle();
    assert.equal(f.attempts.length, 4);
    assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'started');
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    await settle();
    assert.equal(f.attempts.length, 4);
});

test('a resolved play promise with no start times out and leaves no playback listeners', async t => {
    const f = iPhone(t);
    f.tap();
    await settle();
    f.mode = 'resolve-only';
    const pending = f.sound.playCompletion();
    await settle();
    t.mock.timers.tick(2000);
    assert.equal(await pending, false);
    assert.equal(f.sound.iosAudio.lastResult, 'timeout');
    assert.equal(f.sound.iosAudio.unlocked, false);
    assert.equal(f.attempts.at(-1).audio.listeners.size, 0);
});

test('chat change or disable invalidates a pending fallback even if final message arrived', async t => {
    const f = iPhone(t);
    f.tap();
    await settle();
    for (const cancel of ['CHAT_CHANGED', 'disable']) {
        f.sound.configure(normalizeSettings({generationSound: true}));
        f.mode = 'block';
        f.emit('GENERATION_STARTED', 'normal', {}, false);
        f.emit('GENERATION_ENDED');
        t.mock.timers.tick(350);
        f.emit('MESSAGE_RECEIVED', 0, 'normal');
        const count = f.attempts.length;
        if (cancel === 'disable') f.sound.configure(normalizeSettings({generationSound: false}));
        else f.emit(cancel);
        await settle();
        assert.equal(f.attempts.length, count);
        assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'cancelled');
    }
});


test('a stalled Web Audio resume times out, clears its cue, and never plays on a late gesture', async t => {
    const f = fixture(t);
    f.sound.start();
    let release;
    f.sound.context = { state: 'suspended', resume() { return new Promise(resolve => { release = () => { this.state = 'running'; resolve(); }; }); }, async close() { this.state = 'closed'; } };
    f.emit('GENERATION_STARTED', 'normal', {}, false);
    f.emit('MESSAGE_RECEIVED', 0, 'normal');
    f.emit('GENERATION_ENDED');
    assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'pending');
    t.mock.timers.tick(2000);
    await settle();
    assert.equal(f.sound.getLifecycleDiagnostics().audio.lastCue, 'unavailable');
    assert.equal(f.sound.cancelResume, null);
    release();
    await settle();
    assert.equal(f.plays, 0);
});
