// Opt-in browser-only diagnostics. Nothing is imported by the published runtime.
// CLA_SILLYTAVERN_PUBLIC=/path/to/public NODE_PATH=/path/to/node_modules
// CLA_BROWSER_EXECUTABLE=/path/to/chrome node scripts/check-preset-performance.mjs [source-root] [output.json]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const sourceRoot = path.resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)));
const nativeRoot = process.env.CLA_SILLYTAVERN_PUBLIC;
assert.ok(nativeRoot, 'Set CLA_SILLYTAVERN_PUBLIC to the official public/ directory');
const assets = new Map();
for (const file of ['lib/jquery-3.5.1.min.js','lib/jquery-ui.min.js','lib/jquery.ui.touch-punch.min.js','css/promptmanager.css']) assets.set('/'+file, await readFile(path.join(nativeRoot,file)));
const native = await readFile(path.join(nativeRoot,'scripts/PromptManager.js'),'utf8');
assets.set('/native.js',native.replace(/from ['"][^'"]+['"]/g,"from '/stub.js'"));
assets.set('/stub.js', `export const DOMPurify={sanitize:x=>x},event_types={},eventSource={on(){}},is_send_press=false,main_api='openai',is_group_generating=false,power_user={};
export const substituteParams=x=>x;export class Message{} export class MessageCollection{} export class TokenHandler{getCounts(){return {}}}
export const debounce=f=>f,waitUntilCondition=async()=>{},escapeHtml=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),uuidv4=()=>crypto.randomUUID(),debounce_timeout={relaxed:1};
export const renderTemplateAsync=async name=>name==='promptManagerListHeader'?'<li class="completion_prompt_manager_list_head"><span>Name</span><span></span><span>Tokens</span></li>':'';
export const Popup={show:{confirm:async()=>true}},t=(parts,...args)=>parts.reduce((s,p,i)=>s+p+(args[i]??''),''),isMobile=()=>matchMedia('(pointer:coarse)').matches;`);
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/promptmanager.css"><link rel="stylesheet" href="/style.css">
<style>*{box-sizing:border-box}body{margin:0;font:16px sans-serif;--mainFontSize:16px;--SmartThemeBodyColor:#253f35;--SmartThemeBorderColor:#ccc;--SmartThemeBlurTintColor:#f3f3ec;--SmartThemeQuoteColor:#5a7969}#drawer{height:800px;overflow:auto}#completion_prompt_manager{max-width:550px}ul{padding:0;list-style:none}li[data-pm-identifier]{background:#eee;border-radius:12px}button{font:inherit}.closedDrawer{display:none}</style>
<body class="cla-preset-drag-guard"><div id="drawer" class="drawer-content openDrawer scrollableInner"><div id="completion_prompt_manager"></div></div><div hidden><input id="openai_max_context"><input id="openai_max_tokens"><button id="completion_prompt_manager_popup_entry_form_save"></button><button id="completion_prompt_manager_popup_entry_form_reset"></button><button id="completion_prompt_manager_popup_entry_form_close"></button><button id="completion_prompt_manager_popup_close_button"></button></div>
<script src="/lib/jquery-3.5.1.min.js"></script><script src="/lib/jquery-ui.min.js"></script><script src="/lib/jquery.ui.touch-punch.min.js"></script>
<script type="module">
import {PromptManager} from '/native.js';
import {PresetEntryActions} from '/modules/preset-entry-actions.js';
import {PresetEntryGroups} from '/modules/preset-entry-groups.js';
import {PresetEntrySelection} from '/modules/preset-entry-selection.js';
import {PresetGroupedDrag} from '/modules/preset-grouped-drag.js';
import {PresetNameFit} from '/modules/preset-name-fit.js';
import {PresetTokenPreview} from '/modules/preset-token-preview.js';
import {PromptToggleAdapter} from '/adapters/prompt-toggle.js';
import {PresetDragGuard} from '/modules/preset-drag-guard.js';
window.nativeHandleClassMethod=$.ui.sortable.prototype._setHandleClassName;window.nativePositionMethod=$.ui.sortable.prototype.refreshPositions;
const methods=[[PromptManager,'renderPromptManagerListItems'],[PresetEntryActions,'decorate'],[PresetEntryGroups,'render'],[PresetEntryGroups,'updateFolds'],[PresetGroupedDrag,'reconcile'],[PresetEntrySelection,'render'],[PresetTokenPreview,'refresh'],[PresetNameFit,'fit']];
for(const [C,key] of methods){const original=C.prototype[key];C.prototype[key]=function(...args){return __presetMeasure(C.name+'.'+key,()=>original.apply(this,args),(C===PresetNameFit?args[0]?.size:undefined)??this.manager?.listElement?.childElementCount??this.host?.manager?.listElement?.childElementCount??this.listElement?.childElementCount??0)}}
window.manager=new PromptManager();manager.configuration={...manager.configuration,prefix:'completion_',containerIdentifier:'completion_prompt_manager',promptOrder:{strategy:'character'},sortableDelay:30};
manager.clearEditForm=()=>{};manager.clearInspectForm=()=>{};
manager.init(manager.configuration,{prompts:[{identifier:'fixture',name:'fixture'}],prompt_order:[]});
manager.activeCharacter={id:1};manager.containerElement=document.getElementById('completion_prompt_manager');
manager.renderPromptManager=async()=>{manager.containerElement.innerHTML='<select id="completion_prompt_manager_footer_append_prompt"><option value="p11">entry 11</option></select><button id="native-append">link</button><ul id="completion_prompt_manager_list"></ul>';manager.listElement=manager.containerElement.querySelector('ul');document.getElementById('native-append').addEventListener('click',manager.handleAppendPrompt)};
manager.tryGenerate=async()=>{};manager.saveServiceSettings=async()=>{window.saves++};window.counts={};manager.tokenHandler={getCounts:()=>counts};manager.log=()=>{};
window.saves=0;window.presetName='A';window.extensionSettings={};
window.loadPreset=(count,name='A')=>{window.presetName=name;const prompts=Array.from({length:count},(_,i)=>({identifier:'p'+i,name:i%50===0?'↓Group'+Math.floor(i/50)+'↓':i%50===49?'↑Group'+Math.floor(i/50)+'↑':i%50===5?'↓Child'+Math.floor(i/50)+'↓':i%50===20?'↑Child'+Math.floor(i/50)+'↑':String.fromCharCode(0x4e00+i%2000)+' entry '+i,content:'prompt '+i,role:'system',system_prompt:false,marker:false}));manager.serviceSettings={prompts,prompt_order:[{character_id:1,order:prompts.map(p=>({identifier:p.identifier,enabled:true}))}]}};
window.actions=new PresetEntryActions({extensionSettings,isGenerating:()=>document.body.dataset.generating==='true',loadApi:async()=>({manager,getPresetName:()=>presetName,confirm:async()=>true})});
window.tokens=new PresetTokenPreview({delay:20,getRows:()=>actions.active?actions.rows():null,loadApi:async()=>({manager,count:async()=>10,model:()=>''})});
window.toggle=new PromptToggleAdapter({importOpenAI:async()=>({promptManager:manager}),isGenerating:()=>document.body.dataset.generating==='true'});
window.guard=new PresetDragGuard();window.draw=async()=>{await manager.renderPromptManager();await manager.renderPromptManagerListItems();manager.makeDraggable()};
window.originals=Object.fromEntries(['render','renderPromptManager','renderPromptManagerListItems','makeDraggable','loadPromptIntoEditForm','clearEditForm'].map(k=>[k,manager[k]]));
window.setup=async count=>{loadPreset(count);await actions.start();await tokens.start();await toggle.start();guard.start();await draw();tokens.track('p10');await tokens.refresh()};
window.setExpanded=()=>{const g=actions.groups;g.setFold(g.context(),[...g.folderNodes.keys()],false);g.foldMotion?.finish()};
window.ready=true;
</script>`;
const server = createServer(async(req,res)=>{
 try{
 let body=assets.get(req.url);
 if(body===undefined&&(/^\/(modules|adapters)\/[\w-]+\.js$/.test(req.url)||req.url==='/style.css')){
 body=await readFile(path.join(sourceRoot,req.url.slice(1)),'utf8');
 if(req.url.endsWith('preset-folder-model.js')||req.url.endsWith('preset-section-boundaries.js')){
 for(const name of ['folderLayout','findPresetSections','removeCrossed'])if(body.includes('export function '+name+'(')){
 body=body.replace('export function '+name+'(','function '+name+'Impl(')+ '\nexport function '+name+'(...args){return globalThis.__presetMeasure("'+name+'",()=>'+name+'Impl(...args),args[0]?.length??0)}\n';
 }
 }
 }
 res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(body??html);
 }catch(e){res.statusCode=500;res.end(String(e))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
const results={sourceRoot,nativeRoot,nativeSha256:createHash('sha256').update(native).digest('hex'),environment:'Headless Chromium, touch viewport 390x900, CPU throttle 4x; synthetic preset, native list/Sortable/Touch Punch; server/tokenizer/template shell stubbed',runs:[]};
try{
 browser=await chromium.launch({headless:true,...(process.env.CLA_BROWSER_EXECUTABLE?{executablePath:process.env.CLA_BROWSER_EXECUTABLE}:{})});
 results.browserVersion=browser.version();
 for(const count of (process.env.CLA_PRESET_COUNTS||'600,1200').split(',').map(Number)){
 const page=await browser.newPage({viewport:{width:390,height:900},hasTouch:true,isMobile:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.addInitScript(()=>{
 const state=window.probe={methods:{},longTasks:[],longFrames:[],mutations:0,scans:0,rects:0,computedStyles:0,widthReads:0};
 window.__presetMeasure=(key,fn,items)=>{const start=performance.now();const finish=()=>{const r=state.methods[key]??={calls:0,ms:0,items:0};r.calls++;r.ms+=performance.now()-start;r.items+=items||0};try{const r=fn();if(r?.then)return r.finally(finish);finish();return r}catch(e){finish();throw e}};
 const idMap=new WeakMap();let seq=0;const id=o=>{if(!idMap.has(o))idMap.set(o,++seq);return idMap.get(o)};
 const listeners=new Map(),add=EventTarget.prototype.addEventListener,remove=EventTarget.prototype.removeEventListener;
 EventTarget.prototype.addEventListener=function(t,fn,opt){if(fn)listeners.set(id(this)+':'+t+':'+id(fn)+':'+!!(typeof opt==='boolean'?opt:opt?.capture),{target:new WeakRef(this),fn:new WeakRef(fn),type:t});return add.call(this,t,fn,opt)};
 EventTarget.prototype.removeEventListener=function(t,fn,opt){if(fn)listeners.delete(id(this)+':'+t+':'+id(fn)+':'+!!(typeof opt==='boolean'?opt:opt?.capture));return remove.call(this,t,fn,opt)};
 const observers=new Set(),NativeMO=MutationObserver;
 window.MutationObserver=class extends NativeMO{constructor(fn){super(fn);this.targets=[];observers.add(new WeakRef(this))}observe(target,opt){this.targets.push(new WeakRef(target));return super.observe(target,opt)}disconnect(){this.targets=[];return super.disconnect()}};
 for(const name of ['ResizeObserver','IntersectionObserver']){const Native=window[name];if(!Native)continue;window[name]=class extends Native{constructor(fn,options){super(fn,options);this.targets=new Set();observers.add(new WeakRef(this))}observe(target,opt){this.targets.add(new WeakRef(target));return super.observe(target,opt)}unobserve(target){for(const ref of this.targets)if(ref.deref()===target)this.targets.delete(ref);return super.unobserve(target)}disconnect(){this.targets.clear();return super.disconnect()}}}
 const timers=new Set(),frames=new Set(),set=window.setTimeout,clear=window.clearTimeout,raf=window.requestAnimationFrame,caf=window.cancelAnimationFrame;
 window.setTimeout=(fn,ms,...args)=>{const key=set(()=>{timers.delete(key);fn(...args)},ms);timers.add(key);return key};window.clearTimeout=key=>{timers.delete(key);return clear(key)};
 window.requestAnimationFrame=fn=>{const key=raf(t=>{frames.delete(key);fn(t)});frames.add(key);return key};window.cancelAnimationFrame=key=>{frames.delete(key);return caf(key)};
 const rect=Element.prototype.getBoundingClientRect;Element.prototype.getBoundingClientRect=function(...args){state.rects++;return rect.apply(this,args)};
 const computed=window.getComputedStyle;window.getComputedStyle=function(...args){state.computedStyles++;return computed.apply(this,args)};
 for(const [prototype,key] of [[Element.prototype,'clientWidth'],[Element.prototype,'scrollWidth']]){const descriptor=Object.getOwnPropertyDescriptor(prototype,key);Object.defineProperty(prototype,key,{...descriptor,get(){state.widthReads++;return descriptor.get.call(this)}})}
 for(const name of ['querySelector','querySelectorAll']){const original=Element.prototype[name];Element.prototype[name]=function(...args){state.scans++;return original.apply(this,args)}}
 for(const type of ['longtask','long-animation-frame'])try{new PerformanceObserver(list=>{for(const e of list.getEntries())(type==='longtask'?state.longTasks:state.longFrames).push({start:e.startTime,ms:e.duration,forced:e.scripts?.reduce((n,s)=>n+(s.forcedStyleAndLayoutDuration||0),0)||0})}).observe({type,buffered:true})}catch{}
 window.resources=()=>({listeners:[...listeners.values()].filter(r=>{const t=r.target.deref();return t&&r.fn.deref()&&(t===window||t===document||t.isConnected)}).length,observers:[...observers].map(r=>r.deref()).filter(o=>(o?.targets.size??o?.targets.length)).length,observerTargets:[...observers].map(r=>r.deref()).reduce((n,o)=>n+((o?.targets.size??o?.targets.length)||0),0),timers:timers.size,frames:frames.size,dom:document.getElementsByTagName('*').length,folders:window.actions?.groups.folderNodes.size,actionNodes:window.actions?.nodes.size,rows:window.actions?.groups.rowMembership.size});
 window.beginProbe=()=>{state.methods={};state.mutations=0;state.scans=0;state.rects=state.computedStyles=state.widthReads=0;state.since=performance.now();state.mo=new NativeMO(records=>state.mutations+=records.length);state.mo.observe(document.getElementById('completion_prompt_manager'),{subtree:true,attributes:true,childList:true,characterData:true})};
 window.finishProbe=()=>{state.mutations+=state.mo.takeRecords().length;state.mo.disconnect();return {ms:performance.now()-state.since,decorationCalls:state.methods['PresetEntryActions.decorate']?.calls||0,methods:state.methods,mutations:state.mutations,scans:state.scans,rects:state.rects,computedStyles:state.computedStyles,widthReads:state.widthReads,longTasks:state.longTasks.filter(e=>e.start>=state.since),longFrames:state.longFrames.filter(e=>e.start>=state.since),resources:resources()}};
 });
 const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});await cdp.send('Performance.enable');
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.ready);
 const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
 const stages=[];
 if(process.env.CLA_PRESET_ROW_REPLACEMENT_ONLY==='1'){
    await page.evaluate(n=>setup(n),count);
    await page.evaluate(async()=>{
        const list=manager.listElement,instance=$(list).sortable('instance');
        const folders=[...actions.groups.folderNodes.values()].map(r=>r.element);
        for(let i=0;i<3;i++){
            await manager.renderPromptManagerListItems();manager.makeDraggable();await new Promise(requestAnimationFrame);
            if($(list).sortable('instance')!==instance)throw Error('list-only refresh reinitialized native sortable');
            if(instance.bindings.get().some(node=>node instanceof Node&&!node.isConnected))throw Error('native bindings retained detached nodes');
            if(Object.values(instance.classesElementLookup).some(nodes=>nodes.get().some(node=>!node.isConnected)))throw Error('native classes retained detached nodes');
            if(folders.some(node=>!node.isConnected))throw Error('unchanged folder DOM was replaced');
        }
        tokens.stop();actions.stop();guard.stop();toggle.stop();
        if(instance.options.handle&&[...list.querySelectorAll('[data-pm-identifier] > .drag-handle')].some(node=>!node.classList.contains('ui-sortable-handle')))throw Error('native handles were not restored');
        for(const [key,native] of Object.entries(originals))if(manager[key]!==native)throw Error('unrestored '+key);
    });
    assert.deepEqual(errors,[]);console.log(count+' rows: 3 same-list replacements reused folders/native instance and released detached registry entries; stop restored native methods/handles');
    await page.close();continue;
 }
 const stage=async(name,fn)=>{const before=await metrics();await page.evaluate(()=>beginProbe());await fn();await page.waitForTimeout(60);const result=await page.evaluate(()=>finishProbe());const after=await metrics();result.duplicateDecorations=Math.max(0,result.decorationCalls-(name==='switch-two-large-presets'?4:1));for(const key of ['LayoutDuration','RecalcStyleDuration','ScriptDuration'])result[key+'Ms']=(after[key]-before[key])*1000;stages.push({name,...result});console.log(count,name,JSON.stringify({methods:result.methods,mutations:result.mutations,scans:result.scans,layout:result.LayoutDurationMs,style:result.RecalcStyleDurationMs,longTasks:result.longTasks.length,resources:result.resources}))};
 await stage('open',()=>page.evaluate(n=>setup(n),count));
 await stage('unchanged-decorate-5',()=>page.evaluate(()=>{for(let i=0;i<5;i++)actions.decorate()}));

 if(process.env.CLA_PRESET_EXPECT_OPTIMIZED==='1')await page.evaluate(()=>{
    const g=actions.groups,prompt=manager.getPromptById('p10'),content=prompt.content,layout=g.renderedLayout;
    g.query='__cla_search_probe__';g.render();if(manager.listElement.querySelector('[data-pm-identifier="p10"]').style.display!=='none')throw Error('search did not hide unmatched row');
    prompt.content='__cla_search_probe__';g.render();if(manager.listElement.querySelector('[data-pm-identifier="p10"]').style.display==='none')throw Error('in-place content edit left stale search');
    if(g.renderedLayout!==layout)throw Error('content-only edit recomputed sections');prompt.content=content;g.query='';g.render();
 });
 await stage('native-refresh',()=>page.evaluate(()=>draw()));
 await stage('expand',()=>page.evaluate(()=>setExpanded()));
 const swipe=async()=>{const node=page.locator('[data-pm-identifier="p10"] .completion_prompt_manager_prompt_name');await node.scrollIntoViewIfNeeded();const r=await node.boundingBox();const p={x:r.x+r.width/2,y:r.y+r.height/2};await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});for(let i=1;i<=8;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:p.x,y:p.y-i*12}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})};
 await stage('scroll',swipe);
 await stage('fast-scroll',async()=>{for(let i=0;i<10;i++){await page.locator('#drawer').evaluate((n,i)=>n.scrollTop=i%2?100:800,i);await page.mouse.wheel(0,i%2?-300:300)}});
 await stage('fold-unfold',()=>page.evaluate(()=>{const g=actions.groups,id=[...g.folderNodes.keys()][0];g.setFold(g.context(),[id],true);g.foldMotion?.finish();g.setFold(g.context(),[id],false);g.foldMotion?.finish()}));
 const groupState=async enabled=>{await page.evaluate(async enabled=>{const g=actions.groups,r=[...g.folderNodes.values()].sort((a,b)=>b.ids.length-a.ids.length)[0];await g.setFolderEnabled(g.context(),r,enabled)},enabled);await page.waitForFunction(enabled=>{const g=actions.groups,r=[...g.folderNodes.values()].sort((a,b)=>b.ids.length-a.ids.length)[0];return r.ids.every(id=>!!manager.getPromptOrderEntry(manager.activeCharacter,id).enabled===enabled)},enabled)};
 await stage('group-disable',()=>groupState(false));
 await stage('group-enable',()=>groupState(true));
 await stage('filter-group-disable',async()=>{await page.evaluate(()=>{actions.groups.filter='disabled';actions.groups.render()});await groupState(false)});
 await stage('filter-group-enable',()=>groupState(true));
 await page.evaluate(()=>{actions.groups.filter='all';actions.groups.render()});
 await stage('native-detach',async()=>{await page.locator('[data-pm-identifier="p11"] .prompt-manager-detach-action').dispatchEvent('click');await page.waitForFunction(()=>!manager.listElement.querySelector('[data-pm-identifier="p11"]'));assert.equal(await page.evaluate(()=>manager.serviceSettings.prompts.some(p=>p.identifier==='p11')),true)});
 await stage('native-append',async()=>{await page.locator('#native-append').dispatchEvent('click');await page.waitForFunction(()=>!!manager.listElement.querySelector('[data-pm-identifier="p11"]'));assert.equal(await page.evaluate(()=>manager.getPromptOrderEntry(manager.activeCharacter,'p11').enabled),false)});
 await stage('native-list-burst',()=>page.evaluate(async()=>{await manager.renderPromptManagerListItems();await manager.renderPromptManagerListItems();manager.makeDraggable()}));
 await stage('name-fit-resize',async()=>{await page.evaluate(()=>{const g=actions.groups;g.saveMeta(g.context(),{...g.meta(g.context()),fitNames:true});g.render()});await page.waitForTimeout(60);for(const width of [350,390,370]){await page.setViewportSize({width,height:900});await page.waitForTimeout(60)}});
 await stage('name-fit-scroll',async()=>{for(const top of [150,500,900]){await page.locator('#drawer').evaluate((n,y)=>n.scrollTop=y,top);await page.waitForTimeout(30)}});
 await stage('name-fit-idle',()=>page.waitForTimeout(200));
 await page.evaluate(()=>{window.fittedOldRow=new WeakRef(manager.listElement.querySelector('[data-pm-identifier]'))});
 await stage('name-fit-replace',()=>page.evaluate(async()=>{await manager.renderPromptManagerListItems();manager.makeDraggable()}));
 await cdp.send('HeapProfiler.collectGarbage');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await cdp.send('HeapProfiler.collectGarbage');
 const fittedRowReleased=await page.evaluate(()=>!fittedOldRow.deref());
 if(process.env.CLA_PRESET_EXPECT_OPTIMIZED==='1')assert.equal(fittedRowReleased,true,'same-list replacement retained an old row after GC');
 await page.evaluate(()=>{const g=actions.groups;g.saveMeta(g.context(),{...g.meta(g.context()),fitNames:false});g.render()});
 await stage('toggle',()=>page.locator('[data-pm-identifier="p10"] .prompt-manager-toggle-action').dispatchEvent('click'));
 await stage('filter-toggle',async()=>{await page.evaluate(()=>{actions.groups.filter='disabled';actions.groups.render()});await page.locator('[data-pm-identifier="p10"] .prompt-manager-toggle-action').dispatchEvent('click')});
 await page.evaluate(()=>{actions.groups.filter='all';actions.groups.render()});
 await stage('select-20',()=>page.evaluate(()=>{actions.selection.enter();for(let i=1;i<=20;i++){actions.selection.selected.add('p'+i);actions.selection.render()}for(let i=1;i<=20;i++){actions.selection.selected.delete('p'+i);actions.selection.render()}actions.selection.exit()}));
 const cycle=async()=>{await page.evaluate(()=>document.getElementById('drawer').classList.replace('openDrawer','closedDrawer'));await page.waitForTimeout(10);await page.evaluate(()=>document.getElementById('drawer').classList.replace('closedDrawer','openDrawer'));await page.waitForTimeout(30)};
 await stage('close-reopen',cycle);
 const lifecycle=[];for(let i=0;i<20;i++){await cycle();if(i===0||i===9||i===19){await cdp.send('HeapProfiler.collectGarbage');lifecycle.push({cycle:i+1,...await page.evaluate(()=>resources())})}}
 const presetLifecycle=[];
 if(process.env.CLA_PRESET_LIFECYCLE==='1') {
    await page.evaluate(()=>{actions.setDebug(true);window.keptList=new WeakRef(manager.listElement);window.keptFolder=new WeakRef(manager.listElement.querySelector('.cla-preset-folder'))});
    for(let i=0;i<10;i++) {
        await page.evaluate(()=>document.getElementById('drawer').classList.replace('openDrawer','closedDrawer'));
        await page.waitForTimeout(10);
        const hidden=await page.evaluate(()=>actions.getLifecycleDiagnostics());
        assert.equal(hidden.active,false);assert.equal(hidden.activeObservers,0);assert.equal(hidden.domReferences,0);
        assert.equal(hidden.pendingTimers,0);assert.equal(hidden.pendingFrames,0);
        await page.evaluate(()=>{const other=document.createElement('div');other.id='extensions-fixture';document.body.append(other);for(let j=0;j<20;j++)other.textContent=String(j);other.remove()});
        await page.waitForTimeout(10);
        assert.deepEqual(await page.evaluate(()=>actions.getLifecycleDiagnostics()),hidden,'unrelated hidden DOM must not cause preset work');
        await page.evaluate(()=>document.getElementById('drawer').classList.replace('closedDrawer','openDrawer'));
        await page.waitForTimeout(10);
        // Drive the browser visibility event/state pair without pretending a
        // synthetic event alone changed document.hidden.
        await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))});
        assert.equal((await page.evaluate(()=>actions.getLifecycleDiagnostics())).domReferences,0);
        await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))});
        await page.waitForTimeout(10);
        presetLifecycle.push({cycle:i+1,...await page.evaluate(()=>actions.getLifecycleDiagnostics())});
    }
    const last=presetLifecycle.at(-1);
    assert.equal(last.initializations,1);assert.equal(last.starts,21);assert.equal(last.stops,20);
    assert.equal(last.decorate,0);assert.equal(last.render,0);assert.equal(last.scans,0);assert.equal(last.nativeListRenders,0);
    await page.evaluate(()=>{
        if(manager.listElement!==keptList.deref()||manager.listElement.querySelector('.cla-preset-folder')!==keptFolder.deref())throw Error('clean return rebuilt view');
        const g=actions.groups,record=[...g.folderNodes.values()][0],before=record.folded;
        record.button.click();g.foldMotion?.finish();if(record.folded===before)throw Error('returned folder lost click listener');
        record.button.click();g.foldMotion?.finish();if(record.folded!==before)throw Error('returned folder failed second toggle');
        manager.listElement.querySelector('[data-cla-preset-action="menu"]').click();
        if(!actions.menu)throw Error('returned row menu lost context');actions.closeMenu();
        g.search.value='prompt 10';g.search.dispatchEvent(new Event('input'));
        if(g.query!=='prompt 10')throw Error('returned search lost listener');
    });
    await page.evaluate(()=>{actions.groups.query='';actions.groups.render();[...actions.groups.folderNodes.values()][0].more.click();document.querySelector('[data-cla-preset-action="folder-disable"]').click()});
    await page.waitForFunction(()=>{const g=actions.groups,r=[...g.folderNodes.values()][0];return r && r.ids.every(id=>!actions.context().order.find(item=>item.identifier===id).enabled) && manager.listElement.querySelector('[data-pm-identifier="p0"]').classList.contains('completion_prompt_manager_prompt_disabled')});
    await page.evaluate(()=>{[...actions.groups.folderNodes.values()][0].more.click();document.querySelector('[data-cla-preset-action="folder-enable"]').click()});
    await page.waitForFunction(()=>{const g=actions.groups,r=[...g.folderNodes.values()][0];return r && r.ids.every(id=>actions.context().order.find(item=>item.identifier===id).enabled) && !manager.listElement.querySelector('[data-pm-identifier="p0"]').classList.contains('completion_prompt_manager_prompt_disabled')});
    await page.evaluate(()=>{actions.groups.query='prompt 10';actions.groups.render()});
    // Filtering/folding must work after indexes have been released, and full
    // disable while hidden must restore native display/styles/controls.
    await page.evaluate(()=>document.getElementById('drawer').classList.replace('openDrawer','closedDrawer'));
    await page.waitForTimeout(10);
    await page.evaluate(()=>{actions.stop();if(manager.listElement.querySelector('.cla-preset-folder, [data-cla-preset-action], [data-cla-preset-filtered], .cla-preset-fold-hidden'))throw Error('hidden disable left display artifacts')});
    const stopped=await page.evaluate(()=>actions.getLifecycleDiagnostics());
    assert.equal(stopped.domReferences,0);assert.equal(stopped.visibilityObservers,0);
    await page.evaluate(async()=>{await actions.start();document.getElementById('drawer').classList.replace('closedDrawer','openDrawer')});
    await page.waitForTimeout(10);
 }

 await page.evaluate(()=>{window.previousPrompts=new WeakRef(manager.serviceSettings.prompts);window.previousOrder=new WeakRef(actions.context().order)});
 await stage('switch-preset',()=>page.evaluate(async n=>{loadPreset(n,'B');await draw()},count));
 await page.evaluate(()=>{const refs=[];window.switchRefs=refs;refs.push(new WeakRef(manager.listElement),new WeakRef(manager.listElement.querySelector('[data-pm-identifier]')));return undefined});
 await stage('switch-two-large-presets',async()=>{for(const name of ['A','B','A','B']){await page.evaluate(async({n,name})=>{loadPreset(n,name);await draw()},{n:count,name});await page.waitForTimeout(30)}});
 await cdp.send('HeapProfiler.collectGarbage');
 const oldDomReleased=await page.evaluate(()=>switchRefs.every(ref=>!ref.deref()));
 assert.equal(oldDomReleased,true,'switched list/rows must collect after GC');
 const oldScopeReleased=await page.evaluate(()=>!previousPrompts.deref()&&!previousOrder.deref());
 assert.equal(oldScopeReleased,true,'switching presets must release old prompt/order arrays');
 if(process.env.CLA_PRESET_LIFECYCLE==='1') assert.equal(await page.evaluate(()=>!keptList.deref()&&!keptFolder.deref()),true,'replaced list/folder must collect after GC');
 if(process.env.CLA_PRESET_EXPECT_OPTIMIZED==='1') {
    await page.evaluate(()=>{setExpanded();window.dragOrder=JSON.stringify(actions.context().order)});
    const handle=page.locator('[data-pm-identifier="p10"] > .drag-handle');await handle.scrollIntoViewIfNeeded();const box=await handle.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForTimeout(50);await page.mouse.move(box.x+box.width/2,box.y+box.height/2+45,{steps:4});
    await page.evaluate(()=>{const s=$(manager.listElement).sortable('instance');if(!s.dragging)throw Error('native drag did not start');if(!s.items.some(i=>i.width>0&&i.height>0&&Number.isFinite(i.top)))throw Error('native drag positions missing');actions.groups.groupedDrag.cancel()});
    await page.mouse.up();assert.equal(await page.evaluate(()=>JSON.stringify(actions.context().order)===dragOrder),true,'cancelled native drag changed order');
 }
 await stage('generating-open', async () => {
    await page.evaluate(() => {
        document.body.dataset.generating = 'true';
        document.getElementById('drawer').classList.replace('openDrawer', 'closedDrawer');
        manager.render(false);
    });
    await page.waitForFunction(() => !actions.active && actions.panelAdapter.dirty);
    await page.evaluate(() => {
        document.getElementById('drawer').classList.replace('closedDrawer', 'openDrawer');
    });
    await page.waitForFunction(() => actions.active);
    await page.evaluate(() => {
        const list = manager.listElement;
        const button = list.querySelector('.cla-preset-folder .cla-preset-fold-toggle');
        const previous = button.getAttribute('aria-expanded');
        const order = JSON.stringify(actions.context().order);
        const savesBefore = window.saves;
        button.click();
        if (button.getAttribute('aria-expanded') === previous) throw Error('folder did not toggle during generation');
        button.click();
        if (button.getAttribute('aria-expanded') !== previous) throw Error('folder did not toggle back during generation');
        if (manager.listElement !== list || !actions.panelAdapter.dirty) throw Error('native rebuild ran during generation');
        if (JSON.stringify(actions.context().order) !== order || window.saves !== savesBefore) throw Error('fold changed preset contents');
        document.body.dataset.generating = 'false';
    });
    await page.waitForFunction(() => !actions.panelAdapter.dirty);
 });
 await stage('token-preview',()=>page.evaluate(async()=>{tokens.track('p10');await tokens.refresh()}));
 await stage('stop',()=>page.evaluate(()=>{tokens.stop();actions.stop();guard.stop();toggle.stop()}));
 const restored=await page.evaluate(()=>Object.fromEntries(Object.entries(originals).map(([k,v])=>[k,manager[k]===v])));
 assert.ok(Object.values(restored).every(Boolean),JSON.stringify(restored));
 await page.evaluate(async()=>{
    if($.ui.sortable.prototype.refreshPositions!==nativePositionMethod)throw Error('native positions method was not restored');
    if($.ui.sortable.prototype._setHandleClassName!==nativeHandleClassMethod)throw Error('native prototype was not restored');
    await tokens.start();const wrapper=manager.renderPromptManagerListItems;
    for(let i=0;i<5;i++){await actions.start();if(manager.renderPromptManagerListItems!==wrapper)throw Error('wrapper stacked during enable');actions.stop();if(manager.renderPromptManagerListItems!==wrapper)throw Error('out-of-order disable replaced token hook')}
    tokens.stop();
    for(const [key,native] of Object.entries(originals))if(manager[key]!==native)throw Error('unrestored '+key);
 });
 assert.deepEqual(errors,[]);
 if(process.env.CLA_PRESET_EXPECT_OPTIMIZED==='1'){
    for(const name of ['group-disable','group-enable','filter-group-enable'])assert.equal(stages.find(s=>s.name===name).methods['PromptManager.renderPromptManagerListItems'],undefined,name+' rebuilt list');
    assert.equal(stages.find(s=>s.name==='native-list-burst').methods['PresetEntryActions.decorate'].calls,1);
    assert.equal(stages.find(s=>s.name==='name-fit-idle').methods['PresetNameFit.fit'],undefined);
    const unchanged=stages.find(s=>s.name==='unchanged-decorate-5');assert.equal(unchanged.mutations,0);assert.equal(unchanged.scans,0);assert.equal(unchanged.methods.folderLayout,undefined);
    for(const name of ['scroll','fast-scroll']){const current=stages.find(s=>s.name===name);assert.equal(current.methods['PresetEntryGroups.render'],undefined);assert.equal(current.methods.folderLayout,undefined)}
    assert.equal(stages.find(s=>s.name==='toggle').methods['PromptManager.renderPromptManagerListItems'],undefined);
    assert.equal(stages.find(s=>s.name==='select-20').scans,0);
    for(const key of ['listeners','observers','observerTargets','timers','frames','dom'])assert.equal(new Set(lifecycle.map(r=>r[key])).size,1,'growing '+key);
 }

 results.runs.push({count,stages,lifecycle,presetLifecycle,restored,oldScopeReleased,oldDomReleased,fittedRowReleased});await page.close();
 }
 if(process.argv[3])await writeFile(process.argv[3],JSON.stringify(results,null,2)+'\n');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
