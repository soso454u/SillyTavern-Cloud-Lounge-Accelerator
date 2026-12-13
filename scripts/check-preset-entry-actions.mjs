// Optional browser regression against the official PromptManager editor/list.
// CLA_NATIVE_PROMPT_MANAGER and CLA_NATIVE_PROMPT_CSS point to downloaded native
// files; only imports, template rendering, sortable and server writes are mocked.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const native = await readFile(process.env.CLA_NATIVE_PROMPT_MANAGER, 'utf8');
const nativeCss = await readFile(process.env.CLA_NATIVE_PROMPT_CSS, 'utf8');
// Compare surface appearance directly with the menu CSS from release 2.1.45.
const referenceMenuStyles = process.env.CLA_PRESET_MENU_REFERENCE_CSS
    ? (await readFile(process.env.CLA_PRESET_MENU_REFERENCE_CSS, 'utf8')).replaceAll('.cla-preset-entry-menu', '.cla-preset-menu-reference')
    : '';
const source = await readFile(new URL('../modules/preset-entry-actions.js', import.meta.url), 'utf8');
const style = await readFile(new URL('../style.css', import.meta.url), 'utf8');
const theme = process.env.CLA_REGEX_THEME_CSS ? await readFile(process.env.CLA_REGEX_THEME_CSS, 'utf8') : '';
const stub = `
export const DOMPurify={sanitize:x=>x};
export const event_types={}; export const eventSource={on(){}};
export const is_send_press=false, main_api='openai', is_group_generating=false, power_user={};
export const substituteParams=x=>{if(String(x).includes('{{setvar'))window.macroEffects=(window.macroEffects||0)+1;return x};
export class Message{} export class MessageCollection{} export class TokenHandler {getCounts(){return {}}}
export const debounce=f=>f; export const waitUntilCondition=async()=>{window.nativeRenderWaits=(window.nativeRenderWaits||0)+1};
export const escapeHtml=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
export const uuidv4=()=>crypto.randomUUID(); export const debounce_timeout={relaxed:1};
export const renderTemplateAsync=async name=>name==='promptManagerListHeader'?'<li class="completion_prompt_manager_list_head"><span>名称</span><span></span><span>Token</span></li>':'';
export const Popup={show:{confirm:async()=>window.confirmChoice}};
export const t=(parts,...args)=>parts.reduce((s,p,i)=>s+p+(args[i]??''),'');
export const isMobile=()=>false;
`;
const formFields = {
    name: '<input>', role: '<select><option>system</option><option>user</option><option>assistant</option></select>', prompt: '<textarea></textarea>',
    injection_position: '<select><option value="0">相对</option><option value="1">深度</option></select>', injection_depth: '<input type="number">',
    injection_order: '<input type="number">', injection_trigger: '<select multiple><option value="normal">normal</option></select>', forbid_overrides: '<input type="checkbox">',
};
const fields = Object.entries(formFields).map(([name, html]) => html.replace('>', ` id="completion_prompt_manager_popup_entry_form_${name}">`)).join('');
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/native.css"><link rel="stylesheet" href="/style.css"><style>${referenceMenuStyles}\n${theme}
*{box-sizing:border-box}body{margin:8px;font:16px sans-serif;background:#b6a19a;color:#252525;--SmartThemeBodyColor:#252525;--SmartThemeBlurTintColor:#ded0c8;--SmartThemeBorderColor:#777;--mainFontSize:16px}
#completion_prompt_manager{width:100%;max-width:550px}ul{padding:0;list-style:none}button{cursor:pointer}#completion_prompt_manager_popup{display:none;padding:12px;background:#ddd}textarea,input,select{max-width:100%}textarea{display:block;width:100%;height:100px}.menu_button{border:1px solid #888;border-radius:5px;padding:5px}.fa-ellipsis::before{content:'⋯'}
</style><body class="cla-preset-drag-guard"><div id="preset-drawer" class="drawer-content openDrawer"><div id="completion_prompt_manager"></div></div><div id="completion_prompt_manager_popup"><div id="completion_prompt_manager_popup_edit">${fields}
<div id="completion_prompt_manager_depth_block"></div><div id="completion_prompt_manager_order_block"></div><div id="completion_prompt_manager_forbid_overrides_block"></div>
<div id="completion_prompt_manager_popup_entry_source_block"><span id="completion_prompt_manager_popup_entry_source"></span></div>
<button id="completion_prompt_manager_popup_entry_form_save">保存</button><button id="completion_prompt_manager_popup_entry_form_reset">重置</button><button id="completion_prompt_manager_popup_entry_form_close">取消</button></div>
<div id="completion_prompt_manager_popup_inspect"><div id="completion_prompt_manager_popup_entry_form_inspect_list"></div></div><button id="completion_prompt_manager_popup_close_button">关闭</button></div>
<input id="openai_max_context" hidden><input id="openai_max_tokens" hidden>
<script type="module">
import {PromptManager} from '/native.js'; import {PresetEntryActions} from '/actions.js'; import {PresetTokenPreview} from '/tokens.js';
window.$=selector=>{const element=typeof selector==='string'?document.querySelector(selector):selector;const result={0:element,on:()=>result,off:()=>result,first:()=>result,slideDown:()=>{element.style.display='block';return result},slideUp:()=>{element.style.display='none';return result},addClass:c=>{element.classList.add(c);return result},removeClass:c=>{element.classList.remove(c);return result},sortable:()=>result};return result};
window.confirmChoice=true;window.saves=0;window.confirmations=[];
window.manager=new PromptManager();
const custom={identifier:'custom',name:'身份：强破限 · 很长的自定义预设条目名称',role:'assistant',content:'原始正文',system_prompt:false,marker:false,injection_position:1,injection_depth:3,injection_order:42,injection_trigger:['normal']};
manager.init({prefix:'completion_',containerIdentifier:'completion_prompt_manager',promptOrder:{strategy:'character'}},{prompts:[custom,{identifier:'main',name:'主提示词',system_prompt:true,marker:false,content:'主提示词'},{identifier:'chatHistory',name:'聊天记录',system_prompt:true,marker:true}],prompt_order:[{character_id:1,order:[{identifier:'main',enabled:true},{identifier:'custom',enabled:true},{identifier:'chatHistory',enabled:true}]}]});
manager.activeCharacter={id:1};
manager.tryGenerate=async()=>{window.nativeDryRuns=(window.nativeDryRuns||0)+1};
manager.renderPromptManager=async()=>{window.nativeHeaderBuilds=(window.nativeHeaderBuilds||0)+1;manager.containerElement.innerHTML='<button id="native-new-prompt" title="新提示词">＋</button><ul id="completion_prompt_manager_list"></ul>';manager.listElement=document.querySelector('ul');document.getElementById('native-new-prompt').addEventListener('click',manager.handleNewPrompt)};
manager.saveServiceSettings=async()=>{window.saves++;if(window.failSave)throw Error('offline');localStorage.setItem('preset',JSON.stringify(manager.serviceSettings))};
window.adapter=new PresetEntryActions();
await manager.renderPromptManager();await manager.renderPromptManagerListItems();await adapter.start();window.tokenCalls=[];window.model='model-A';
const handlers = new Map(), counted = [];
const eventTypes = { CHAT_COMPLETION_SETTINGS_READY: 'settings', CHAT_CHANGED: 'chat', GENERATION_ENDED: 'end' };
const eventSource = { on: (name, listener) => handlers.set(name, listener), removeListener: name => handlers.delete(name) };
const reply = Response.json({ usage: { prompt_tokens: 777 } });
const generation = Promise.resolve(reply);
const nativeFetch = (url, init) => {
    if (!url.startsWith('/api/tokenizers/')) return generation;
    counted.push(JSON.parse(init.body));
    return Promise.resolve(Response.json({ token_count: 49442 }));
};
const fetchTarget = { fetch: nativeFetch };
window.sentTest = { handlers, counted, reply, generation, nativeFetch, fetchTarget };
window.tokens = new PresetTokenPreview({ delay:40, sentOptions: { eventTypes, eventSource, fetchTarget,
    getCurrentChatId: () => 'test-chat', getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) } });
await tokens.start();window.ready=true;
</script>`;
const assets = new Map([['/native.js', native.replace(/from ['"][^'"]+['"]/g, "from '/stub.js'")], ['/stub.js', stub], ['/actions.js', source], ['/style.css', style], ['/native.css', nativeCss]]);
assets.set('/preset-entry-groups.js', await readFile(new URL('../modules/preset-entry-groups.js', import.meta.url), 'utf8'));
for (const file of ['preset-entry-selection', 'preset-folder-model', 'preset-section-boundaries', 'preset-grouped-drag', 'preset-fold-motion', 'preset-scroll-anchor', 'preset-drag-guard', 'preset-row-index', 'preset-method-hooks', 'preset-sortable-setup', 'preset-name-fit']) assets.set(`/${file}.js`, await readFile(new URL(`../modules/${file}.js`, import.meta.url), 'utf8'));
assets.set('/modules/preset-method-hooks.js', await readFile(new URL('../modules/preset-method-hooks.js', import.meta.url), 'utf8'));
assets.set('/sent-prompt-total.js', await readFile(new URL('../modules/sent-prompt-total.js', import.meta.url), 'utf8'));
assets.set('/tokens.js', await readFile(new URL('../modules/preset-token-preview.js', import.meta.url), 'utf8'));
assets.set('/adapters/preset-panel.js', await readFile(new URL('../adapters/preset-panel.js', import.meta.url), 'utf8'));
assets.set('/tokenizers.js', `export const getTokenizerModel=()=>window.model;export const countTokensOpenAIAsync=async message=>{window.tokenCalls.push(message);await window.tokenGate;if(window.tokenFail)throw Error('offline');return message.content.length+message.role.length};`);
assets.set('/openai.js', 'export const promptManager=window.manager;export const oai_settings={preset_settings_openai:"fixture"};export const getChatCompletionModel=()=>window.model;');
assets.set('/popup.js', `export const Popup={show:{confirm:async(header,text)=>{const content=header?'<h3>'+header+'</h3>'+text:text;window.confirmations.push(content instanceof HTMLElement?content.textContent:content);return window.confirmChoice?1:0}}};`);
const server = createServer((req, res) => {res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'text/html');res.end(assets.get(req.url)??html)});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
    browser=await chromium.launch({headless:true,...(process.env.CLA_BROWSER_EXECUTABLE?{executablePath:process.env.CLA_BROWSER_EXECUTABLE}:{})});
    for(const mobile of [false,true]) {
        if (process.env.CLA_PRESET_TOUCH_ONLY === '1' && !mobile) continue;
        const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:900},hasTouch:mobile,isMobile:mobile});
        page.setDefaultTimeout(5000);
        const errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.waitForFunction(()=>window.ready, null, { timeout: 5000 }).catch(error => { throw new Error(errors.join('\n') || error.message); });
        const baseline = await page.evaluate(async () => {
            const drawer = document.getElementById('preset-drawer');
            window.nativeRenderWaits = 0; window.nativeHeaderBuilds = 0;
            const saved = JSON.stringify(manager.serviceSettings);
            adapter.groups.rawOrder = true; adapter.groups.query = '主'; adapter.groups.render();
            drawer.className = 'drawer-content closedDrawer';
            for (let cycle = 0; cycle < 100; cycle++) manager.render(false);
            manager.render(true);
            await new Promise(resolve => setTimeout(resolve, 0));
            const hidden = { waits: nativeRenderWaits, dryRuns: nativeDryRuns, builds: nativeHeaderBuilds, actions: adapter.nodes.size };
            drawer.className = 'drawer-content openDrawer';
            await new Promise(resolve => setTimeout(resolve, 0));
            const idle = adapter.getLifecycleDiagnostics();
            for (let cycle = 0; cycle < 10; cycle++) {
                drawer.className = 'drawer-content closedDrawer';
                for (let render = 0; render < 20; render++) manager.render(false);
                await Promise.resolve();
                drawer.className = 'drawer-content openDrawer';
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            if (!adapter.groups.rawOrder || adapter.groups.query !== '主') throw Error('drawer reopening lost view/filter state');
            const after = adapter.getLifecycleDiagnostics();
            adapter.groups.rawOrder = false; adapter.groups.query = ''; adapter.decorate();
            if (JSON.stringify(manager.serviceSettings) !== saved) throw Error('visual refresh changed preset data');
            return { hidden, builds: nativeHeaderBuilds, idle, after, observerActive: !!adapter.panelAdapter.observer };
        });
        assert.deepEqual(baseline.hidden, { waits: 1, dryRuns: 1, builds: 0, actions: 0 });
        assert.equal(baseline.builds, 11, 'each drawer reopening builds the current view once');
        assert.deepEqual(baseline.after, baseline.idle, 'plugin resource counts stay stable across repeated hidden render cycles');
        assert.equal(baseline.observerActive, true);
        console.log((mobile?'Touch':'Desktop')+': native hidden render/dry-run, coalesced reopening, and 10 idle lifecycle comparisons passed');
        const click=async selector=>mobile?await page.locator(selector).tap():await page.locator(selector).click();
        const menu=async id=>click(`[data-pm-identifier="${id}"] [data-cla-preset-action="menu"]`);
        const save='#completion_prompt_manager_popup_entry_form_save';
        const name='#completion_prompt_manager_popup_entry_form_name';
        const promptField='#completion_prompt_manager_popup_entry_form_prompt';
        const customTokens=()=>page.locator('[data-pm-identifier="custom"] .prompt_manager_prompt_tokens');
        const initialRow = await page.evaluate(() => {
            const target = document.querySelector('[data-pm-identifier="custom"] .prompt-manager-edit-action');
            const path = [];
            for (let node = target; node; node = node.parentElement) path.push([node.tagName, node.id, node.className, node.getAttribute('style'), getComputedStyle(node).display]);
            const rect = target.getBoundingClientRect();
            return { visible: rect.width > 0 && rect.height > 0, width: rect.width, height: rect.height, path };
        });
        assert.equal(initialRow.visible, true, JSON.stringify(initialRow));
        await click('[data-pm-identifier="custom"] .prompt-manager-edit-action');
        await page.fill(promptField,'{{setvar::x::y}}');
        await page.waitForFunction(()=>document.querySelector('.cla-preset-token-preview')?.textContent==='草稿：25 tokens');
        assert.equal(await page.evaluate(()=>window.macroEffects||0),0,'counting must not execute macros');
        await page.fill(promptField,'实时编辑正文测试');
        await page.waitForFunction(()=>document.querySelector('.cla-preset-token-preview')?.textContent==='草稿：17 tokens');
        assert.equal(await customTokens().getAttribute('data-cla-preset-raw-tokens'),'17');
        assert.equal(await customTokens().getAttribute('data-pm-tokens'),'-');
        assert.equal(await customTokens().evaluate(cell=>getComputedStyle(cell,'::after').content),'"17"');

        assert.equal(await page.evaluate(()=>manager.getPromptById('custom').content),'原始正文','typing cannot save draft content');
        await click('#completion_prompt_manager_popup_entry_form_close');
        await page.waitForFunction(()=>document.querySelector('[data-pm-identifier="custom"] .prompt_manager_prompt_tokens').dataset.claPresetRawTokens==='13');
        assert.equal(await page.locator('.cla-preset-token-preview').count(),0);
        await click('[data-pm-identifier="custom"] .prompt-manager-edit-action');
        await page.fill(promptField,'保存后的内容');await click(save);
        await page.waitForFunction(()=>document.querySelector('[data-pm-identifier="custom"] .prompt_manager_prompt_tokens').dataset.claPresetRawTokens==='15');
        assert.equal(await page.evaluate(()=>manager.getPromptById('custom').content),'保存后的内容');
        await click('[data-pm-identifier="custom"] .prompt-manager-edit-action');
        await page.evaluate(()=>{window.tokenGate=new Promise(resolve=>window.releaseToken=resolve)});
        await page.fill(promptField,'旧草稿');
        await page.waitForFunction(()=>tokenCalls.at(-1)?.content==='旧草稿');
        await page.fill(promptField,'最新草稿');
        await page.evaluate(()=>releaseToken());
        await page.waitForFunction(()=>document.querySelector('.cla-preset-token-preview')?.textContent==='草稿：13 tokens');
        assert.equal(await customTokens().getAttribute('data-cla-preset-raw-tokens'),'13','late response cannot overwrite newer input');
        await page.selectOption('#completion_prompt_manager_popup_entry_form_role','user');
        await page.waitForFunction(()=>document.querySelector('.cla-preset-token-preview')?.textContent==='草稿：8 tokens');
        await click('#completion_prompt_manager_popup_entry_form_close');
        await page.evaluate(async()=>{
            manager.tokenHandler = { getCounts: () => ({ chatHistory: 31, custom: 578 }) };
            manager.serviceSettings.openai_max_context = 1000;
            manager.serviceSettings.openai_max_tokens = 100;
            manager.tokenUsage = 850;
            const header = document.createElement('div');
            header.className = 'completion_prompt_manager_header';
            header.innerHTML = '<div><span data-i18n="Total Tokens:">总 Token 数量：</span> ' + manager.tokenUsage + ' </div>';
            manager.containerElement.prepend(header);
            await manager.renderPromptManagerListItems();
        });
        const historyTokens = page.locator('[data-pm-identifier="chatHistory"] .prompt_manager_prompt_tokens');
        const historyMarkup = await historyTokens.innerHTML();
        const total = page.locator('[data-i18n="Total Tokens:"]').locator('..');
        const nativeTotal = await total.innerHTML();
        assert.equal(await total.isVisible(),true);
        assert.match(nativeTotal,/总 Token 数量：<\/span> 850/);
        assert.match(historyMarkup,/fa-triangle-exclamation/);
        await click('[data-pm-identifier="custom"] .prompt-manager-edit-action');
        await page.fill(promptField,'计数只在编辑框预览');
        await page.waitForFunction(()=>document.querySelector('.cla-preset-token-preview')?.textContent==='草稿：18 tokens');
        assert.equal(await customTokens().getAttribute('data-pm-tokens'),'578');
        assert.equal(await customTokens().getAttribute('data-cla-preset-raw-tokens'),null);
        assert.equal(await historyTokens.innerHTML(),historyMarkup);
        assert.equal(await total.innerHTML(),nativeTotal,'draft counts leave the native caption and total intact');
        assert.equal(await total.isVisible(),true);
        assert.equal(await historyTokens.getAttribute('data-pm-tokens'),'31');
        assert.equal(await historyTokens.getAttribute('data-cla-preset-raw-tokens'),null);
        await click('#completion_prompt_manager_popup_entry_form_close');
        await page.evaluate(()=>window.saves=0);
        const trigger=page.locator('[data-pm-identifier="custom"] .cla-preset-entry-more');
        assert.equal(await trigger.evaluate(element=>element.tagName),'SPAN');
        assert.equal(await trigger.getAttribute('role'),'button');
        assert.equal(await trigger.evaluate(element=>element.classList.contains('menu_button')),false);
        // The trigger must follow native icon themes, while framed buttons
        // can independently change appearance without affecting it.
        for (const color of ['rgb(25, 35, 45)','rgb(225, 230, 235)']) {
            const themed=await page.addStyleTag({content:`.prompt_manager_prompt_controls>.fa-solid{color:${color}!important}.menu_button{background:purple!important;border:3px solid red!important;box-shadow:0 0 5px red!important}`});
            const icons=await page.evaluate(()=>{const row=document.querySelector('[data-pm-identifier="custom"]');const pick=element=>{const css=getComputedStyle(element);return Object.fromEntries(['color','backgroundColor','borderStyle','borderWidth','boxShadow','fontSize'].map(key=>[key,css[key]]));};return {more:pick(row.querySelector('.cla-preset-entry-more')),edit:pick(row.querySelector('.prompt-manager-edit-action'))};});
            assert.deepEqual(icons.more,icons.edit);await themed.evaluate(element=>element.remove());
        }
        await trigger.focus();await page.keyboard.press('Enter');assert.equal(await page.locator('.cla-preset-entry-menu').count(),1);
        await page.keyboard.press('Escape');assert.equal(await trigger.evaluate(element=>element===document.activeElement),true);
        await page.keyboard.press('Space');assert.equal(await page.locator('.cla-preset-entry-menu').count(),1);await page.keyboard.press('Escape');
        assert.equal(await page.locator('.cla-preset-entry-toolbar, [data-cla-preset-action="new"]').count(),0);
        await click('#native-new-prompt');await page.fill(name,'原生新建入口');await click('#completion_prompt_manager_popup_entry_form_close');
        assert.equal(await page.evaluate(()=>window.saves),0);
        await menu('chatHistory');await click('[data-cla-preset-action="after"]');await page.fill(name,'我的新条目');
        await page.fill('#completion_prompt_manager_popup_entry_form_prompt','写预设的内容');await click(save);
        await page.waitForFunction(()=>manager.serviceSettings.prompts.some(p=>p.name==='我的新条目'));
        await page.waitForSelector('[data-pm-identifier]:nth-last-child(1) .cla-preset-entry-more');
        assert.equal(await page.evaluate(()=>manager.serviceSettings.prompt_order[0].order.at(-1).enabled),false);
        await menu('custom');await click('[data-cla-preset-action="copy"]');
        assert.equal(await page.inputValue('#completion_prompt_manager_popup_entry_form_prompt'),'保存后的内容');
        assert.equal(await page.inputValue('#completion_prompt_manager_popup_entry_form_injection_depth'),'3');
        await page.fill(name,'副本');await click(save);await page.waitForFunction(()=>manager.serviceSettings.prompts.some(p=>p.name==='副本'));
        const copyId=await page.evaluate(()=>manager.serviceSettings.prompts.find(p=>p.name==='副本').identifier);
        await page.waitForSelector(`[data-pm-identifier="${copyId}"]`);
        assert.equal(await page.evaluate(()=>manager.serviceSettings.prompt_order[0].order[2].identifier),copyId);
        await menu('custom');await click('[data-cla-preset-action="before"]');await click('#completion_prompt_manager_popup_entry_form_close');
        assert.equal(await page.evaluate(()=>manager.serviceSettings.prompts.filter(p=>p.name==='新条目').length),0);
        await menu('main');assert.equal(await page.locator('[data-cla-preset-action="delete"]').isDisabled(),true);await page.keyboard.press('Escape');
        await page.evaluate(()=>window.confirmChoice=false);await menu(copyId);await click('[data-cla-preset-action="delete"]');
        assert.equal(await page.evaluate(id=>!!manager.getPromptById(id),copyId),true);
        await page.evaluate(()=>window.confirmChoice=true);await menu(copyId);await click('[data-cla-preset-action="remove"]');
        assert.ok(await page.evaluate(()=>confirmations.at(-1).includes('移出当前列表')&&!confirmations.at(-1).includes('[object')));
        await page.waitForFunction(id=>!manager.serviceSettings.prompt_order[0].order.some(p=>p.identifier===id),copyId);
        assert.equal(await page.evaluate(id=>!!manager.getPromptById(id),copyId),true);
        await page.waitForSelector('[data-pm-identifier="custom"] .cla-preset-entry-more');
        await menu('custom');await click('[data-cla-preset-action="delete"]');await page.waitForFunction(()=>!manager.getPromptById('custom'));
        assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('preset')).prompts.some(p=>p.identifier==='custom')),false);
        await page.waitForSelector('[data-pm-identifier="main"] .cla-preset-entry-more');
        await page.evaluate(()=>window.failSave=true);await menu('main');await click('[data-cla-preset-action="after"]');await page.fill(name,'失败保留草稿');await click(save);
        assert.equal(await page.inputValue(name),'失败保留草稿');assert.equal(await page.evaluate(()=>manager.serviceSettings.prompts.some(p=>p.name==='失败保留草稿')),false);
        await page.evaluate(()=>window.failSave=false);await click(save);await page.waitForFunction(()=>manager.serviceSettings.prompts.some(p=>p.name==='失败保留草稿'));
        await page.waitForSelector('[data-pm-identifier="main"] .cla-preset-entry-more');
        // Reproduce a theme that enlarges all buttons and gives them iOS blue text.
        await page.addStyleTag({content:'.menu_button:not(.cla-preset-entry-more){font:28px/40px sans-serif!important;min-height:60px!important;padding:12px!important;border-radius:22px!important;color:royalblue!important;-webkit-text-fill-color:royalblue!important;background:rgba(180,150,130,.23)!important;box-shadow:inset 0 0 0 1px #8884!important;text-align:center!important}'});
        for(const width of mobile ? [260,320,374] : [260,320,390,550]) {
            await page.evaluate(width=>manager.containerElement.style.width=width+'px',width);
            await menu('main');
            const bounds=await page.evaluate(()=>{const menu=document.querySelector('.cla-preset-entry-menu').getBoundingClientRect();const row=document.querySelector('[data-pm-identifier="main"]');const controls=row.querySelector('.prompt_manager_prompt_controls').getBoundingClientRect();const token=row.querySelector('.prompt_manager_prompt_tokens').getBoundingClientRect();const name=row.querySelector('.completion_prompt_manager_prompt_name').getBoundingClientRect();return {menuLeft:menu.left,menuRight:menu.right,viewport:innerWidth,overlap:controls.right>token.left+1||name.right>controls.left+1}});
            assert.ok(bounds.menuLeft>=0&&bounds.menuRight<=bounds.viewport);assert.equal(bounds.overlap,false,JSON.stringify({width,...bounds}));
            const compact=await page.evaluate(()=>{const menu=document.querySelector('.cla-preset-entry-menu');const button=menu.querySelector('button');const rect=menu.getBoundingClientRect();const css=getComputedStyle(button);return {width:rect.width,height:rect.height,rows:menu.querySelectorAll('button').length,buttonHeight:button.getBoundingClientRect().height,font:parseFloat(css.fontSize),color:css.color,fill:css.webkitTextFillColor,align:css.textAlign};});
            assert.ok(compact.width<=140&&compact.height<=compact.rows*28+40&&compact.buttonHeight===26&&compact.font<=13,JSON.stringify(compact));
            assert.equal(compact.color,'rgb(0, 0, 0)');assert.equal(compact.fill,'rgb(0, 0, 0)');
            assert.equal(compact.align,'center');
            await page.keyboard.press('Escape');
        }
        await page.evaluate(()=>manager.containerElement.style.width='100%');await menu('main');
        if (referenceMenuStyles) {
            for (const tint of ['rgba(70, 55, 50, 0.35)', 'rgba(25, 35, 45, 0.6)']) {
                const appearance=await page.evaluate(tint=>{
                    document.body.style.setProperty('--SmartThemeBlurTintColor',tint);
                    const reference=document.createElement('div');reference.className='cla-preset-menu-reference';reference.style.visibility='hidden';
                    const button=document.createElement('button');button.className='menu_button';button.style.setProperty('color','#000','important');reference.append(button);document.body.append(reference);
                    const pick=element=>{const css=getComputedStyle(element);return Object.fromEntries(['backgroundColor','backgroundImage','backdropFilter','borderRadius','borderColor','boxShadow','textShadow'].map(key=>[key,css[key]]));};
                    const menu=document.querySelector('.cla-preset-entry-menu');
                    const result={menu:pick(menu),native:pick(reference),button:pick(menu.querySelector('button')),nativeButton:pick(button)};
                    reference.remove();return result;
                },tint);
                assert.deepEqual(appearance.menu,appearance.native,'menu surface must match release 2.1.45');
                assert.deepEqual(appearance.button,appearance.nativeButton,'buttons must retain the 2.1.45 theme appearance');
                assert.equal(appearance.menu.backgroundColor,tint);
                assert.match(appearance.menu.backdropFilter,/blur\(/);
            }
            await page.evaluate(()=>document.body.style.removeProperty('--SmartThemeBlurTintColor'));
        }
        const dispatch = await page.evaluate(() => {
            const header = document.createElement('div');
            header.innerHTML = '<span data-i18n="Total Tokens:">总 Token 数量：</span> 279055 ';
            manager.containerElement.prepend(header);
            const { handlers, generation, fetchTarget, nativeFetch } = sentTest;
            const quiet = { type: 'quiet', messages: [{ role: 'system', content: '后台' }] };
            handlers.get('settings')(quiet);
            if (fetchTarget.fetch !== nativeFetch) throw Error('Quiet generation armed the observer');

            const request = { type: 'normal', messages: [
                { role: 'system', content: '提示' },
                { role: 'user', content: '发送前被裁剪的文字' },
            ] };
            handlers.get('settings')(request);
            request.messages.splice(1, 1, { role: 'user', content: '实际发送' });
            const result = fetchTarget.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: JSON.stringify(request) });
            return { samePromise: result === generation, restored: fetchTarget.fetch === nativeFetch };
        });
        assert.deepEqual(dispatch, { samePromise:true, restored:true });
        await page.waitForFunction(() => document.querySelector('[data-i18n="Total Tokens:"]')?.nextSibling.data === ' 49442 ');
        const sentTotal = page.locator('[data-i18n="Total Tokens:"]').locator('..');
        assert.equal(await sentTotal.innerHTML(), '<span data-i18n="Total Tokens:">总 Token 数量：</span> 49442 ');
        assert.deepEqual(await page.evaluate(() => ({ read: sentTest.reply.bodyUsed, counted: sentTest.counted })), {
            read: false,
            counted: [[{ role:'system',content:'提示' },{ role:'user',content:'实际发送' }]],
        });
        assert.equal(await historyTokens.getAttribute('data-pm-tokens'), '31');
        await page.evaluate(async () => {
            const node = document.querySelector('[data-i18n="Total Tokens:"]').parentElement;
            node.innerHTML = '<span data-i18n="Total Tokens:">总 Token 数量：</span> 280000 ';
            await manager.renderPromptManagerListItems();
        });
        assert.match(await sentTotal.innerHTML(), / 49442 $/, 'native rerender reapplies only the number');
        await page.evaluate(() => sentTest.handlers.get('chat')());
        assert.match(await sentTotal.innerHTML(), / 280000 $/, 'chat switch restores the native value');
        await page.screenshot({path:`/private/tmp/cla-preset-entries-${mobile?'390':'1100'}.png`});
        await page.evaluate(()=>{tokens.stop();adapter.stop()});assert.equal(await page.locator('[data-cla-preset-action]').count(),0);
        await page.locator('[data-pm-identifier="main"] .prompt-manager-edit-action').click();
        assert.equal(await page.inputValue(name),'主提示词');
        assert.deepEqual(errors,[]);console.log(`${mobile?'Touch':'Desktop'}: native editor/list create, cancel, copy, insertion, remove/delete, confirmation, persistence, failure retry, protected prompts, layout and cleanup passed`);
        await page.close();
    }
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
