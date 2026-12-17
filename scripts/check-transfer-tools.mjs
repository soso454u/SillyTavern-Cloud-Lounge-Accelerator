// Isolated browser fixtures: real transfer/controller modules, simulated native
// repositories, popups and storage. Never contacts a user's server or writes
// the optional local world-book fixture (CLA_WORLD_FIXTURE).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const {chromium}=createRequire(import.meta.url)('playwright');
const worldFixture = process.env.CLA_WORLD_FIXTURE ? JSON.parse(await readFile(process.env.CLA_WORLD_FIXTURE, 'utf8')) : null;
const assets=new Map(await Promise.all(['utils/copy-diagnostic-text.js','utils/device-profile.js','modules/interaction-diagnostics.js','modules/diagnostic-source.js','client-core.js','modules/transfer-menu.js','modules/transfer-tools.js','modules/content-transfer.js','modules/auto-connect.js','utils/transfer-drag.js','utils/press-sweep-selection.js','utils/regex-collections.js','utils/transfer-editor-style.js','utils/transfer-reader-stats.js','utils/transfer-list-model.js','style.css'].map(async path=>['/'+path,await readFile(new URL('../'+path,import.meta.url),'utf8')])));
const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
// Emulate a browser with the old unversioned CSS cached. The native manifest
// loader must request the new versioned URL to get the matching four controls.
assets.set('/'+manifest.css,await readFile(new URL('../'+manifest.css.split('?')[0],import.meta.url),'utf8'));
assets.set('/transfer.css','export default '+JSON.stringify(await readFile(new URL('../transfer.css',import.meta.url),'utf8'))+';');
assets.set('/style.css','.cla-transfer-item{display:grid;grid-template-columns:18px minmax(0,1fr) 28px}');
assets.set('/world-info.js',`
export const world_names=['世界书 A','世界书 B'];export const worldInfoCache=new Map();
export async function loadWorldInfo(name){if(worldInfoCache.has(name))return structuredClone(worldInfoCache.get(name));const data=await (await fetch('/api/worldinfo/get',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})})).json();worldInfoCache.set(name,data);return structuredClone(data)}
export async function saveWorldInfo(name,data){worldInfoCache.set(name,data);await fetch('/api/worldinfo/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,data})})}export function reloadEditor(){}
export async function deleteWorldInfo(name){const response=await fetch('/api/worldinfo/delete',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'fixture'},body:JSON.stringify({name})});if(!response.ok)return false;worldInfoCache.delete(name);world_names.splice(world_names.indexOf(name),1);return true;}
`);
// Simulates the native exported parser, including comma-bearing regex tokens.
function splitKeywordsAndRegexes(input) {
 window.keywordParseCalls = (window.keywordParseCalls || 0) + 1;
 return (input.match(/\s*\/(?:\\.|[^/])*\/[a-z]*|[^,]+/g) || []).map(value => value.trim()).filter(Boolean);
}
assets.set('/world-info.js', assets.get('/world-info.js') + '\nexport ' + splitKeywordsAndRegexes.toString());
assets.set('/preset-manager.js',`
const settings={extensions:{other:'keep',regex_scripts:[]}};
const presets={P1:{temperature:0.8,prompts:[{identifier:'custom-on',name:'已开启提示词',content:'preserve',role:'system',injection_depth:4},{identifier:'custom-off',name:'未开启提示词',content:'disabled text'},{identifier:'chatHistory',name:'过往信息',marker:true}],prompt_order:[{character_id:100001,order:[{identifier:'custom-on',enabled:true},{identifier:'custom-off',enabled:false},{identifier:'chatHistory',enabled:true}]}],extensions:{other:'A',regex_scripts:[{id:'p1',scriptName:'预设规则',findRegex:'/P/g',replaceString:'PP',placement:[1,2],disabled:true,unknown:42}]}},P2:{temperature:0.2,prompts:[{identifier:'target-prompt',content:'target'}],prompt_order:[{character_id:100001,order:[{identifier:'target-prompt',enabled:true}]}],extensions:{other:'B',regex_scripts:[]}}};
export const manager={getAllPresets:()=>Object.keys(presets),getCompletionPresetByName:name=>presets[name],getSelectedPresetName:()=> 'P0',getPresetList:()=>({settings}),readPresetExtensionField:({name})=>presets[name]?.extensions.regex_scripts,
savePreset:async(name,preset,{skipUpdate}={})=>{if(!skipUpdate)throw Error('must not switch presets');const response=await fetch('/api/presets/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,apiId:'openai',preset})});if(!response.ok)throw Error('preset save failed')},
writePresetExtensionField:async({name,value})=>{presets[name].extensions.regex_scripts=value;const response=await fetch('/api/presets/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,apiId:'openai',preset:presets[name]})});if(!response.ok)throw Error('preset save failed')}};
export const getPresetManager=id=>!id||id==='openai'?manager:null;window.presetFixtures=presets;
`);
assets.set('/tokenizers.js', 'export async function getTokenCountAsync(text) { (window.tokenizedReaderText ??= []).push(text); return text.length; }');
assets.set('/openai.js','export const promptManager = {render(){}}');
assets.set('/popup.js',`
export const POPUP_TYPE={TEXT:1,CONFIRM:2};export const POPUP_RESULT={AFFIRMATIVE:1};
export class Popup{
constructor(content,type,text,options){this.content=content;this.options=options;this.onClose=options.onClose;this.dialog=document.createElement('dialog');this.dialog.className='fixture-popup popup';this.dlg=this.dialog;const body=document.createElement('div');body.className='popup-body';const wrapper=document.createElement('div');wrapper.className='popup-content';this.buttonControls=document.createElement('div');this.buttonControls.className='popup-controls';wrapper.append(content);body.append(wrapper,this.buttonControls);this.dialog.append(body);const close=document.createElement('button');close.id='fixture-close';close.textContent='关闭';close.className='menu_button';close.onclick=()=>this.complete(0);this.buttonControls.append(close);if(type===2){close.dataset.editorCancel='';close.textContent='取消';const save=document.createElement('button');save.textContent='保存';save.className='menu_button';save.dataset.editorSave='';save.onclick=()=>this.complete(1);this.buttonControls.append(save)}this.dialog.oncancel=e=>{e.preventDefault();this.complete(0)}}
show(){document.body.append(this.dialog);this.dialog.showModal();return new Promise(r=>this.resolve=r)}
async complete(value){this.result=value;if(await this.options.onClosing?.(this)===false)return;await this.onClose?.(this);this.dialog.close();this.dialog.remove();this.resolve?.(value)}
static show={confirm:async(header,content)=>{window.confirmations++;const dialog=document.createElement('dialog');dialog.id='confirm-transfer';dialog.append(content);document.body.append(dialog);dialog.showModal();return new Promise(resolve=>{for(const [id,text,value]of [['approve','确认',1],['cancel','取消',0]]){const button=document.createElement('button');button.id=id;button.textContent=text;button.className='menu_button';button.onclick=()=>{dialog.close();dialog.remove();resolve(value)};dialog.append(button)};dialog.oncancel=e=>{e.preventDefault();dialog.remove();resolve(null)}})}};
}
`);
assets.set('/secrets.js',`export const SECRET_KEYS={CUSTOM:'custom'};export let secret_state={custom:[{id:'a',active:true}]};export const resolveSecretKey=()=> 'custom';export function rotate(id){secret_state={custom:[{id,active:true}]};}`);
const rule=id=>({id,scriptName:id==='r1'?'01 | 社交动态 | 正文':id==='r2'?'02 | 社交动态 | 标题':'同名角色规则',findRegex:'/abc/g',replaceString:'<div>$1</div>',disabled:true,placement:[1,2],unknown:{keep:true}});
let worlds,cards,savedPresets,writes,fail;
const reset=()=>{worlds={'世界书 A':{entries:{0:{uid:0,comment:'<img src=x onerror=window.injected=true>',content:'世界条目正文',key:['关键词'],disable:true,position:4,depth:8,unknown:42},1:{uid:1,comment:'第二条',content:'搜索内容',key:['甲'],constant:true}},extensions:{keep:true}},'世界书 B':{entries:{0:{uid:0,comment:'已有条目',content:'不能覆盖',displayIndex:5}},extensions:{target:true}}};for(let i=2;i<16;i++)worlds['世界书 A'].entries[i]={uid:i,comment:'其他条目 '+i,content:'用于检查正常上下滑动',vectorized:i===2};if(worldFixture)worlds['世界书 A']=structuredClone(worldFixture);cards={'A.png':{avatar:'A.png',data:{extensions:{regex_scripts:[rule('r1'),rule('r2')],other:42}}},'B.png':{avatar:'B.png',data:{extensions:{regex_scripts:[rule('existing')],other:77}}}};savedPresets={};writes=[];fail=null};reset();
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${manifest.css}"><style>
*{box-sizing:border-box}body{font:15px sans-serif;background:#c8dbea;color:#202c36;--SmartThemeBorderColor:#7895;--SmartThemeBodyColor:#202c36}.menu_button,.text_pole{font:inherit;color:inherit;border:1px solid #9aabb8;border-radius:8px;background:#eff6facc;padding:6px}.fixture-popup{width:680px;max-width:calc(100vw - 20px);max-height:calc(100vh - 24px);overflow:auto;border:1px solid #bccddd;border-radius:18px;background:#e8f1f9;padding:16px}#confirm-transfer{max-width:calc(100vw - 20px);border-radius:12px}dialog::backdrop{background:#1235}.cla-transfer-list{max-height:35vh}.cla-transfer-editor .menu_button{width:1.5em}.cla-transfer-editor{--SmartThemeBlurTintColor:rgba(151,171,191,.2)}.cla-transfer-keywords{display:block}.cla-transfer-keywords textarea{height:180px}dialog:not(.fixture-popup):not(#confirm-transfer){width:fit-content;height:fit-content;max-width:400px;margin:auto;background:white}.fa-eye::before{content:"◉"}#extensionsMenu{padding:12px}.list-group-item{cursor:pointer;padding:8px}
</style><div id="extensionsMenu"></div><input id="custom_api_url_text" value="https://example.invalid/v1"><select id="chat_completion_source"><option value="custom">custom</option></select><button id="api_button_openai" class="api_button">连接</button><button class="api_loading">取消连接</button>
<script type="module">
import{TransferMenu}from'/modules/transfer-menu.js';import{AutoConnectController}from'/modules/auto-connect.js';import*as secrets from'/secrets.js';import*as worlds from'/world-info.js';
window.events=new Map();window.scriptApi={main_api:'openai',online_status:'no_connection',this_chid:0,characters:[{avatar:'A.png',name:'角色 A',data:{extensions:{regex_scripts:[]}}},{avatar:'B.png',name:'角色 B',data:{extensions:{regex_scripts:[]}}}],getRequestHeaders:()=>({'Content-Type':'application/json','X-CSRF-Token':'fixture'}),saveSettingsDebounced(){},event_types:{SECRET_ROTATED:'rotate',SECRET_WRITTEN:'write',SECRET_DELETED:'delete',GENERATION_ENDED:'end',GENERATION_STOPPED:'stop'},eventSource:{on:(e,f)=>events.set(e,f),removeListener:e=>events.delete(e)}};
window.notices=[];window.confirmations=0;window.connects=0;window.toastr=Object.fromEntries(['success','warning','error'].map(level=>[level,message=>notices.push({level,message})]));
window.transferMenu=new TransferMenu({scriptApi,onRegexSaved:()=>window.regexDirty=(window.regexDirty||0)+1});transferMenu.configure({transferWandShortcut:true});transferMenu.start();
Object.defineProperty(window,'tools',{get:()=>transferMenu.tools});
window.auto=new AutoConnectController({scriptApi,delay:40});document.querySelector('#api_button_openai').onclick=()=>{connects++;scriptApi.online_status='online'};
window.rotate=id=>{secrets.rotate(id);scriptApi.online_status='no_connection';events.get('rotate')?.('custom')};
window.resetWorldCache=()=>worlds.worldInfoCache.clear();await auto.start();window.ready=true;
</script>`;
const server=createServer(async(req,res)=>{
 if(req.url==='/fixture/reset'){reset();res.end('{}');return}
 if(req.url==='/fixture/state'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({worlds,cards,savedPresets,writes}));return}
 if(req.url.startsWith('/fixture/fail/')){fail=decodeURIComponent(req.url.slice('/fixture/fail/'.length));res.end('{}');return}
 if(req.url.startsWith('/api/')){
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');res.setHeader('Content-Type','application/json');
  if(req.url.endsWith('/edit')||req.url.endsWith('merge-attributes')||req.url.endsWith('/save')||req.url.endsWith('/delete')){
   writes.push({url:req.url,body,csrf:req.headers['x-csrf-token']});
   if(fail===(body.name||body.avatar)){res.writeHead(503);res.end('{}');return}
  }
  if(req.url==='/api/worldinfo/get')res.end(JSON.stringify(worlds[body.name]));
  else if(req.url==='/api/worldinfo/edit'){worlds[body.name]=body.data;res.end('{"ok":true}')}
  else if(req.url==='/api/worldinfo/delete'){delete worlds[body.name];res.end('{"ok":true}')}
  else if(req.url==='/api/characters/get')res.end(JSON.stringify(cards[body.avatar_url]));
  else if(req.url==='/api/characters/merge-attributes'){cards[body.avatar].data.extensions.regex_scripts=body.data.extensions.regex_scripts;res.end('{}')}
  else if(req.url==='/api/presets/save'){savedPresets[body.name]=body.preset;res.end(JSON.stringify({name:body.name}))}
  else{res.writeHead(404);res.end('{}')};return;
 }
 const pathname=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Content-Type',(pathname.endsWith('.js')||pathname==='/transfer.css')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html');res.end(assets.get(req.url)??html);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.CLA_BROWSER_EXECUTABLE?{executablePath:process.env.CLA_BROWSER_EXECUTABLE}:{})});
 for(const mobile of process.env.CLA_MOBILE_ONLY?[true]:[false,true]){
  reset();const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:900},hasTouch:mobile,isMobile:mobile});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const transferRequests=[];page.on('request',request=>{if(new URL(request.url()).pathname==='/modules/transfer-tools.js')transferRequests.push(request.url());});
  await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.ready&&connects===1);
  await page.evaluate(()=>rotate('b'));await page.waitForFunction(()=>connects===2);await page.evaluate(()=>{scriptApi.online_status='no_connection';rotate('c');document.querySelector('.api_loading').click()});await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>connects),2,'manual cancel stops queued auto connect');
  const press=async locator=>{ if(await locator.getAttribute('role')==='checkbox') locator=locator.locator('.cla-transfer-item-name'); return mobile?locator.tap():locator.click(); };const action=name=>page.locator('[data-cla-transfer-action="'+name+'"]');const field=name=>page.locator('[data-cla-transfer-field="'+name+'"]');
  const selected=id=>page.locator('.cla-transfer-source-list [data-cla-transfer-id="'+id+'"]');const state=()=>page.evaluate(async()=>await(await fetch('/fixture/state')).json());
  const checkRowLayout=async()=>{
    const layout=await page.locator('.cla-transfer-source-list .cla-transfer-item').first().evaluate(row=>{
      const controls=[...row.children].map(node=>{const r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}});
      const eye=row.querySelector('.cla-transfer-eye'),style=getComputedStyle(eye);
      return{controls,row:row.getBoundingClientRect().toJSON(),background:style.backgroundColor,border:style.borderTopWidth,radius:getComputedStyle(row).borderRadius};
    });
    const [handle,name,eye]=layout.controls;
    assert.ok(name.x>=handle.x+handle.width&&eye.x>=name.x+name.width-1,'checkbox, left handle, name and eye stay in a single row');
    for(const control of layout.controls)assert.ok(Math.abs(control.y+control.height/2-(layout.row.y+layout.row.height/2))<2,'all controls remain vertically aligned');
    assert.equal(layout.background,'rgba(0, 0, 0, 0)','eye has no white button background');assert.equal(layout.border,'0px');assert.ok(parseFloat(layout.radius)>=8,'entry uses a rounded native-style card');
  };
  const cdp=mobile?await page.context().newCDPSession(page):null;
  const drag=async(id,end='drop')=>{
   const handle=page.locator('.cla-transfer-source-list [data-cla-transfer-drag="'+id+'"]');await handle.scrollIntoViewIfNeeded();
   await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading);
   const from=await handle.boundingBox(),to=await page.locator('.cla-transfer-dropzone').boundingBox();
   const start={x:from.x+from.width/2,y:from.y+from.height/2},finish=end==='outside'?{x:start.x+12,y:start.y+10}:{x:to.x+to.width/2,y:to.y+45};
   if(mobile){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...start,id:1}]});for(let i=1;i<=8;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x+(finish.x-start.x)*i/8,y:start.y+(finish.y-start.y)*i/8,id:1}]});
    if(end==='cancel')await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});else await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   }else{await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(finish.x,finish.y,{steps:8});if(end==='cancel')await page.keyboard.press('Escape');await page.mouse.up();}
  };
  const dragPrompt = async (fromSide, id, toSide, anchor, before) => {
    const handle = page.locator(`.cla-transfer-${fromSide}-list [data-cla-transfer-drag="${id}"]`);
    const row = page.locator(`.cla-transfer-${toSide}-list [data-cla-transfer-id="${anchor}"]`);
    await handle.scrollIntoViewIfNeeded();
    await row.scrollIntoViewIfNeeded();
    const from = await handle.boundingBox(), to = await row.boundingBox();
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const end = { x: to.x + to.width / 2, y: to.y + to.height * (before ? 0.3 : 0.7) };
    if (mobile) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 7 }] });
      for (let index = 1; index <= 8; index++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
          x: start.x + (end.x - start.x) * index / 8, y: start.y + (end.y - start.y) * index / 8, id: 7,
        }] });
      }
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 8 });
    }
    const marker = before ? '.cla-transfer-insert-before' : '.cla-transfer-insert-after';
    await page.locator(`[data-cla-transfer-id="${anchor}"]${marker}`).waitFor();
    if (mobile) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    else await page.mouse.up();
  };
  const sweep=async(fromId,toId)=>{
    const name=id=>page.locator('.cla-transfer-source-list [data-cla-transfer-id="'+id+'"] .cla-transfer-item-name');
    await name(fromId).scrollIntoViewIfNeeded();await name(toId).scrollIntoViewIfNeeded();
    const a=await name(fromId).boundingBox(),b=await name(toId).boundingBox();const start={x:a.x+a.width/2,y:a.y+a.height/2},end={x:b.x+b.width/2,y:b.y+b.height/2};
    if(mobile){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...start,id:9}]});await page.waitForTimeout(480);for(let i=1;i<=6;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x+(end.x-start.x)*i/6,y:start.y+(end.y-start.y)*i/6,id:9}]});await page.waitForTimeout(16);}await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
    else{await page.mouse.move(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:6});await page.mouse.up();}
  };
  assert.equal(await page.locator('#cla-transfer-styles').count(),0);
  assert.equal(transferRequests.length,0,'the wand entry does not download the transfer implementation');
  if(process.env.CLA_READER_COPY_SMOKE === '1') {
    await page.evaluate(async () => {
      const {Popup,POPUP_TYPE} = await import('/popup.js');
      const host = document.createElement('div');
      host.append(document.getElementById('extensionsMenu'));
      window.settingsPopup = new Popup(host,POPUP_TYPE.TEXT,'',{});
      void settingsPopup.show();
      window.parentBackdrop = getComputedStyle(settingsPopup.dlg,'::backdrop').backgroundColor;
    });
  }
  await press(page.locator('#cla-transfer-menu'));await selected('0').waitFor();
  assert.equal(transferRequests.length,1,'the first click loads the transfer implementation once');assert.equal(await page.locator('.cla-transfer-item img').count(),0);
  if(process.env.CLA_READER_COPY_SMOKE === '1') {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copiedReader = text; } } });
    });
    const before = await page.evaluate(() => JSON.stringify({data:tools.sourceData, ids:[...tools.selected]}));
    const frame = await page.locator('.cla-transfer-tool').evaluate(el=>({width:el.closest('dialog').getBoundingClientRect().width,height:el.closest('dialog').getBoundingClientRect().height}));
    await press(page.locator('[data-cla-transfer-pane="source"] [data-cla-transfer-action="reader"]'));
    const reader = page.locator('.cla-transfer-reader');
    await reader.waitFor();
    assert.equal(await page.locator('dialog.cla-transfer-underlay').count(), 2);
    assert.equal(await page.locator('dialog.cla-transfer-underlay').first().evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await reader.locator('article').count(), 20);
    await press(reader.locator('.cla-transfer-pagination').getByRole('button',{name:'下一页',exact:true}));
    const expected = await page.evaluate(async () => {
      const { transferItems } = await import('/modules/content-transfer.js');
      const data = await tools.repository.read(tools.refFor('source'));
      return transferItems('world',data).sort((a,b)=>(a.value.displayIndex??0)-(b.value.displayIndex??0));
    });
    await reader.getByRole('button',{name:'复制筛选内容',exact:true}).click();
    await reader.getByRole('status').getByText(`已复制 ${expected.length} 项`,{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>copiedReader), expected.map(item=>item.value.content??'').join('\n\n'));
    await reader.locator('[data-filter="green"]').click();
    const green = expected.filter(item=>!item.value.disable&&!item.value.constant&&!item.value.vectorized);
    await reader.getByRole('button',{name:'复制筛选内容',exact:true}).click();
    await reader.getByRole('status').getByText(`已复制 ${green.length} 项`,{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>copiedReader), green.map(item=>item.value.content??'').join('\n\n'));
    await reader.getByRole('button',{name:'关闭',exact:true}).click();
    await reader.waitFor({state:'detached'});
    assert.equal(await page.locator('.cla-transfer-underlay').count(),1);
    assert.equal(await page.evaluate(() => JSON.stringify({data:tools.sourceData, ids:[...tools.selected]})),before);
    assert.deepEqual(await page.locator('.cla-transfer-tool').evaluate(el=>({width:el.closest('dialog').getBoundingClientRect().width,height:el.closest('dialog').getBoundingClientRect().height})),frame);
    const columns = await page.locator('.cla-transfer-pane').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().x));
    assert.ok(columns[1] > columns[0], 'both desktop and phone keep side-by-side panes');
    await field('kind').selectOption('prompt');
    await page.waitForFunction(()=>tools.refFor('source')?.kind==='prompt' && !tools.loading);
    await press(page.locator('[data-cla-transfer-pane="source"] [data-cla-transfer-action="reader"]'));
    await reader.waitFor();
    await reader.getByRole('button',{name:'复制筛选内容',exact:true}).click();
    await reader.getByRole('status').getByText('已复制 2 项',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>copiedReader),'preserve\n\n');
    await reader.locator('[data-filter="disabled"]').click();
    await reader.getByRole('button',{name:'复制筛选内容',exact:true}).click();
    await reader.getByRole('status').getByText('已复制 1 项',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>copiedReader),'disabled text');
    assert.deepEqual(writes, []);
    await page.evaluate(()=>transferMenu.stop());
    assert.equal(await page.locator('.cla-transfer-underlay').count(),0);
    assert.equal(await page.evaluate(()=>getComputedStyle(settingsPopup.dlg,'::backdrop').backgroundColor===parentBackdrop),true);
    await page.evaluate(()=>settingsPopup.complete(0));
    assert.deepEqual(errors,[]);
    console.log('Reader cross-page copy, source preservation and local backdrop smoke passed: '+(mobile?'touch':'desktop'));
    await page.close();
    continue;
  }
  if(process.env.CLA_TRANSFER_SMOKE === '1') {
    await field('kind').selectOption('character');
    await selected('r1').waitFor();
    const group = page.locator('.cla-transfer-source-list [data-cla-transfer-collection="社交动态"]');
    const disclosure = group.locator('summary .cla-transfer-disclosure');
    await press(group.locator('.cla-transfer-group-name'));
    assert.ok(await selected('r1').isChecked());
    await press(disclosure);
    await selected('r1').waitFor({ state: 'detached' });
    assert.equal(await group.locator('.cla-transfer-item').count(), 0, 'collapsed groups have no entry rows');
    assert.equal(await page.evaluate(() => tools.renderedRows.source.has('r1')), false);
    await press(disclosure);
    await selected('r1').waitFor();
    assert.ok(await selected('r1').isChecked(), 'selection survives unmount and reopen');
    await press(selected('r1').locator('[data-cla-transfer-view]'));
    await page.locator('#cla-transfer-editor-style').waitFor({ state: 'attached' });
    await page.locator('dialog:has(#cla-transfer-editor) [data-editor-cancel]').click();
    await page.locator('#cla-transfer-editor-style').waitFor({ state: 'detached' });
    await page.evaluate(()=>transferMenu.configure({transferWandShortcut:false}));
    assert.equal(await page.locator('#cla-transfer-menu').count(),0);
    assert.equal(await page.locator('.cla-transfer-tool').count(),1,'hiding shortcut leaves the window open');
    await page.locator('dialog.fixture-popup #fixture-close').click();
    await page.locator('.cla-transfer-tool').waitFor({state:'detached'});
    await page.locator('#cla-transfer-styles').waitFor({state:'detached'});
    await page.evaluate(()=>{void transferMenu.open()});
    await selected('0').waitFor();
    assert.equal(await page.locator('#cla-transfer-menu').count(),0,'settings path works without a shortcut');
    await page.evaluate(()=>{transferMenu.configure({transferWandShortcut:true});transferMenu.start();transferMenu.start()});
    assert.equal(await page.locator('#cla-transfer-menu').count(),1);
    await page.evaluate(()=>transferMenu.stop());
    await page.locator('dialog').waitFor({state:'detached'});
    await page.locator('#cla-transfer-styles').waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    console.log('Transfer entry smoke passed: '+(mobile?'touch':'desktop'));
    await page.close();
    continue;
  }

  if(worldFixture){
    await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading);
    const allIds=Object.keys(worldFixture.entries), first=allIds[0], last=allIds.at(-1);
    const pane=page.locator('[data-cla-transfer-pane="source"]');
    const pager=pane.locator('.cla-transfer-pagination');
    assert.equal(await pane.locator('.cla-transfer-item').count(),40);
    const fits=await pane.evaluate(pane=>{
      const bounds=pane.getBoundingClientRect();
      return [...pane.querySelector('.cla-transfer-pagination').children].every(node=>{
        const rect=node.getBoundingClientRect();return rect.left>=bounds.left&&rect.right<=bounds.right;
      });
    });
    assert.equal(fits,true,'pagination controls fit the mobile pane');
    if(mobile&&process.env.CLA_WORLD_SCREENSHOT)await page.screenshot({path:process.env.CLA_WORLD_SCREENSHOT});
    await press(selected(first));
    await press(pager.getByRole('button',{name:'下一页',exact:true}));
    assert.equal(await pane.locator('.cla-transfer-item').count(),40);
    assert.equal(await page.evaluate(()=>tools.selected.size),1);
    await press(pager.getByRole('button',{name:'上一页',exact:true}));
    assert.equal(await selected(first).getAttribute('aria-checked'),'true');
    await press(action('all'));
    assert.equal(await page.evaluate(()=>tools.selected.size),allIds.length,'all results includes off-page entries');
    await press(action('clear'));
    await page.locator('[data-cla-transfer-source-search]').fill('"uid":'+worldFixture.entries[last].uid+',');
    await page.waitForFunction(id=>document.querySelectorAll('.cla-transfer-source-list .cla-transfer-item').length===1&&document.querySelector('.cla-transfer-source-list .cla-transfer-item')?.dataset.claTransferId===id,last);
    await page.locator('[data-cla-transfer-source-search]').fill('');
    await page.waitForFunction(()=>document.querySelectorAll('.cla-transfer-source-list .cla-transfer-item').length===40);
    const fullReader=page.locator('.cla-transfer-reader');
    await press(pane.locator('[data-cla-transfer-action="reader"]'));
    assert.equal(await fullReader.locator('article').count(),20);
    await press(fullReader.locator('.cla-transfer-pagination').getByRole('button',{name:'下一页',exact:true}));
    assert.equal(await fullReader.locator('article').count(),20);
    await press(fullReader.getByRole('button',{name:'关闭',exact:true}));
    if(mobile){
      await page.evaluate(()=>{window.rowReads=0;const original=tools.nameSelection.getRows;tools.nameSelection.getRows=(...args)=>{rowReads++;return original(...args)};});
      const list=pane.locator('.cla-transfer-list'),box=await list.boundingBox(),x=box.x+70;
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:box.y+box.height-25,id:2}]});
      for(let i=1;i<=10;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:box.y+box.height-25-(box.height-60)*i/10,id:2}]});await page.waitForTimeout(16);}
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await page.waitForTimeout(150);
      assert.ok(await list.evaluate(el=>el.scrollTop)>0,'normal touch scroll is native');
      assert.equal(await page.evaluate(()=>rowReads),0,'ordinary scroll does not enumerate rows');
      await list.evaluate(el=>new Promise(resolve=>{
        let timer;const done=()=>{el.removeEventListener('scroll',changed);resolve()};
        const changed=()=>{clearTimeout(timer);timer=setTimeout(done,180)};
        el.addEventListener('scroll',changed,{passive:true});changed();
      }));
      await list.evaluate(el=>el.scrollTop=0);await page.waitForTimeout(100);
      await sweep(first,allIds[1]);
      const held=await page.evaluate(()=>({selected:[...tools.selected],reads:rowReads,scrollTop:tools.list.scrollTop}));
      assert.ok(held.selected.length>=2,'deliberate hold still sweeps multiple entries '+JSON.stringify(held));
      assert.equal(await page.evaluate(()=>rowReads),1);
      assert.ok(await list.evaluate(el=>el.scrollTop)<5,'armed sweep does not turn into page scrolling');
      await press(action('clear'));await page.waitForTimeout(400);
      const name=selected(first).locator('.cla-transfer-item-name');await name.scrollIntoViewIfNeeded();
      const heldBox=await name.boundingBox();
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:heldBox.x+heldBox.width/2,y:heldBox.y+heldBox.height/2,id:6}]});
      await page.waitForTimeout(480);
      assert.equal(await page.evaluate(()=>tools.nameSelection.gesture?.active),true);
      await page.evaluate(()=>{window.closedTransfer=tools;return tools.popup.complete(0)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
      await page.waitForFunction(()=>tools===null);
      assert.equal(await page.evaluate(()=>closedTransfer.items.length+closedTransfer.targetItems.length),0,'closing during a hold releases entry snapshots');
      await press(page.locator('#cla-transfer-menu'));await selected(first).waitFor();
      await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading);
    }
    await press(selected(first));await press(action('execute'));await page.locator('#confirm-transfer').waitFor();await press(page.locator('#approve'));
    await page.waitForFunction(()=>document.querySelector('.cla-transfer-status').textContent.includes('已复制'));
    assert.equal(Object.keys((await state()).worlds['世界书 A'].entries).length,allIds.length);
    assert.equal(Object.keys((await state()).worlds['世界书 B'].entries).length,2,'copy keeps destination content');
    const writesBefore=(await state()).writes.length;
    await press(action('delete-world'));await page.locator('#confirm-transfer').waitFor();
    assert.match(await page.locator('#confirm-transfer').innerText(),/整本世界书/);
    assert.match(await page.locator('#confirm-transfer').innerText(),new RegExp(String(allIds.length)));
    await press(page.locator('#cancel'));
    assert.equal((await state()).writes.length,writesBefore,'canceling whole-book deletion performs no write');
    await page.evaluate(()=>fetch('/fixture/fail/'+encodeURIComponent('世界书 A')));
    await press(action('delete-world'));await press(page.locator('#approve'));
    await page.waitForFunction(()=>document.querySelector('.cla-transfer-status').textContent.includes('删除未完成或未确认'));
    assert.ok((await state()).worlds['世界书 A']);
    await page.evaluate(()=>fetch('/fixture/fail/'));
    await press(action('reload'));await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading&&!tools.needsReview);
    await press(action('delete-world'));await press(page.locator('#approve'));
    await page.waitForFunction(()=>document.querySelector('.cla-transfer-status').textContent.includes('已删除整本世界书'));
    assert.equal((await state()).worlds['世界书 A'],undefined);
    assert.ok((await state()).worlds['世界书 B']);
    assert.equal(await field('source').inputValue(),'世界书 B');
    await press(action('delete-world'));await press(page.locator('#approve'));
    await page.waitForFunction(()=>document.querySelector('[data-cla-transfer-field="source"]').options.length===0);
    assert.deepEqual((await state()).worlds,{});
    await page.evaluate(()=>{transferMenu.stop();auto.stop()});
    assert.deepEqual(errors,[]);
    console.log(`${mobile?'Touch':'Desktop'}: ${allIds.length}-entry fixture, bounded list/reader pages, cross-page selection, full-book search, native scroll/hold sweep, copy, canceled/failed/successful/last-book deletion passed`);
    await page.close();continue;
  }
  const layout = await page.locator('.cla-transfer-tool').evaluate(view => {
    const left = view.querySelector('.cla-transfer-source-list');
    const right = view.querySelector('.cla-transfer-target-list');
    const actions = view.querySelector('.cla-transfer-actions');
    return { height: view.clientHeight, left: left.clientHeight, right: right.clientHeight,
      listsEnd: left.getBoundingClientRect().bottom, toolbarStart: actions.getBoundingClientRect().top };
  });
  assert.ok(layout.left / layout.height > .65 && layout.right === layout.left, JSON.stringify(layout));
  assert.ok(layout.toolbarStart >= layout.listsEnd,'toolbar stays below the independently scrolling columns');
  const reader = side => page.locator(`[data-cla-transfer-pane="${side}"] [data-cla-transfer-action="reader"]`);
  const readerWindow = page.locator('.cla-transfer-reader');
  const closeReader = () => press(readerWindow.getByRole('button', {name:'关闭'}));
  const readerFilter = key => readerWindow.locator(`[data-filter="${key}"]`);
  const readerTokens = key => readerWindow.locator(`[data-cla-reader-tokens="${key}"]`);
  const waitForTokens = () => page.waitForFunction(() => /^\d+$/.test(document.querySelector('[data-cla-reader-tokens="all"]')?.textContent));
  await press(reader('source'));
  assert.equal(await readerWindow.locator('article').count(),16);
  assert.match(await readerWindow.innerText(),/共 16 项/);
  assert.match(await readerWindow.innerText(),/世界条目正文/);
  assert.equal(await readerWindow.locator('img').count(),0,'rich text remains literal');
  assert.ok(await readerWindow.locator('.cla-transfer-reader-list').evaluate(list=>list.scrollHeight>list.clientHeight));
  await waitForTokens();
  assert.equal(await readerTokens('blue').textContent(),String('搜索内容'.length));
  assert.equal(await readerTokens('disabled').textContent(),String('世界条目正文'.length));
  assert.equal(await readerTokens('vector').textContent(),String('用于检查正常上下滑动'.length));
  const totalFromFilters = await readerWindow.locator('[data-cla-reader-tokens]:not([data-cla-reader-tokens="all"])').evaluateAll(nodes => nodes.reduce((sum, item) => sum + Number(item.textContent), 0));
  assert.equal(await readerTokens('all').textContent(),String(totalFromFilters));
  await press(readerFilter('blue'));assert.equal(await readerWindow.locator('article').count(),1);
  assert.match(await readerWindow.innerText(),/搜索内容/);
  await press(readerFilter('green'));assert.equal(await readerWindow.locator('article').count(),13);
  await press(readerFilter('disabled'));assert.equal(await readerWindow.locator('article').count(),1);
  await page.screenshot({path:'/private/tmp/cla-world-reader-'+(mobile?'touch':'desktop')+'.png'});
  await closeReader();await page.waitForFunction(()=>!tools.previewLoading);
  assert.equal(await selected('0').locator('.cla-transfer-entry-dot').getAttribute('data-status'),'disabled');
  assert.equal(await selected('1').locator('.cla-transfer-entry-dot').getAttribute('data-status'),'blue');
  assert.equal(await selected('3').locator('.cla-transfer-entry-dot').getAttribute('data-status'),'green');
  await press(selected('0'));
  await field('source-status').selectOption('blue');
  assert.equal(await selected('0').count(),0);
  assert.equal(await selected('1').count(),1);
  assert.equal(await page.evaluate(()=>tools.selected.size),0,'hidden selections cannot be moved or deleted');
  assert.equal(await field('target-status').inputValue(),'all');
  await field('source-status').selectOption('all');
  await checkRowLayout();
  assert.equal(await field('source').inputValue(),'世界书 A');assert.equal(await field('target').inputValue(),'世界书 B');
  if(mobile){const box=await page.locator('.cla-transfer-source-list').boundingBox();const x=box.x+70;const start=box.y+box.height-15,finish=box.y+15;
   await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:start,id:2}]});
   for(let i=1;i<=12;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:start+(finish-start)*i/12,id:2}]});await page.waitForTimeout(16);}
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await page.waitForTimeout(120);
   assert.ok(await page.locator('.cla-transfer-source-list').evaluate(el=>el.scrollTop)>0,'normal touch gesture scrolls list');
   assert.equal(await page.locator('.cla-transfer-drag-ghost').count(),0);await page.locator('.cla-transfer-source-list').evaluate(el=>el.scrollTop=0);
  }

  await press(selected('0'));
  const eye=(side,id)=>page.locator('[data-cla-transfer-side="'+side+'"][data-cla-transfer-view="'+id+'"]');
  const edit=name=>page.locator('[data-cla-transfer-edit="'+name+'"]');
  const saveEditor=()=>press(page.locator('[data-editor-save]'));const cancelEditor=()=>press(page.locator('[data-editor-cancel]'));
  await press(eye('source','0'));await edit('content').waitFor();assert.equal(await edit('content').inputValue(),'世界条目正文');
  await edit('content').fill('取消草稿');await cancelEditor();await page.waitForFunction(()=>!tools.previewLoading);assert.equal((await state()).writes.length,0);assert.equal(await selected('0').isChecked(),true);
  await press(eye('source','0'));await edit('content').fill('修改后的正文');await saveEditor();await page.waitForFunction(()=>!tools.previewLoading);
  assert.equal((await state()).worlds['世界书 A'].entries[0].content,'修改后的正文');assert.equal(await selected('0').isChecked(),true);
  await press(eye('target','0'));await edit('content').fill('目标修改后的正文');await saveEditor();await page.waitForFunction(()=>!tools.previewLoading);
  assert.equal((await state()).worlds['世界书 B'].entries[0].content,'目标修改后的正文');assert.equal(await selected('0').isChecked(),true);
  await page.evaluate(()=>fetch('/fixture/fail/'+encodeURIComponent('世界书 A')));await press(eye('source','0'));await edit('content').fill('保存失败的草稿');await saveEditor();
  await page.waitForFunction(()=>document.querySelector('.cla-transfer-editor [role="status"]').textContent.includes('未确认'));
  assert.equal(await edit('content').inputValue(),'保存失败的草稿');await cancelEditor();await page.waitForFunction(()=>!tools.previewLoading);await page.evaluate(()=>fetch('/fixture/fail/'));
  const writesBeforeCancel=(await state()).writes.length;
  await press(action('execute'));await press(page.locator('#cancel'));assert.equal((await state()).writes.length,writesBeforeCancel);
  assert.equal(await page.locator('.cla-transfer-item .cla-transfer-preview,.cla-transfer-item small').count(),0,'both panes show names only');

  const confirmsBefore=await page.evaluate(()=>confirmations);await drag('0','outside');await drag('0','cancel');assert.equal(await page.evaluate(()=>confirmations),confirmsBefore);assert.equal(await page.locator('.cla-transfer-drag-ghost,.cla-transfer-drop-active').count(),0);
  await drag('0');await page.locator('#confirm-transfer').waitFor();await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy&&!tools.targetLoading);let s=await state();assert.equal(s.worlds['世界书 A'].entries[0].content,'修改后的正文');assert.equal(s.worlds['世界书 B'].entries[1].uid,1);assert.equal(s.worlds['世界书 B'].entries[1].unknown,42);assert.equal(s.worlds['世界书 B'].entries[0].content,'目标修改后的正文');
  await page.locator('[data-cla-transfer-source-search]').fill('搜索内容');await press(action('all'));assert.equal(await selected('1').isChecked(),true);await field('operation').selectOption('move');await drag('1');await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);s=await state();assert.equal(s.worlds['世界书 A'].entries[1],undefined);assert.equal(s.worlds['世界书 B'].entries[2].content,'搜索内容');
  await field('kind').selectOption('character');await selected('r1').waitFor();await sweep('r1','r2');assert.equal(await selected('r1').isChecked(),true);assert.equal(await selected('r2').isChecked(),true);await field('operation').selectOption('copy');await drag('r1');await page.locator('#confirm-transfer').waitFor();assert.match(await page.locator('#confirm-transfer').innerText(),/选中的 2 项/);await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);s=await state();assert.equal(s.cards['A.png'].data.extensions.regex_scripts.length,2);assert.equal(s.cards['B.png'].data.extensions.regex_scripts.length,3);const copied=s.cards['B.png'].data.extensions.regex_scripts[1];assert.notEqual(copied.id,'r1');assert.deepEqual(copied.unknown,{keep:true});assert.equal(copied.disabled,true);assert.equal(s.cards['B.png'].data.extensions.other,77);
  assert.deepEqual(await page.evaluate(()=>scriptApi.characters[1].data.extensions.regex_scripts.map(s=>s.id)),s.cards['B.png'].data.extensions.regex_scripts.map(s=>s.id));
  assert.equal(await page.locator('.cla-transfer-source-list [data-cla-transfer-collection="社交动态"]').count(),1);
  const group=page.locator('.cla-transfer-source-list [data-cla-transfer-collection="社交动态"]');
  await page.addStyleTag({content:'.cla-transfer-tool{font-size:22px}'});
  await checkRowLayout();
  await press(group.locator('summary .cla-transfer-disclosure'));
  assert.equal(await group.getAttribute('open'),null);
  const folded=await group.evaluate(details=>{
    const summary=details.querySelector('summary'),rect=summary.getBoundingClientRect();
    return{height:details.getBoundingClientRect().height,summary:rect.toJSON(),centers:[...summary.children].map(node=>{const r=node.getBoundingClientRect();return r.y+r.height/2}),marker:getComputedStyle(summary).listStyleType};
  });
  assert.ok(folded.height<65,'collapsed group stays a compact single line even with larger fonts');
  assert.ok(folded.centers.every(y=>Math.abs(y-(folded.summary.y+folded.summary.height/2))<2),'disclosure, group name, count and handle share one baseline');
  assert.equal(folded.marker,'none','only one custom disclosure arrow is shown');
  await page.screenshot({path:mobile?'/private/tmp/cla-transfer-2.1.54-touch.png':'/private/tmp/cla-transfer-2.1.54-desktop.png'});
  await press(group.locator('summary .cla-transfer-disclosure'));
  await page.addStyleTag({content:'.cla-transfer-tool{font-size:15px}'});
  await page.locator('.cla-transfer-columns').screenshot({path:mobile?'/private/tmp/cla-transfer-cards-touch.png':'/private/tmp/cla-transfer-cards-desktop.png'});
  await field('target-kind').selectOption('preset');await page.waitForFunction(()=>!tools.targetLoading);
  await press(group.locator('summary .cla-transfer-group-name'));assert.equal(await selected('r1').isChecked(),true);assert.equal(await selected('r2').isChecked(),true);
  await drag('');await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);
  s=await state();assert.equal(s.savedPresets.P1.extensions.regex_scripts.length,3,'character rules copy into a preset');assert.equal(s.savedPresets.P1.prompts[0].content,'preserve');
  assert.equal(await page.locator('.cla-transfer-target-list [data-cla-transfer-collection="社交动态"]').count(),1);
  await field('target-kind').selectOption('character');await page.waitForFunction(()=>!tools.targetLoading);
  await page.evaluate(()=>fetch('/fixture/fail/A.png'));await field('operation').selectOption('move');await press(selected('r2'));await press(action('execute'));await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);s=await state();assert.equal(s.cards['A.png'].data.extensions.regex_scripts.length,2);assert.equal(s.cards['B.png'].data.extensions.regex_scripts.length,4);assert.match(await page.locator('.cla-transfer-status').innerText(),/目标已经保存/);assert.equal(await action('execute').isDisabled(),true);
  await field('kind').selectOption('preset');await field('target-kind').selectOption('preset');await selected('p1').waitFor();await field('operation').selectOption('copy');await press(selected('p1'));await press(action('execute'));await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);s=await state();assert.equal(s.savedPresets.P2.extensions.regex_scripts.length,1);assert.equal(s.savedPresets.P2.extensions.regex_scripts[0].unknown,42);assert.equal(s.savedPresets.P2.temperature,0.2);assert.equal(s.savedPresets.P2.prompts[0].content,'target');assert.equal(s.savedPresets.P2.extensions.other,'B');
  await page.evaluate(()=>fetch('/fixture/fail/'));await field('target-kind').selectOption('character');await page.waitForFunction(()=>!tools.targetLoading);await field('operation').selectOption('copy');await press(selected('p1'));await press(action('execute'));await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy);
  s=await state();assert.ok(s.cards['A.png'].data.extensions.regex_scripts.some(rule=>rule.scriptName==='预设规则'),'preset rules copy into a character');
  const targetId=s.cards['A.png'].data.extensions.regex_scripts.find(rule=>rule.scriptName==='预设规则').id;
  await press(eye('target',targetId));await edit('replaceString').fill('右侧编辑后的替换内容');await saveEditor();await page.waitForFunction(()=>!tools.previewLoading);
  s=await state();assert.equal(s.cards['A.png'].data.extensions.regex_scripts.find(rule=>rule.id===targetId).replaceString,'右侧编辑后的替换内容');
  await press(eye('source','p1'));await edit('replaceString').fill('放大前');
  await press(edit('replaceString').locator('..').locator('.cla-transfer-expand'));
  assert.equal(await page.locator('.cla-transfer-expanded').count(),1);
    const originalBody=page.locator('.cla-transfer-editor textarea').last();assert.ok((await originalBody.boundingBox()).height>=180,'original body remains in its full-width field while expansion is open');

  assert.equal(await page.locator('button.cla-transfer-expand').first().innerText(),'','expander has no visible caption');
  assert.equal(await page.locator('#cla-transfer-editor-style').count(),1,'editor layout is installed with its controller');
  const surface=await page.locator('dialog.cla-transfer-expanded').evaluate(node=>({background:getComputedStyle(node).backgroundColor,modal:node.matches(':modal')}));
  assert.equal(surface.modal,true,'expanded textarea owns a separate modal layer');assert.match(surface.background,/^rgb\(/,'theme alpha is removed from expanded editor surface');

  const expanded=await page.locator('.cla-transfer-expanded').boundingBox();assert.ok(expanded.width>(mobile?390:1100)*0.9&&expanded.height>(mobile?844:900)*0.9,'expanded editor fills viewport');
  await page.screenshot({path:'/private/tmp/cla-expanded-'+(mobile?'touch':'desktop')+'.png'});
  await edit('replaceString').fill('放大编辑草稿');await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog.cla-transfer-expanded').count(),0);assert.equal(await page.locator('.cla-transfer-editor').count(),1,'Escape only collapses the enlarged view');
  await press(edit('replaceString').locator('..').locator('.cla-transfer-expand'));await press(page.locator('.cla-transfer-expanded .cla-transfer-expand'));
  assert.equal(await edit('replaceString').inputValue(),'放大编辑草稿');await cancelEditor();await page.waitForFunction(()=>!tools.previewLoading);
  const targetRow=page.locator('.cla-transfer-target-list [data-cla-transfer-id="'+targetId+'"]');
  await press(targetRow);assert.equal(await targetRow.isChecked(),true);assert.match(await action('execute').getAttribute('aria-label'),/到左侧/);
  await field('operation').selectOption('move');await press(action('execute'));await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy&&!tools.loading&&!tools.targetLoading);
  s=await state();assert.equal(s.cards['A.png'].data.extensions.regex_scripts.some(rule=>rule.id===targetId),false);assert.equal(s.savedPresets.P1.extensions.regex_scripts.at(-1).replaceString,'右侧编辑后的替换内容');
  await field('kind').selectOption('world');await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading);
  await press(eye('target','0'));await edit('strategy').selectOption('constant');await edit('position').selectOption('4');await edit('depth').fill('12');await edit('role').selectOption('2');await edit('order').fill('7777');await edit('probability').fill('65');
  await edit('key').fill('爸爸, 父亲, /a,b/i');await edit('selectiveLogic').selectOption('3');await edit('keysecondary').fill('妈妈, 母亲');
  assert.equal(await edit('key').locator('..').locator('.cla-transfer-expand').count(),0,'keyword inputs stay compact without expand controls');
  const compact=await page.locator('.cla-transfer-keywords textarea').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));assert.ok(compact.every(h=>h<100),'keywords stay compact despite older keyword CSS');
  const bodyBox=await edit('content').boundingBox(),editorBox=await page.locator('.cla-transfer-editor').boundingBox();assert.ok(bodyBox.width>editorBox.width*.95&&bodyBox.height>=180,'entry body is a full-width multiline field');
  const controls=await page.locator('.cla-transfer-world-fields input,.cla-transfer-world-fields select').evaluateAll(nodes=>nodes.filter(n=>n.checkVisibility()).map(n=>n.getBoundingClientRect().height));assert.ok(controls.every(h=>h<=34),'world settings use small native-like controls');
  const header=await edit('content').locator('..').locator('.cla-transfer-field-heading').evaluate(node=>{const title=node.firstElementChild.getBoundingClientRect(),icon=node.lastElementChild.getBoundingClientRect();return{gap:icon.left-title.right,dy:Math.abs((icon.top+icon.height/2)-(title.top+title.height/2))}});
  assert.ok(header.gap>=0&&header.gap<=10&&header.dy<2,'content icon is beside its title');
await page.screenshot({path:'/private/tmp/cla-world-editor-'+(mobile?'touch':'desktop')+'.png'});await saveEditor();await page.waitForFunction(()=>!tools.previewLoading);
  s=await state();assert.deepEqual(s.worlds['世界书 B'].entries[0].key,['爸爸','父亲','/a,b/i']);assert.deepEqual(s.worlds['世界书 B'].entries[0].keysecondary,['妈妈','母亲']);assert.equal(s.worlds['世界书 B'].entries[0].selectiveLogic,3);assert.equal(s.worlds['世界书 B'].entries[0].constant,true);assert.equal(s.worlds['世界书 B'].entries[0].role,2);assert.equal(s.worlds['世界书 B'].entries[0].depth,12);assert.equal(s.worlds['世界书 B'].entries[0].order,7777);assert.equal(s.worlds['世界书 B'].entries[0].probability,65);
  const reverseHandle=page.locator('.cla-transfer-target-list [data-cla-transfer-drag="0"]');await reverseHandle.scrollIntoViewIfNeeded();
  const rb=await reverseHandle.boundingBox(),lb=await page.locator('.cla-transfer-source-list').boundingBox();
  if(mobile){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:rb.x+rb.width/2,y:rb.y+rb.height/2,id:3}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:lb.x+lb.width/2,y:lb.y+30,id:3}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
  else{await page.mouse.move(rb.x+rb.width/2,rb.y+rb.height/2);await page.mouse.down();await page.mouse.move(lb.x+lb.width/2,lb.y+30,{steps:8});await page.mouse.up();}
  await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy&&!tools.loading&&!tools.targetLoading);s=await state();assert.equal(s.worlds['世界书 B'].entries[0],undefined);assert.ok(Object.values(s.worlds['世界书 A'].entries).some(entry=>entry.order===7777));
  const deleteRow=page.locator('.cla-transfer-target-list .cla-transfer-item').first();const deleteId=await deleteRow.getAttribute('data-cla-transfer-id');await press(deleteRow);await press(action('delete'));await press(page.locator('#cancel'));assert.ok((await state()).worlds['世界书 B'].entries[deleteId]);
  await press(action('delete'));await press(page.locator('#approve'));await page.waitForFunction(()=>!tools.busy&&!tools.targetLoading);assert.equal((await state()).worlds['世界书 B'].entries[deleteId],undefined);
  const panes=await page.locator('.cla-transfer-pane').evaluateAll(nodes=>nodes.map(n=>{const b=n.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top}}));assert.ok(Math.abs(panes[0].top-panes[1].top)<2&&panes[0].right<=panes[1].left,'source and target stay side by side');
  const bounds=await page.locator('.cla-transfer-tool select:visible,.cla-transfer-actions button:visible').evaluateAll(nodes=>nodes.map(n=>{const b=n.getBoundingClientRect();return[b.left,b.right]}));assert.ok(bounds.every(([left,right])=>left>=0&&right<=(mobile?390:1100)),'tool controls fit viewport');
  await field('kind').selectOption('prompt');await selected('custom-on').waitFor();await page.waitForFunction(()=>!tools.loading&&!tools.targetLoading);
  await press(reader('source'));
  assert.match(await readerWindow.innerText(),/已启用 2 \/ 3 项/);
  assert.match(await readerWindow.innerText(),/preserve/);
  assert.match(await readerWindow.innerText(),/运行时由酒馆填充/);
  assert.doesNotMatch(await readerWindow.innerText(),/disabled text/);
  await waitForTokens();
  assert.equal(await readerTokens('enabled').textContent(),'8','dynamic markers do not contribute tokens');
  assert.equal(await readerTokens('disabled').textContent(),'13');
  assert.equal(await readerTokens('all').textContent(),'21');
  await press(readerFilter('disabled'));
  assert.equal(await readerWindow.locator('article').count(),1);
  assert.match(await readerWindow.innerText(),/disabled text/);
  assert.doesNotMatch(await readerWindow.innerText(),/preserve/);
  await press(readerFilter('all'));assert.equal(await readerWindow.locator('article').count(),3);
  await page.screenshot({path:'/private/tmp/cla-preset-reader-'+(mobile?'touch':'desktop')+'.png'});
  await closeReader();await page.waitForFunction(()=>!tools.previewLoading);
  assert.equal(await selected('chatHistory').count(),0);
  await field('source-status').selectOption('enabled');
  assert.equal(await selected('custom-on').count(),1);
  assert.equal(await selected('custom-off').count(),0);
  await field('source-status').selectOption('disabled');
  assert.equal(await selected('custom-on').count(),0);
  assert.equal(await selected('custom-off').count(),1);
  await field('source-status').selectOption('all');
  await field('operation').selectOption('copy');
  await press(selected('custom-on'));await press(selected('custom-off'));await press(action('execute'));await press(page.locator('#approve'));
  await page.waitForFunction(()=>!tools.busy&&!tools.loading&&!tools.targetLoading);
  s=await state();
  const presetTarget=s.savedPresets.P2, copiedPrompts=presetTarget.prompts.slice(1);
  assert.equal(copiedPrompts.length,2);assert.equal(copiedPrompts[0].injection_depth,4);
  assert.notEqual(copiedPrompts[0].identifier,'custom-on');assert.equal(presetTarget.temperature,.2);
  assert.deepEqual(presetTarget.prompt_order[0].order.slice(1),copiedPrompts.map((p,i)=>({identifier:p.identifier,enabled:i===0})));
  assert.equal(await selected('custom-on').count(),1,'copy preserves the source prompt');
  const writeCount = (await state()).writes.length;
  const targetPrompt = page.locator(`.cla-transfer-target-list [data-cla-transfer-id="${copiedPrompts[0].identifier}"]`);
  await field('operation').selectOption('move');
  await press(targetPrompt);await press(action('execute'));await press(page.locator('#approve'));
  await page.waitForFunction(()=>!tools.busy&&!tools.loading&&!tools.targetLoading);
  s=await state();
  assert.deepEqual(s.writes.slice(writeCount).map(write=>write.body.name),['P1','P2'],'reverse move saves destination first');
  assert.equal(s.savedPresets.P2.prompts.some(prompt=>prompt.identifier===copiedPrompts[0].identifier),false);
  assert.equal(s.savedPresets.P1.prompts.filter(prompt=>prompt.content==='preserve').length,2);
  assert.equal(s.savedPresets.P1.prompt_order[0].order.at(-1).enabled,true);

  await dragPrompt('source', 'custom-off', 'source', 'custom-on', true);
  await page.waitForFunction(() => !tools.busy);
  s = await state();
  assert.deepEqual(s.savedPresets.P1.prompt_order[0].order.slice(0, 2), [
    { identifier: 'custom-off', enabled: false }, { identifier: 'custom-on', enabled: true },
  ], 'same-pane drag saves native order and keeps disabled entries disabled');

  await field('operation').selectOption('copy');
  await press(selected('custom-on'));
  await press(selected('custom-off'));
  await dragPrompt('source', 'custom-off', 'target', 'target-prompt', true);
  assert.match(await page.locator('#confirm-transfer').innerText(), /插到.*前/);
  await press(page.locator('#approve'));
  await page.waitForFunction(() => !tools.busy && !tools.loading && !tools.targetLoading);
  s = await state();
  const positioned = s.savedPresets.P2.prompt_order[0].order;
  assert.deepEqual(positioned.slice(0, 3).map(slot => slot.enabled), [false, true, true]);
  assert.equal(positioned[2].identifier, 'target-prompt', 'selected block inserts before the highlighted native anchor');

  const priorWrites = s.writes.length;
  await dragPrompt('target', 'target-prompt', 'target', positioned[0].identifier, true);
  await page.waitForFunction(() => !tools.busy);
  s = await state();
  assert.deepEqual(s.writes.slice(priorWrites).map(write => write.body.name), ['P2'], 'right-pane sorting writes only its own preset');
  assert.equal(s.savedPresets.P2.prompt_order[0].order[0].identifier, 'target-prompt');
  const rightRow = page.locator(`.cla-transfer-target-list [data-cla-transfer-id="${positioned[0].identifier}"]`);
  await press(rightRow);
  await field('insert-mode').selectOption('after');
  await field('insert-anchor').selectOption('custom-on');
  await press(action('execute'));
  assert.match(await page.locator('#confirm-transfer').innerText(), /插到“已开启提示词”后/);
  await press(page.locator('#approve'));
  await page.waitForFunction(() => !tools.busy && !tools.loading && !tools.targetLoading);
  s = await state();
  const leftOrder = s.savedPresets.P1.prompt_order[0].order;
  const after = leftOrder[leftOrder.findIndex(slot => slot.identifier === 'custom-on') + 1];
  assert.equal(s.savedPresets.P1.prompts.find(prompt => prompt.identifier === after.identifier).content, 'disabled text');
  assert.equal(after.enabled, false, 'right-to-left toolbar places the copy at the selected anchor');
  await page.screenshot({path:'/private/tmp/cla-transfer-'+(mobile?'touch':'desktop')+'.png'});
  await press(page.locator('dialog.fixture-popup #fixture-close'));
  await page.waitForFunction(()=>tools===null);
  await press(page.locator('#cla-transfer-menu'));await selected('0').waitFor();
  assert.equal(transferRequests.length,1,'reopening reuses the already loaded module');
  assert.equal(await page.locator('#cla-transfer-styles').count(),1);
  await page.evaluate(()=>{transferMenu.stop();auto.stop()});assert.equal(await page.locator('#cla-transfer-menu,.cla-transfer-tool').count(),0);assert.equal(await page.locator('dialog').count(),0);await page.locator('#cla-transfer-styles').waitFor({state:'detached'});assert.deepEqual(errors,[]);
  console.log((mobile?'Touch':'Desktop')+': wand entry, cross-pane mouse/touch and batch drag, canceled/outside drops, world copy/move, character/preset regex copies, partial failure, IDs/metadata, layout, startup/key connection, manual cancel, preset positioning and same-pane sorting, and cleanup passed');await page.close();
 }
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
