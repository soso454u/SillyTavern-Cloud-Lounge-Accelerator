import test from 'node:test';
import assert from 'node:assert/strict';

import {
    classifyInteractionAnomaly,
    describeSafeElement,
    InteractionDiagnostics,
} from '../modules/interaction-diagnostics.js';

function memoryStorage() {
    const values = new Map();
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
    };
}

test('classifies distinct click failure paths without changing the event', () => {
    assert.equal(classifyInteractionAnomaly({ pointerCaptureStuck: true }), 'pointer-capture-residual');
    assert.equal(classifyInteractionAnomaly({ blocker: 'dialog-backdrop' }), 'hit-blocker');
    assert.equal(classifyInteractionAnomaly({ issues: ['disabled'] }), 'control-disabled');
    assert.equal(classifyInteractionAnomaly({ issues: ['pointer-events-none'] }), 'control-not-hittable');
    assert.equal(classifyInteractionAnomaly({ phases: { downCapture: true } }), 'propagation-stopped');
    assert.equal(classifyInteractionAnomaly({ actionable: true, phases: { upCapture: true, upBubble: true } }), 'click-missing');
    assert.equal(classifyInteractionAnomaly({
        actionable: true,
        phases: { downCapture: true, downBubble: true, upCapture: true, upBubble: true, clickCapture: true, clickBubble: true },
    }), null);
    assert.equal(classifyInteractionAnomaly({
        actionable: true,
        issues: ['pointer-events-none'],
        phases: { downCapture: true, downBubble: true, upCapture: true, upBubble: true, clickCapture: true, clickBubble: true },
    }), null);
    assert.equal(classifyInteractionAnomaly({
        actionable: true,
        issues: ['pointer-events-none'],
        phases: { downCapture: true, downBubble: true, upCapture: true, upBubble: true },
    }), 'control-not-hittable');
});

test('safe element identifiers omit text, attributes, and unsafe dynamic ids', () => {
    const element = {
        localName: 'button',
        id: 'secret/value?token=123',
        classList: new Set(['menu_button', 'fa-copy', 'unsafe/value']),
        textContent: 'private message body',
    };
    assert.equal(describeSafeElement(element), 'button.menu_button.fa-copy');
});

test('a custom close icon with a completed click is not a propagation failure', () => {
    assert.equal(classifyInteractionAnomaly({
        actionable: false,
        issues: [],
        phases: { downCapture: true, clickCapture: true, clickBubble: true },
    }), null);
    assert.equal(classifyInteractionAnomaly({
        actionable: false,
        phases: { downCapture: true, clickCapture: true },
    }), 'propagation-stopped');
});

test('native code-copy pointerup is not misreported for its intentional stopped click', () => {
    assert.equal(classifyInteractionAnomaly({
        actionable:true, pointerUpAction:true,
        phases:{downCapture:true,downBubble:true,upCapture:true,upBubble:true,clickCapture:true},
    }),null);
    assert.equal(classifyInteractionAnomaly({
        actionable:true, pointerUpAction:true,
        phases:{downCapture:true,upCapture:true},
    }),'propagation-stopped');
});

test('persists only a bounded diagnostic snapshot that survives a new instance', () => {
    const storage = memoryStorage();
    const diagnostics = new InteractionDiagnostics({ storage, now: () => 1000 });
    diagnostics.events = Array.from({ length: 60 }, (_, index) => ({ at: index, type: 'selectionchange' }));
    diagnostics.persistAnomaly('click-missing', {
        pointerType: 'touch',
        target: 'button#send_but',
        path: ['button#send_but', 'form#form_sheld'],
        hitStack: ['button#send_but'],
        actionable: true,
        blocker: null,
        issues: [],
        phases: { upCapture: true, upBubble: true },
        elementState: [],
        popups: [],
    });

    const restored = new InteractionDiagnostics({ storage }).getReport();
    assert.equal(restored.kind, 'click-missing');
    assert.equal(restored.pointer.target, 'button#send_but');
    assert.equal(restored.events.length, 16);
    assert.equal(JSON.stringify(restored).includes('private message body'), false);
});

test('distinguishes resource load errors and preserves a more valuable recent anomaly', () => {
    const storage = memoryStorage();
    const diagnostics = new InteractionDiagnostics({ storage, now: () => 2000 });
    diagnostics.onError({ type: 'error', target: { localName: 'img' }, filename: '/img/avatar.png' });
    assert.equal(diagnostics.events[0].sourceType, 'resource');
    assert.equal(diagnostics.events[0].resourceTag, 'img');

    diagnostics.persistAnomaly('business-exception', null);
    diagnostics.persistAnomaly('unconfirmed', null);
    assert.equal(diagnostics.getReport().kind, 'business-exception');
});

test('ordinary taps cannot erase failure evidence after 30 seconds or a restart', () => {
    const storage = memoryStorage();
    new InteractionDiagnostics({ storage, now: () => 1000 }).persistAnomaly('click-missing', null);
    const diagnostics = new InteractionDiagnostics({ storage, now: () => 90000 });
    diagnostics.lastClipboardActivityAt = 100;
    diagnostics.persistAnomaly('unconfirmed', null);
    assert.equal(diagnostics.getReport().kind, 'click-missing');
});

test('resource failures do not become business exceptions and errors use the newest pointer', () => {
    const diagnostics = new InteractionDiagnostics({ storage: memoryStorage(), monotonicNow: () => 1000 });
    diagnostics.lastUserState = { startedAt: 500, target: 'button#old' };
    diagnostics.activePointer = { startedAt: 900, target: 'button#send_but' };
    diagnostics.onError({ type: 'error', target: { localName: 'img' } });
    assert.equal(diagnostics.getReport(), null);
    diagnostics.onError({ type: 'error', error: new TypeError(), filename: '/script.js' });
    assert.equal(diagnostics.getReport().pointer.target, 'button#send_but');
});

test('normal pointer capture and completed clicks perform no layout reads or hit tests', () => {
    const timers = new Map();
    let next = 0;
    let reads = 0;
    const diagnostics = new InteractionDiagnostics({
        storage: memoryStorage(),
        windowRef: { getComputedStyle() { reads++; return {}; } },
        documentRef: {
            elementsFromPoint() { reads++; return []; },
            elementFromPoint() { reads++; return null; },
            querySelectorAll() { reads++; return []; },
        },
        monotonicNow: () => 100,
        setTimer(callback) { const id = ++next; timers.set(id, callback); return id; },
        clearTimer(id) { timers.delete(id); },
    });
    diagnostics.started = true;
    const target = { localName: 'button', classList: [], isConnected: true, closest: selector => selector.includes('button') ? target : null };
    for (const type of ['pointerdown', 'pointerup', 'click']) {
        for (const phase of ['capture', 'bubble']) diagnostics.onPointerEvent({ type, target, pointerId: 1, clientX: 1, clientY: 1 }, phase);
    }
    assert.equal(reads, 0);
    assert.equal(diagnostics.delayTimers.size, 1, 'pointerup and click share one delay timer');
    for (const callback of [...timers.values()]) callback();
    assert.equal(reads, 0, 'successful clicks do not need a deferred style snapshot either');
    assert.equal(diagnostics.activePointer.targetElement, null, 'release the message DOM after analysis');
    diagnostics.stop();
    assert.equal(diagnostics.delayTimers.size, 0);
});

test('a failed control receives a deferred snapshot and a cancelled pointer releases DOM references', () => {
    let reads = 0;
    const diagnostics = new InteractionDiagnostics({
        windowRef: { getComputedStyle() { reads++; return {display:'block'}; } },
        documentRef: { elementsFromPoint: () => [], querySelectorAll: () => [] },
        monotonicNow: () => 1,
    });
    const target = { localName: 'button', closest: () => null, isConnected: true };
    const state = diagnostics.createPointerState({target,clientX:1,clientY:1,pointerId:2});
    assert.equal(reads, 0);
    diagnostics.inspectPointerState(state);
    assert.equal(reads, 1);
    diagnostics.inspectPointerState(state);
    assert.equal(reads, 1, 'capture rich details only once per gesture');
    diagnostics.started = true;
    diagnostics.activePointer = state;
    diagnostics.onPointerEvent({type:'pointercancel',target,pointerId:2}, 'capture');
    assert.equal(state.targetElement, null);
});

test('captures regeneration rejection frames and native milestones outside a performance recording', () => {
    let clock = 100;
    const native = new Map();
    const windowListeners = new Map(), documentListeners = new Map();
    const listen = registry => ({
        addEventListener: (type, fn, capture) => registry.set(type + ':' + capture, fn),
        removeEventListener: (type, _fn, capture) => registry.delete(type + ':' + capture),
    });
    const eventTypes = Object.fromEntries([
        'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'GENERATION_STARTED', 'MESSAGE_DELETED', 'GENERATE_AFTER_DATA', 'CHAT_CHANGED',
    ].map(type => [type, type]));
    const diagnostics = new InteractionDiagnostics({
        storage: memoryStorage(), now: () => 2000 + clock, monotonicNow: () => clock,
        documentRef: listen(documentListeners),
        windowRef: { ...listen(windowListeners), location: { origin: 'https://tavern.test' },
            performance: { getEntriesByName: name => name.endsWith('/api/chats/save') ? [{
                startTime: 400, duration: 50, responseStatus: 200, name: name + '?private',
            }] : [] } },
        eventTypes,
        eventSource: { on: (type, fn) => native.set(type, fn), removeListener: type => native.delete(type) },
    });
    diagnostics.start();
    diagnostics.start();
    const click = name => documentListeners.get('click:true')({
        type: 'click', target: { closest: selector => selector.includes(name) ? { id: name.slice(1) } : null },
    });
    click('.mes_edit_done');
    clock = 110;
    native.get('MESSAGE_EDITED')();
    clock = 250;
    native.get('MESSAGE_UPDATED')();
    clock = 3600;
    click('#option_regenerate');
    native.get('GENERATION_STARTED')('quiet');
    native.get('GENERATION_STARTED')('normal', {}, true);
    clock = 3650;
    native.get('GENERATION_STARTED')('regenerate', {}, false);
    clock = 4150;
    native.get('MESSAGE_DELETED')();
    clock = 4700;
    const reject = () => windowListeners.get('unhandledrejection:true')({
        type: 'unhandledrejection',
        reason: { name: 'Error', stack: 'Error: private message\n    at Generate (https://tavern.test/script.js?token=private:5300:21)' },
        preventDefault: () => assert.fail('the browser must still receive the rejection'),
    });
    reject();
    const report = diagnostics.getReport();
    assert.equal(report.kind, 'business-exception');
    assert.equal(report.pointer, null, 'keyboard/programmatic click does not require a pointer state');
    assert.deepEqual(report.error.frames, [{ category: 'native-core', line: 5300, column: 21 }]);
    assert.deepEqual(report.chatAction.stages.map(({ stage }) => stage), [
        'edit-confirm-click', 'message-edited', 'message-updated', 'regenerate-click',
        'generation-started', 'message-deleted', 'unhandled-rejection',
    ]);
    assert.equal(report.chatAction.stages[4].generationType, 'regenerate');
    assert.equal(report.chatAction.stages.at(-1).atMs, 4600);
    assert.deepEqual(report.chatAction.requests, [{ operation: 'chat-save', atMs: 300, durationMs: 50, status: 200 }]);
    assert.doesNotMatch(JSON.stringify(report), /private|https?:/);
    native.get('CHAT_CHANGED')();
    clock += 1000;
    reject();
    assert.deepEqual(diagnostics.getReport(), report, 'a later error must not inherit milestones from the old chat');
    diagnostics.stop();
    assert.equal(native.size + documentListeners.size + windowListeners.size, 0);
});

test('an interrupted pointer keeps only a weak reference to the clicked message', () => {
    const diagnostics = new InteractionDiagnostics({ documentRef: {}, windowRef: {} });
    diagnostics.started = true;
    const target = { localName: 'div', classList: ['mes'], closest: () => null, isConnected: true };
    diagnostics.onPointerEvent({ type: 'pointerdown', target, pointerId: 7 }, 'capture');
    assert.ok(diagnostics.activePointer.targetElement instanceof WeakRef);
    assert.equal(diagnostics.activePointer.targetElement.deref(), target);
    assert.notEqual(diagnostics.activePointer.targetElement, target);
    diagnostics.stop();
});


test('a delayed click on a different target never inherits the earlier pointer gesture', () => {
    const storage = memoryStorage();
    const timers = new Map();
    let id = 0, clock = 0;
    const diagnostics = new InteractionDiagnostics({
        storage, documentRef: {}, windowRef: {}, now: () => 1000 + clock, monotonicNow: () => clock,
        setTimer(fn) { const key = ++id; timers.set(key, fn); return key; },
        clearTimer(key) { timers.delete(key); },
    });
    diagnostics.started = true;
    const a = { localName: 'b', closest: () => null, isConnected: true };
    const b = { localName: 'div', id: 'api_button_openai', closest: selector => selector.includes('.menu_button') ? b : null, isConnected: true };
    for (const type of ['pointerdown', 'pointerup']) {
        for (const phase of ['capture', 'bubble']) diagnostics.onPointerEvent({type, target:a, pointerId:42}, phase);
    }
    clock = 1924;
    diagnostics.onPointerEvent({type:'click', target:b, pointerType:'touch', pointerId:43, isTrusted:true, detail:1}, 'capture');
    for (const callback of [...timers.values()]) callback();
    const report = diagnostics.getReport();
    assert.equal(report.pointer.target, 'div#api_button_openai');
    assert.equal(report.pointer.clickOnly, true);
    assert.deepEqual(report.pointer.phases, {clickCapture:true});
    diagnostics.stop();
});

test('standalone trusted clicks track their own bubble and synthetic activation stays unclassified', () => {
    const timers = new Map(); let id = 0;
    const diagnostics = new InteractionDiagnostics({
        storage: memoryStorage(), documentRef: {}, windowRef: {}, monotonicNow: () => 100,
        setTimer(fn) { const key = ++id; timers.set(key, fn); return key; }, clearTimer(key) { timers.delete(key); },
    });
    diagnostics.started = true;
    const target = { localName:'button', closest: selector => selector.includes('button') ? target : null, isConnected: true };
    const click = {type:'click', target, pointerType:'touch', isTrusted:true, detail:1};
    diagnostics.onPointerEvent({...click,isTrusted:false}, 'capture');
    assert.equal(diagnostics.activePointer, null);
    diagnostics.onPointerEvent(click, 'capture');
    diagnostics.onPointerEvent(click, 'bubble');
    assert.deepEqual(diagnostics.activePointer.phases, {clickCapture:true,clickBubble:true});
    for (const callback of [...timers.values()]) callback();
    assert.equal(diagnostics.getReport(), null);
    diagnostics.stop();
});

test('retains the previous page report when a refresh produces another anomaly', () => {
    const storage = memoryStorage();
    const first = new InteractionDiagnostics({storage, now: () => 1000});
    first.persistAnomaly('click-missing', null);
    const previous = first.getReport();
    const next = new InteractionDiagnostics({storage, now: () => 100000});
    assert.equal(next.getPreviousReport(), null, 'no need to duplicate the same report');
    next.persistAnomaly('propagation-stopped', null);
    assert.equal(next.getReport().kind, 'propagation-stopped');
    assert.deepEqual(next.getPreviousReport(), previous);
});

test('failed clicks include helper popup and focus metadata even if the target was removed', () => {
    const focus = {localName:'iframe',id:'TH-message--1'};
    const popup = {localName:'div',classList:['TH-popup'],getAttribute:key => key === 'aria-hidden' ? 'true' : null, contains:el=>el===focus};
    const diagnostics = new InteractionDiagnostics({
        storage: memoryStorage(), documentRef: {activeElement:focus, querySelectorAll: selector => selector === '.TH-popup' ? [popup] : [], elementsFromPoint:()=>[popup]},
        windowRef:{getComputedStyle:()=>({opacity:'0',pointerEvents:'auto',display:'block'})},
    });
    const state = {targetElement:null,point:[1,1],target:'button#send_but',issues:[],elementState:[]};
    diagnostics.persistAnomaly('click-missing',state);
    assert.equal(diagnostics.getReport().pointer.focus,'iframe#TH-message--1');
    assert.deepEqual(diagnostics.getReport().pointer.hitStack,['div.TH-popup']);
    const [details] = diagnostics.getReport().pointer.popups;
    assert.equal(details.element,'div.TH-popup');
    assert.equal(details.ariaHidden,true);
    assert.equal(details.containsFocus,true);
    assert.equal(details.opacity,'0');
});

test('a native drawer with a completed click but unchanged state records evidence, not a missing click', () => {
    const timers = new Map(); let id = 0;
    const diagnostics = new InteractionDiagnostics({
        storage: memoryStorage(), documentRef:{}, windowRef:{}, monotonicNow:()=>100,
        setTimer(fn){const key=++id;timers.set(key,fn);return key;}, clearTimer(key){timers.delete(key);},
    });
    diagnostics.started = true;
    const panel={localName:'div',id:'WorldInfo',classList:{contains:key=>key==='closedDrawer'},isConnected:true};
    const drawer={parentElement:{id:'top-settings-holder'},querySelector:()=>panel};
    const toggle={localName:'div',parentElement:drawer,closest:selector=>selector.includes('.drawer-toggle')?toggle:null,isConnected:true};
    const click={type:'click',target:toggle,pointerType:'touch',isTrusted:true,detail:1};
    diagnostics.onPointerEvent(click,'capture');diagnostics.onPointerEvent(click,'bubble');
    for(const fn of [...timers.values()])fn();
    assert.equal(diagnostics.getReport().kind,'drawer-unchanged');
    assert.deepEqual(diagnostics.getReport().pointer.drawer,{panel:'div#WorldInfo',before:'closed',after:'closed'});
    assert.equal(diagnostics.activePointer.drawer.ref,null);
    diagnostics.stop();
});
