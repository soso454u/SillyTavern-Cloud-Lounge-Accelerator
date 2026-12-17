// Focused UI check: native PromptManager, jQuery UI and Touch Punch; test prompts only.
// Server, tokenizer and template shell are stubbed; no user instance is accessed.
// CLA_SILLYTAVERN_PUBLIC=/path/to/public NODE_PATH=/path/to/node_modules
// CLA_BROWSER_EXECUTABLE=/path/to/chrome node scripts/check-preset-flat-layout.mjs [source-root]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
export const renderTemplateAsync=async name=>name==='promptManagerListHeader'?'<li class="completion_prompt_manager_list_head"><span>名称</span><span></span><span class=\"prompt_manager_prompt_tokens\">Token</span></li>':'';
export const Popup={show:{confirm:async()=>true}},t=(parts,...args)=>parts.reduce((s,p,i)=>s+p+(args[i]??''),''),isMobile=()=>matchMedia('(pointer:coarse)').matches;`);
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/promptmanager.css"><link rel="stylesheet" href="/style.css">
<style>*{box-sizing:border-box}body{margin:0;font:16px sans-serif;--mainFontSize:16px;--SmartThemeBodyColor:#253f35;--SmartThemeBorderColor:#ccc;--SmartThemeBlurTintColor:#f3f3ec;--SmartThemeQuoteColor:#5a7969}#drawer{height:800px;overflow:auto}#completion_prompt_manager{max-width:550px}ul{padding:0;list-style:none}li[data-pm-identifier]{background:#eee;border-radius:12px}button{font:inherit}.closedDrawer{display:none}</style>
<body class="cla-preset-drag-guard"><div id="drawer" class="drawer-content openDrawer scrollableInner"><div id="completion_prompt_manager"></div></div>
<script src="/lib/jquery-3.5.1.min.js"></script><script src="/lib/jquery-ui.min.js"></script><script src="/lib/jquery.ui.touch-punch.min.js"></script>
<script type="module">
import {PromptManager} from '/native.js';
import {PresetEntryActions} from '/modules/preset-entry-actions.js';
import {PresetEntryGroups} from '/modules/preset-entry-groups.js';
import {PresetEntrySelection} from '/modules/preset-entry-selection.js';
import {PresetGroupedDrag} from '/modules/preset-grouped-drag.js';
import {PresetTokenPreview} from '/modules/preset-token-preview.js';
import {PromptToggleAdapter} from '/adapters/prompt-toggle.js';
import {PresetDragGuard} from '/modules/preset-drag-guard.js';
window.manager=new PromptManager();manager.configuration={...manager.configuration,prefix:'completion_',containerIdentifier:'completion_prompt_manager',promptOrder:{strategy:'character'},sortableDelay:30};
manager.activeCharacter={id:1};manager.containerElement=document.getElementById('completion_prompt_manager');
manager.renderPromptManager=async()=>{manager.containerElement.innerHTML='<ul id="completion_prompt_manager_list"></ul>';manager.listElement=manager.containerElement.querySelector('ul')};
manager.tryGenerate=async()=>{};manager.saveServiceSettings=async()=>{window.saves++};manager.tokenHandler={getCounts:()=>({})};manager.log=()=>{};
window.saves=0;window.presetName='A';window.extensionSettings={};
window.loadPreset=(count,name='A')=>{window.presetName=name;const prompts=Array.from({length:count},(_,i)=>({identifier:'p'+i,name:i%50===0?'↓Group'+Math.floor(i/50)+'↓':i%50===49?'↑Group'+Math.floor(i/50)+'↑':i%50===5?'↓Child'+Math.floor(i/50)+'↓':i%50===20?'↑Child'+Math.floor(i/50)+'↑':String.fromCharCode(0x4e00+i%2000)+' entry '+i,content:'prompt '+i,role:'system',system_prompt:false,marker:false}));manager.serviceSettings={prompts,prompt_order:[{character_id:1,order:prompts.map(p=>({identifier:p.identifier,enabled:true}))}]}};
window.actions=new PresetEntryActions({extensionSettings,loadApi:async()=>({manager,getPresetName:()=>presetName,confirm:async()=>true})});
window.tokens=new PresetTokenPreview({delay:20,loadApi:async()=>({manager,count:async()=>10,model:()=>''})});
window.toggle=new PromptToggleAdapter({importOpenAI:async()=>({promptManager:manager}),isGenerating:()=>document.body.dataset.generating==='true'});
window.guard=new PresetDragGuard();window.draw=async()=>{await manager.renderPromptManager();await manager.renderPromptManagerListItems();manager.makeDraggable()};
window.setup=async count=>{loadPreset(count);await actions.start();await tokens.start();await toggle.start();guard.start();await draw();tokens.track('p10');await tokens.refresh()};
window.setExpanded=()=>{const g=actions.groups;g.setFold(g.context(),[...g.folderNodes.keys()],false);g.foldMotion?.finish()};
window.ready=true;
</script>`;
const server = createServer(async(req,res)=>{
 try{
 let body=assets.get(req.url);
 if(body===undefined&&(/^\/(modules|adapters)\/[\w-]+\.js$/.test(req.url)||req.url==='/style.css')){
 body=await readFile(path.join(sourceRoot,req.url==='/style.css'?'dist/style.css':req.url.slice(1)),'utf8');

 }
 res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(body??html);
 }catch(e){res.statusCode=500;res.end(String(e))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
 for (const file of ['css/fontawesome.min.css','css/solid.min.css','webfonts/fa-solid-900.woff2']) assets.set('/'+file,await readFile(path.join(nativeRoot,file)));
 browser=await chromium.launch({headless:true,...(process.env.CLA_BROWSER_EXECUTABLE?{executablePath:process.env.CLA_BROWSER_EXECUTABLE}:{})});
 for (const mobile of [false,true]) {
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:1000},hasTouch:mobile,isMobile:mobile});
  const errors=[]; page.on('pageerror',error=>errors.push(error.message)); page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}`); await page.waitForFunction(()=>window.ready);
  await page.addStyleTag({url:`http://127.0.0.1:${server.address().port}/css/fontawesome.min.css`});
  await page.addStyleTag({url:`http://127.0.0.1:${server.address().port}/css/solid.min.css`});
  await page.evaluate(async()=>{
   await setup(60);manager.isPromptInspectionAllowed=()=>true;
   window.groups=actions.groups;
   const names=['前置说明','↓基础设定↓','世界观与背景：这是一个很长很长的名称，必须保持单行显示且不遮挡操作按钮世界观与背景：这是一个很长很长的名称，必须保持单行显示且不遮挡操作按钮世界观与背景：这是一个很长很长的名称，必须保持单行显示且不遮挡操作按钮','当前时间与地点','↑基础设定↑','临时补充说明','额外背景备注','空白条目','原生标记','↓角色设定↓','人物身份','↑角色设定↑','互动规则甲','互动规则乙','↓剧情设定↓','剧情走向','↑剧情设定↑','尾部备注'];
   const prompts=names.map((name,i)=>({identifier:'x'+i,name,content:[1,4,9,11,14,16].includes(i)?'':i===7?' \n':'正文 '+i,marker:i===8,system_prompt:false,role:'system'}));
   window.fixturePrompts=prompts;window.fixtureOrder=prompts.map((p,i)=>({identifier:p.identifier,enabled:![5,6,13].includes(i)}));
   presetName='UI A';manager.serviceSettings={prompts,prompt_order:[{character_id:1,order:fixtureOrder}]};
   await draw();window.snapshot=()=>JSON.stringify([manager.serviceSettings.prompts,manager.serviceSettings.prompt_order]);window.beforeUI=snapshot();
  });
  await page.addStyleTag({content:`body{background:${mobile?'#f6f5ed':'#242629'};color:${mobile?'#31453a':'#e0e0e0'};--SmartThemeBodyColor:${mobile?'#31453a':'#e0e0e0'};--SmartThemeBorderColor:${mobile?'#b8c2bb':'#52565b'};--SmartThemeBlurTintColor:${mobile?'#f6f5ed':'#242629'};--SmartThemeQuoteColor:${mobile?'#577461':'#a1b8ae'}}#drawer{height:95vh;padding:8px}#completion_prompt_manager{max-width:800px}li[data-pm-identifier]{padding-block:8px;background:${mobile?'#ffffff80':'#ffffff05'};border:1px solid var(--SmartThemeBorderColor);border-radius:8px}`});
  const folder=name=>page.locator('.cla-preset-folder').filter({has:page.locator('.cla-preset-fold-name').getByText(name,{exact:true})});
  const row=id=>page.locator(`[data-pm-identifier="${id}"]`);

  const dragTo=async(source,target,hold=0)=>{
   await target.scrollIntoViewIfNeeded();
   const rect=await source.boundingBox(),start={x:rect.x+rect.width/2,y:rect.y+rect.height/2};
   if(mobile){
    const cdp=await page.context().newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[start]});await page.waitForTimeout(320);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x,y:start.y+8}]});await page.waitForTimeout(30);
    const box=await target.boundingBox(),end={x:box.x+box.width/2,y:box.y+box.height-3};
    for(let i=1;i<=10;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x+(end.x-start.x)*i/10,y:start.y+(end.y-start.y)*i/10}]});await page.waitForTimeout(20)}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   }else{
    await page.mouse.move(start.x,start.y);await page.mouse.down();if(hold)await page.waitForTimeout(hold);await page.mouse.move(start.x,start.y+8);await page.waitForTimeout(30);
    const box=await target.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height-3,{steps:12});await page.mouse.up();
   }
  };
  const settings=page.locator('.cla-preset-settings');
  assert.deepEqual(await page.locator('.cla-preset-fold-name').allTextContents(),['基础设定','角色设定','剧情设定']);
  assert.equal(await page.evaluate(()=>[...groups.folderNodes.values()].every(r=>r.ancestors.length===0)),true);
  if(process.env.CLA_PRESET_RESTORE_ONLY==='1'){
   await page.evaluate(async()=>{fixtureOrder.find(item=>item.identifier==='x3').enabled=false;await draw()});
   const before=await page.evaluate(()=>snapshot());
   const more=folder('基础设定').locator('[data-cla-preset-action="folder-menu"]');
   const restore=page.getByRole('menuitem',{name:'恢复之前状态',exact:true});
   await more.click();assert.equal(await restore.isDisabled(),true);
   await page.getByRole('menuitem',{name:'整组禁用',exact:true}).click();
   await page.waitForFunction(()=>!actions.busy);
   assert.equal(await page.evaluate(()=>fixtureOrder.find(item=>item.identifier==='x2').enabled),false);
   await more.click();assert.equal(await restore.isDisabled(),false);
   await page.getByRole('menuitem',{name:'整组禁用',exact:true}).click();
   await page.waitForFunction(()=>!actions.busy);
   await page.evaluate(async()=>{await draw()});
   await more.click();assert.equal(await restore.isDisabled(),false,'native list refresh preserves undo');
   await page.screenshot({path:`${process.env.CLA_PRESET_SCREENSHOT_PREFIX || '/tmp/cla-preset-flat'}-restore-${mobile?'mobile':'desktop'}.png`});
   await restore.click();await page.waitForFunction(()=>!actions.busy);
   assert.equal(await page.evaluate(()=>snapshot()),before,'restore preserves the original mixed states, content and order');
   assert.equal(await row('x2').locator('.prompt-manager-toggle-action').getAttribute('aria-pressed'),'true');
   assert.equal(await row('x3').evaluate(node=>node.classList.contains('completion_prompt_manager_prompt_disabled')),true);
   await more.click();assert.equal(await restore.isDisabled(),true,'successful restore consumes undo');
   await page.evaluate(()=>{actions.stop();guard.stop();tokens.stop();toggle.stop()});
   assert.deepEqual(errors,[]);
   console.log(`${mobile?'Mobile':'Desktop'}: folder menu disable, repeated disable, native refresh and mixed-state restore passed.`);
   await page.close();continue;
  }
  const core=await page.evaluate(()=>snapshot());
  await settings.locator('summary').click();
  const continuation=settings.getByRole('checkbox',{name:'未分区条目自动接续',exact:true,includeHidden:true});
  const fitting=settings.getByRole('checkbox',{name:'缩小条目名称以显示全文',exact:true,includeHidden:true});
  const compact=settings.getByRole('checkbox',{name:'紧凑条目布局',exact:true,includeHidden:true});
  const compactDensity=settings.getByRole('combobox',{name:'紧凑程度',exact:true,includeHidden:true});
  assert.equal(await continuation.isChecked(),false);assert.equal(await fitting.isChecked(),false);
  assert.equal(await compact.isChecked(),true);
  assert.equal(await compactDensity.inputValue(),'medium');
  assert.equal(await page.locator('[data-cla-preset-standalone]:visible').count(),4);
  assert.equal(await row('x5').isVisible(),true,'standalone prompts remain visible beside collapsed groups');
  assert.equal(await row('x5').getAttribute('data-cla-preset-attached'),null);
  assert.ok(await page.locator('[data-cla-preset-standalone="x5"]').evaluate(n=>parseFloat(getComputedStyle(n).marginTop))>=16);
  await settings.getByPlaceholder('搜索名称或内容').fill('临时补充');
  assert.equal(await folder('基础设定').isVisible(),false);
  assert.equal(await page.locator('[data-cla-preset-standalone]:visible').count(),1);
  await settings.getByPlaceholder('搜索名称或内容').fill('');
  await folder('基础设定').locator('.cla-preset-fold-toggle').click();await page.evaluate(()=>groups.foldMotion?.finish());
  const textStyle=()=>row('x2').locator('.prompt-manager-inspect-action').evaluate(n=>({size:parseFloat(getComputedStyle(n).fontSize),overflow:n.scrollWidth>n.clientWidth+1,nowrap:getComputedStyle(n).whiteSpace}));
  const controls=()=>row('x2').evaluate(n=>[...n.querySelectorAll('.drag-handle,.fa-asterisk,.prompt_manager_prompt_controls,.prompt_manager_prompt_tokens')].map(e=>[getComputedStyle(e).fontSize,e.getBoundingClientRect().width]));
  const density=()=>row('x2').evaluate(node=>{
   node.getAnimations().forEach(animation=>animation.finish());
   const controls=node.querySelector('.prompt_manager_prompt_controls');
   const toggle=controls.querySelector('.prompt-manager-toggle-action');
   return {row:node.getBoundingClientRect().height,width:controls.getBoundingClientRect().width,
    toggle:toggle.getBoundingClientRect().height, gap:parseFloat(getComputedStyle(controls).columnGap)};
  });
  await page.waitForFunction(()=>{
   const row=document.querySelector('[data-pm-identifier=x2]');
   return parseFloat(getComputedStyle(row).borderTopWidth)>0;
  });
  const tight=await density();
  await row('x2').evaluate(node=>node.dataset.fixtureDensity='original');
  await compact.uncheck();
  const roomy=await density();
  assert.ok(roomy.width-tight.width>=8,JSON.stringify({tight,roomy}));
  assert.ok(roomy.row>tight.row,JSON.stringify({tight,roomy}));
  assert.equal(tight.toggle,mobile?38:28);
  assert.equal(tight.gap,1);
  assert.equal(await compactDensity.isDisabled(),true);
  await compact.check();
  assert.equal(await compactDensity.isDisabled(),false);
  assert.deepEqual(await density(),tight);
  await compactDensity.selectOption('light');
  const light=await density();
  assert.ok(light.width>tight.width&&light.row>tight.row,JSON.stringify({light,tight}));
  assert.ok(light.row-tight.row<=10,JSON.stringify({light,tight}));
  await compactDensity.selectOption('tight');
  const smallest=await density();
  assert.ok(smallest.width<tight.width&&smallest.row<tight.row,JSON.stringify({smallest,tight}));
  await page.evaluate(()=>{presetName='UI B';groups.render()});
  assert.equal(await compactDensity.inputValue(),'medium');
  await page.evaluate(()=>{presetName='UI A';groups.render()});
  assert.equal(await compactDensity.inputValue(),'tight');
  await settings.locator('summary').click();
  await compactDensity.selectOption('medium');
  assert.equal(await row('x2').getAttribute('data-fixture-density'),'original','density changes retain the native row');
  const baseText=await textStyle(),baseControls=await controls();
  const shortSize=await row('x3').locator('.prompt-manager-inspect-action').evaluate(n=>getComputedStyle(n).fontSize);
  await fitting.check();
  await page.waitForFunction(()=>{const t=document.querySelector('[data-pm-identifier=x2] .prompt-manager-inspect-action');return !!t.style.fontSize&&t.scrollWidth<=t.clientWidth+1});
  assert.ok((await textStyle()).size<baseText.size);assert.equal((await textStyle()).nowrap,'nowrap');
  assert.deepEqual(await controls(),baseControls,'name fitting cannot resize icons, controls or token columns');
  await compactDensity.selectOption('tight');
  await page.waitForFunction(()=>{const t=document.querySelector('[data-pm-identifier=x2] .prompt-manager-inspect-action');return t.scrollWidth<=t.clientWidth+1});
  await compactDensity.selectOption('medium');
  await page.waitForFunction(()=>{const t=document.querySelector('[data-pm-identifier=x2] .prompt-manager-inspect-action');return t.scrollWidth<=t.clientWidth+1});
  assert.equal(await row('x3').locator('.prompt-manager-inspect-action').evaluate(n=>getComputedStyle(n).fontSize),shortSize);
  const fittedSize=(await textStyle()).size;
  await compact.uncheck();
  await page.waitForFunction(size=>parseFloat(getComputedStyle(document.querySelector('[data-pm-identifier=x2] .prompt-manager-inspect-action')).fontSize)<size,fittedSize);
  assert.equal((await textStyle()).overflow,false);
  await compact.check();
  await page.locator('#completion_prompt_manager').evaluate(n=>n.style.width='330px');
  await page.waitForFunction(()=>{const t=document.querySelector('[data-pm-identifier=x2] .prompt-manager-inspect-action');return t.scrollWidth<=t.clientWidth+1});
  assert.equal((await textStyle()).overflow,false);
  await page.locator('#completion_prompt_manager').evaluate(n=>n.style.width='');
  await fitting.uncheck();assert.equal((await textStyle()).size,baseText.size);
  assert.equal(await page.evaluate(()=>groups.nameFit===null),true,'disabled fitting releases its observer and font overrides');
  await settings.screenshot({path:`${process.env.CLA_PRESET_SCREENSHOT_PREFIX || '/tmp/cla-preset-flat'}-options-${mobile?'mobile':'desktop'}.png`});
  await settings.locator('summary').click();await page.locator('#drawer').evaluate(n=>n.scrollTop=0);
  await page.waitForTimeout(260);
  await page.screenshot({path:`${process.env.CLA_PRESET_SCREENSHOT_PREFIX || '/tmp/cla-preset-flat'}-standalone-${mobile?'mobile':'desktop'}.png`,fullPage:true});
  if(process.env.CLA_PRESET_LAYOUT_ONLY==='1'){
   assert.equal(await page.evaluate(()=>snapshot()),core,'layout preferences preserve prompt content and order');
   const layout=await row('x2').evaluate(node=>{
    const name=node.querySelector('[data-pm-name]').getBoundingClientRect();
    const controls=node.querySelector('.prompt_manager_prompt_controls').getBoundingClientRect();
    const tokens=node.querySelector('.prompt_manager_prompt_tokens').getBoundingClientRect();
    return {overlap:name.right>controls.left+1||controls.right>tokens.left+1,overflow:node.scrollWidth>node.clientWidth+1};
   });
   assert.equal(layout.overlap,false);assert.equal(layout.overflow,false);
   await page.evaluate(()=>{actions.stop();guard.stop();tokens.stop();toggle.stop()});
   assert.equal(await page.locator('.cla-preset-compact,[data-cla-preset-density]').count(),0);
   assert.deepEqual(errors,[]);
   console.log(`${mobile?'Mobile light':'Desktop dark'}: layout sizes, native row reuse, per-preset preferences, name fitting, cleanup passed. ${JSON.stringify({tight,light,smallest,roomy,layout})}`);
   await page.close();continue;
  }
  await settings.locator('summary').click();
  await continuation.check();
  assert.equal(await page.locator('[data-cla-preset-standalone]:visible').count(),1);
  await folder('基础设定').locator('.cla-preset-fold-toggle').click();await page.evaluate(()=>groups.foldMotion?.finish());
  assert.equal(await row('x5').isVisible(),false);
  await continuation.uncheck();assert.equal(await row('x5').isVisible(),true);
  assert.equal(await page.locator('[data-cla-preset-standalone="x5"]').isVisible(),true);
  await continuation.check();
  assert.equal(await page.evaluate(()=>snapshot()),core,'both display options leave native data untouched');
  await settings.getByRole('button',{name:'新建分组',exact:true}).click();
  assert.match(await page.locator('.cla-preset-group-feedback').textContent(),/选择连续范围/);
  await folder('基础设定').locator('.cla-preset-fold-toggle').click();
  await page.evaluate(()=>groups.foldMotion?.finish());
  assert.equal(await row('x5').isVisible(),true); assert.equal(await row('x6').isVisible(),true);
  assert.equal(await row('x1').isVisible(),false); assert.equal(await row('x4').isVisible(),false);
  assert.equal(await page.locator('.cla-preset-unassigned[data-cla-preset-unassigned]:visible').count(),1);
  assert.equal(await row('x7').getAttribute('data-cla-preset-attached'),null);
  assert.equal(await row('x8').getAttribute('data-cla-preset-attached'),null);
  const geometry=await row('x2').evaluate(node=>{
   const text=node.querySelector('a.prompt-manager-inspect-action, .completion_prompt_manager_prompt_name > span[title]:not(.fa-solid)');
   const name=node.querySelector('.completion_prompt_manager_prompt_name');
   const control=node.querySelector('.prompt_manager_prompt_controls');const token=node.querySelector('.prompt_manager_prompt_tokens');
   const s=getComputedStyle(text),n=name.getBoundingClientRect(),c=control.getBoundingClientRect(),t=token.getBoundingClientRect();
   return {whiteSpace:s.whiteSpace,ellipsis:s.textOverflow,overflow:s.overflow,overlap:n.right>c.left+1,tokenOverlap:c.right>t.left+1,textWidth:text.scrollWidth,textClient:text.clientWidth,nameWidth:n.width,display:s.display,clipped:text.scrollWidth>text.clientWidth};
  });
  assert.equal(geometry.whiteSpace,'nowrap');assert.equal(geometry.ellipsis,'ellipsis');assert.equal(geometry.overflow,'hidden');assert.equal(geometry.overlap,false);assert.equal(geometry.tokenOverlap,false);assert.equal(geometry.clipped,true,JSON.stringify(geometry));
  assert.equal(await folder('基础设定').locator('.cla-preset-fold-header').evaluate(n=>getComputedStyle(n).backgroundColor),'rgba(0, 0, 0, 0)');
  await settings.getByRole('checkbox',{name:'显示分区标记条目',exact:true}).check();
  assert.equal(await row('x1').isVisible(),true); assert.equal(await row('x4').isVisible(),true);
  await settings.getByRole('checkbox',{name:'显示分区标记条目',exact:true}).uncheck();
  await settings.getByPlaceholder('搜索名称或内容').fill('临时补充');
  assert.equal(await folder('基础设定').isVisible(),true);assert.equal(await row('x5').isVisible(),true);assert.equal(await row('x2').isVisible(),false);
  await settings.getByPlaceholder('搜索名称或内容').fill('');
  await settings.getByRole('combobox',{name:'条目筛选',exact:true}).selectOption('disabled');
  assert.equal(await row('x5').isVisible(),true);assert.equal(await row('x6').isVisible(),true);
  await settings.getByRole('combobox',{name:'条目筛选',exact:true}).selectOption('all');
  await folder('基础设定').locator('.cla-preset-fold-toggle').click();await page.evaluate(()=>groups.foldMotion?.finish());
  assert.equal(await row('x5').isVisible(),false);assert.equal(await page.locator('.cla-preset-unassigned[data-cla-preset-unassigned]:visible').count(),0);
  await settings.getByRole('button',{name:'原始顺序',exact:true}).click();
  assert.equal(await row('x5').isVisible(),true);assert.equal(await row('x1').isVisible(),true);assert.equal(await page.locator('.cla-preset-unassigned').count(),0);
  await settings.getByRole('button',{name:'分类浏览',exact:true}).click();
  assert.equal(await page.evaluate(()=>snapshot()),core,'automatic layout/filtering/folding leaves prompts, order and enabled untouched');
  await page.evaluate(()=>{groups.ask=async()=> '互动规则';actions.selection.enter();actions.selection.selected=new Set(['x12','x13']);actions.selection.render()});
  await settings.getByRole('button',{name:'新建分组',exact:true}).click();
  await folder('互动规则').waitFor();
  assert.equal(await folder('互动规则').locator('.cla-preset-fold-badge').textContent(),'手动分组');
  await compact.uncheck();
  await page.evaluate(()=>{presetName='UI B';groups.render()});assert.equal(await folder('互动规则').count(),0);assert.equal(await continuation.isChecked(),false);assert.equal(await compact.isChecked(),true);
  await page.evaluate(()=>{presetName='UI A';groups.render()});assert.equal(await folder('互动规则').count(),1);assert.equal(await continuation.isChecked(),true);assert.equal(await compact.isChecked(),false);
  if (!await compact.isVisible()) await settings.locator('summary').click();
  await compact.check();
  assert.equal(await page.evaluate(()=>snapshot()),core,'manual metadata and preset switching never touch native data');
  await page.evaluate(()=>{groups.setFold(groups.context(),[...groups.folderNodes.keys()],false);groups.foldMotion?.finish()});
  await page.locator('#drawer').evaluate(n=>n.scrollTop=0);
  await page.waitForTimeout(260);
  await page.screenshot({path:`${process.env.CLA_PRESET_SCREENSHOT_PREFIX || '/tmp/cla-preset-flat'}-${mobile?'mobile-light':'desktop-dark'}.png`,fullPage:true});
  await page.evaluate(()=>{groups.setFold(groups.context(),[...groups.folderNodes.keys()],true);groups.setFold(groups.context(),[[...groups.folderNodes.values()].find(r=>r.folder.name==='基础设定').folder.id],false);groups.foldMotion?.finish();actions.selection.enter();actions.selection.selected=new Set(['x5','x6']);actions.selection.render()});
  await page.waitForTimeout(260);
  const dragBefore=await page.evaluate(()=>({order:manager.serviceSettings.prompt_order[0].order.map(p=>p.identifier),saves,prompts:JSON.stringify(manager.serviceSettings.prompts),enabled:Object.fromEntries(manager.serviceSettings.prompt_order[0].order.map(p=>[p.identifier,p.enabled]))}));
  await dragTo(row('x5').locator('.drag-handle'),folder('互动规则'));
  await page.waitForTimeout(150);
  const dragAfter=await page.evaluate(()=>({order:manager.serviceSettings.prompt_order[0].order.map(p=>p.identifier),saves,prompts:JSON.stringify(manager.serviceSettings.prompts),enabled:Object.fromEntries(manager.serviceSettings.prompt_order[0].order.map(p=>[p.identifier,p.enabled]))}));
  assert.equal(dragAfter.saves,dragBefore.saves+1,'one native save for a multi-row drag');
  assert.ok(dragAfter.order.indexOf('x5')>dragAfter.order.indexOf('x13') && dragAfter.order.indexOf('x5')<dragAfter.order.indexOf('x14'),JSON.stringify(dragAfter.order));
  assert.equal(dragAfter.order[dragAfter.order.indexOf('x5')+1],'x6');
  assert.deepEqual(dragAfter.order.filter(id=>!['x5','x6'].includes(id)),dragBefore.order.filter(id=>!['x5','x6'].includes(id)));
  assert.equal(dragAfter.prompts,dragBefore.prompts);assert.deepEqual(dragAfter.enabled,dragBefore.enabled);
  await page.evaluate(()=>{groups.setFold(groups.context(),[...groups.folderNodes.keys()],true);groups.foldMotion?.finish()});await page.waitForTimeout(260);
  const blockBefore=await page.evaluate(()=>({order:manager.serviceSettings.prompt_order[0].order.map(p=>p.identifier),saves,ids:[...groups.folderNodes.values()].find(r=>r.folder.name==='互动规则').ids}));
  assert.deepEqual(blockBefore.ids,['x12','x13','x5','x6']);
  await dragTo(folder('互动规则').locator('.cla-preset-folder-drag-handle'),folder('剧情设定'),300);
  await page.waitForTimeout(150);
  const blockAfter=await page.evaluate(()=>({order:manager.serviceSettings.prompt_order[0].order.map(p=>p.identifier),saves}));
  assert.equal(blockAfter.saves,blockBefore.saves+1);assert.ok(blockAfter.order.indexOf('x12')>blockAfter.order.indexOf('x17'));
  assert.deepEqual(blockAfter.order.filter(id=>blockBefore.ids.includes(id)),blockBefore.ids);
  assert.deepEqual(blockAfter.order.filter(id=>!blockBefore.ids.includes(id)),blockBefore.order.filter(id=>!blockBefore.ids.includes(id)));
  await page.evaluate(()=>{
   const before=snapshot();groups.removeGroup([...groups.folderNodes.values()].find(r=>r.folder.name==='互动规则').folder);
   if(snapshot()!==before)throw Error('removeGroup changed native data');
  });
  assert.equal(await folder('互动规则').count(),0);
  await page.evaluate(()=>{
   groups.saveMeta(groups.context(),{...groups.meta(groups.context()),fitNames:true});groups.render();
   const fitting=groups.nameFit;
   groups.suspend();
   if(groups.nameFit!==null||fitting.list!==null||fitting.saved.size)throw Error('name fitting retained resources on suspend');
   if(!groups.restoreView()||!groups.nameFit)throw Error('name fitting preference did not resume');
  });
  await page.evaluate(()=>{actions.stop();guard.stop();tokens.stop();toggle.stop()});
  assert.equal(await page.locator('.cla-preset-unassigned, [data-cla-preset-attached], [data-cla-preset-marker], [data-cla-preset-standalone-row]').count(),0);
  assert.equal(await page.locator('.cla-preset-compact').count(),0);
  assert.deepEqual(errors,[]);
  console.log(`${mobile?'Mobile light':'Desktop dark'}: optional continuation, standalone separators, name fitting/restore/resize, flat sections, filters, preset preferences, native multi-row/group drag and cleanup passed. ${JSON.stringify({geometry,tight,roomy})}`);
  await page.close();
 }
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve))}
