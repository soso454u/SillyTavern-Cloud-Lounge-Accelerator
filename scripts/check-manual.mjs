// Focused UI + completion sound check using native Popup, events and styles.
// No real SillyTavern server, user data, API calls or performance suite.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANUAL } from '../ui/manual.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const native = process.env.CLA_NATIVE_PUBLIC;
assert.ok(native, 'Set CLA_NATIVE_PUBLIC to an unmodified native public/ directory');
const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.CLOUDMOON_PLAYWRIGHT ?? 'playwright');
const prefix = '/scripts/extensions/third-party/cloudmoon-fixture/';
const chunks = await readdir(path.join(root, 'dist'));
const manualChunk = chunks.find(name => /^manual-.*\.js$/.test(name));
const exportChunk = chunks.find(name => /^export-optimizer-.*\.js$/.test(name));
assert.ok(manualChunk);
const nativeStyle = await readFile(path.join(native, 'style.css'), 'utf8');
const buttonStyle = nativeStyle.match(/^\.menu_button \{[\s\S]*?^\}/m)?.[0];
assert.ok(buttonStyle, 'native min-content button styling is exercised');
const assets = new Map(await Promise.all([
    ['/scripts/popup.js', 'scripts/popup.js'], ['/css/popup.css', 'css/popup.css'],
    ['/css/popup-safari-fix.css', 'css/popup-safari-fix.css'],
    ['/lib/dialog-polyfill.css', 'lib/dialog-polyfill.css'],
    ['/lib/dialog-polyfill.esm.js', 'lib/dialog-polyfill.esm.js'],
    ['/lib/jquery.js', 'lib/jquery-3.5.1.min.js'],
    ['/scripts/events.js', 'scripts/events.js'], ['/lib/eventemitter.js', 'lib/eventemitter.js'],
].map(async ([url, file]) => [url, await readFile(path.join(native, file), 'utf8')])));
assets.set('/scripts/RossAscends-mods.js', 'export const shouldSendOnEnter=()=>true;');
assets.set('/scripts/i18n.js', 'export const t=(strings,...values)=>String.raw({raw:strings},...values);');
assets.set('/scripts/power-user.js', 'export const power_user={};export const toastPositionClasses=[];');
assets.set('/scripts/utils.js', `export const uuidv4=()=>crypto.randomUUID();export const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));
export function removeFromArray(array,item){const i=array.indexOf(item);if(i>=0)array.splice(i,1);}
export function runAfterAnimation(element,callback){setTimeout(callback,0);}`);
const template = (await readFile(path.join(native, 'index.html'), 'utf8')).match(/<template id="popup_template"[\s\S]*?<\/template>/u)?.[0];
assert.ok(template);
const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/popup.css"><style>
*{box-sizing:border-box}body{margin:0;padding:12px;font:16px/1.4 system-ui,sans-serif;--mainFontSize:16px;--SmartThemeBodyColor:#3c3a34;--SmartThemeBlurTintColor:#fbf8ef;--SmartThemeBorderColor:#d2c9b7;--SmartThemeQuoteColor:#9c6547;--black70a:#0003;--animation-duration:0ms;--animation-duration-slow:0ms;--animation-duration-2x:0ms;color:var(--SmartThemeBodyColor);background:var(--SmartThemeBlurTintColor)}
button{font:inherit}#extensions_settings2{max-width:720px;margin:auto}.extension_actions{display:flex;gap:8px}.inline-drawer-header{font-weight:600;margin:8px 0}
${buttonStyle}</style><link rel="stylesheet" href="${prefix}dist/style.css">
${template}<script src="/lib/jquery.js"></script><script>window.toastr={options:{},error:message=>{throw Error(message)}};</script>
<button id="extensions_details">管理扩展</button><div id="extensions_settings2"></div><div id="chat"><div class="mes" mesid="0"><div class="mes_text">正文</div></div></div>
<script type="module">
import {SettingsPanel} from '${prefix}ui/panel.js';import {normalizeSettings} from '${prefix}settings.js';
import {openManual} from '${prefix}dist/${manualChunk}';window.openBuiltManual=openManual;
import {ExportOptimizer} from '${prefix}dist/${exportChunk}';import {GenerationSound} from '${prefix}modules/generation-sound.js';
import {eventSource,event_types} from '/scripts/events.js';window.events=eventSource;window.eventTypes=event_types;
window.generating=false;window.message={mes:'正文'};window.soundPlays=0;
window.sound=new GenerationSound({eventSource,eventTypes:event_types,chat:[message],getCurrentChatId:()=> 'chat',isGenerating:()=>generating});
const play=sound.play.bind(sound);sound.play=()=>{const result=play();if(result){soundPlays++;window.lastToneFrequencies=[...sound.voices].map(voice=>voice.oscillator.frequency.value);}return result;};
window.exporter=new ExportOptimizer({scriptApi:{this_chid:0,characters:[{avatar:'example.png'}]},getRequestHeaders:()=>({}),loadWorldApi:async()=>({})});exporter.start();
const settings=normalizeSettings({exportOptimization:true});
window.panel=new SettingsPanel({settings,onSettingChange:async(key,value)=>{settings[key]=value;sound.configure(settings);if(key==='generationSound'){if(value)sound.start();else sound.stop();}},getStatus:async()=>({}),resourceOptions:{openExport:()=>exporter.open(),previewGenerationSound:()=>sound.preview()}});panel.mount();
document.getElementById('extensions_details').onclick=()=>queueMicrotask(()=>{const popup=document.createElement('div');popup.className='fixture-manager';popup.innerHTML='<div class="extension_block" data-name="/cloudmoon-fixture"><div class="extension_actions"><button>下载</button><button>分支</button><button>移动</button><button>删除</button></div></div>';document.body.append(popup)});
window.ready=true;
</script></html>`;
const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost').pathname;
        if (url === '/') { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
        res.setHeader('Content-Type', url.endsWith('.css') ? 'text/css' : 'text/javascript');
        if (assets.has(url)) { res.end(assets.get(url)); return; }
        assert.ok(url.startsWith(prefix));
        const file = path.resolve(root, url.slice(prefix.length)); assert.ok(file.startsWith(root + path.sep));
        res.end(await readFile(file));
    } catch { res.statusCode=404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
    for (const [name, engine, options, cases] of [
        ['Chromium', chromium, { executablePath: process.env.CLA_BROWSER_EXECUTABLE ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }, [[1100,16],[390,16],[260,28]]],
        ['WebKit', webkit, { executablePath: process.env.CLA_WEBKIT_EXECUTABLE }, [[390,16]]],
    ]) {
        const browser = await engine.launch({headless:true,...options});
        try {
            for (const [width,font] of cases) {
                const page = await browser.newPage({viewport:{width,height:844}});
                page.setDefaultTimeout(10000);
                const errors=[];page.on('pageerror',error=>errors.push(error.message));
                page.on('console',message=>{if(message.type()==='error')console.log(name,'console:',message.text());});
                await page.goto(`http://127.0.0.1:${server.address().port}/`);
                await page.waitForFunction(()=>window.ready,null,{timeout:10000});
                if(font!==16)await page.addStyleTag({content:`body{font-size:${font}px;--mainFontSize:${font}px}`});
                const entry=page.locator('.cla-overall-status .cla-manual-button');
                assert.equal(await entry.innerText(),'说明书');
                const bounds=await entry.evaluate(button=>{const r=button.getBoundingClientRect();return{width:r.width,height:r.height,nowrap:getComputedStyle(button).whiteSpace,overflow:button.scrollWidth>button.clientWidth+1}});
                assert.ok(bounds.width>bounds.height && bounds.height<font*2.5 && bounds.nowrap==='nowrap' && !bounds.overflow,JSON.stringify(bounds));
                assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
                await entry.click();
                const checkPopup=async()=>{
                    const popup=page.locator('dialog.cla-manual-popup[open]');await popup.waitFor();
                    assert.equal(await popup.locator('.cla-manual-content h3').textContent(),'简单说明书');
                    assert.equal(await popup.locator('.cla-manual-content h4').count(),MANUAL.length);
                    assert.equal(await popup.locator('.cla-manual-content p').count(),MANUAL.length);
                    assert.deepEqual(await popup.locator('.cla-manual-content h4').allTextContents(),MANUAL.map(([title])=>title));
                    assert.doesNotMatch(await popup.innerText(),/宝宝|先这样用就好|名字换成了|\[object HTMLDivElement\]/);
                    assert.match(await popup.innerText(),/生成完成提示音/);
                    const layout=await popup.evaluate(dialog=>{const r=dialog.getBoundingClientRect(),body=dialog.querySelector('.popup-content');return{width:r.width,height:r.height,x:r.x,y:r.y,overflow:body.scrollWidth>body.clientWidth+1,scrollable:body.scrollHeight>body.clientHeight}});
                    assert.ok(layout.x>=0 && layout.y>=0 && layout.width<=Math.min(width-24,540) && layout.height<=580 && !layout.overflow,JSON.stringify(layout));
                    assert.equal(layout.scrollable,true,'long manual scrolls inside the bounded dialog');
                    await popup.locator('.popup-content').evaluate(body=>{body.scrollTop=body.scrollHeight});
                    assert.ok(await popup.locator('.popup-content').evaluate(body=>body.scrollTop>0));
                    await popup.locator('.popup-content').evaluate(body=>{body.scrollTop=0});
                    await page.screenshot({path:`/private/tmp/cloudmoon-244-manual-${name}-${width}.png`});
                    await popup.getByText('知道啦',{exact:true}).click();await popup.waitFor({state:'detached'});
                };
                await checkPopup();
                await page.getByText('管理扩展',{exact:true}).click();
                assert.equal(await page.locator('.extension_actions button').count(),4);
                assert.equal(await page.locator('[data-cloudmoon-manual]').count(),0,'management list must not gain a manual button');
                await page.evaluate(()=>{void openBuiltManual()});await checkPopup();
                await page.locator('[role=tab]').getByText('小功能',{exact:true}).click();
                assert.equal(await page.locator('[data-cla-feature=exportOptimization] .cla-feature-action').count(),1);
                assert.equal(await page.locator('[data-cla-feature=generationSound] .cla-feature-action').count(),1);
                assert.equal(await page.locator('[data-cla-page=mini-features] > button').count(),0,'actions stay inside their own settings');
                const actionMetrics=await page.locator('.cla-feature-action').evaluateAll(buttons=>buttons.map(button=>{const style=getComputedStyle(button);const rect=button.getBoundingClientRect();return{border:style.borderWidth,background:style.backgroundColor,height:rect.height,overflow:button.scrollWidth>button.clientWidth+1};}));
                assert.ok(actionMetrics.every(value=>value.border==='0px' && !value.overflow && value.height<font*2),JSON.stringify(actionMetrics));
                await page.locator('[data-cla-feature=exportOptimization]').scrollIntoViewIfNeeded();
                await page.locator('[data-cla-feature=generationSound]').scrollIntoViewIfNeeded();
                await page.screenshot({path:`/private/tmp/cloudmoon-244-controls-${name}-${width}.png`});
                const quick=page.getByRole('button',{name:'快速导出',exact:true});
                const quickBounds=await quick.boundingBox();assert.ok(quickBounds.width>quickBounds.height && quickBounds.height<font*3);
                await quick.click();
                const exportPopup=page.locator('dialog.cla-export-popup[open]');await exportPopup.waitFor();
                const exportBounds=await exportPopup.locator('.cla-export-button').evaluateAll(buttons=>buttons.map(button=>{const r=button.getBoundingClientRect();return{width:r.width,height:r.height,overflow:button.scrollWidth>button.clientWidth+1}}));
                assert.equal(exportBounds.length,3);
                assert.ok(exportBounds.every(r=>r.width>r.height && r.height<font*3.8 && !r.overflow),JSON.stringify(exportBounds));
                assert.equal(await exportPopup.locator('.popup-content').evaluate(body=>body.scrollWidth>body.clientWidth+1),false);
                await page.screenshot({path:`/private/tmp/cloudmoon-244-export-${name}-${width}.png`});
                await exportPopup.getByText('关闭',{exact:true}).click();await exportPopup.waitFor({state:'detached'});
                assert.equal(await page.evaluate(()=>sound.context==null),true,'no AudioContext before user opts in');
                await page.locator('[data-cla-setting=generationSound]').check();
                const toneFingerprints=new Set();let previews=0;
                for(const preset of ['soft','bell','short','chime']){
                    await page.getByRole('combobox',{name:'提示音类型',exact:true}).selectOption(preset);
                    await page.getByRole('button',{name:'试听提示音',exact:true}).click();
                    previews++;await page.waitForFunction(count=>soundPlays===count,previews,{timeout:4000});
                    assert.equal(await page.evaluate(()=>sound.preset),preset);
                    toneFingerprints.add(JSON.stringify(await page.evaluate(()=>lastToneFrequencies)));
                    assert.equal(await page.locator('[data-cla-setting=generationSound]').isChecked(),true,'preview never toggles the checkbox');
                }
                assert.equal(toneFingerprints.size,4,'all four sounds are distinct');
                assert.equal(await page.evaluate(()=>sound.context.state),'running');
                await page.evaluate(async()=>{
                    generating=true;await events.emit(eventTypes.GENERATION_STARTED,'normal',{},false);
                    await events.emit(eventTypes.CHARACTER_MESSAGE_RENDERED,0,'normal');
                    generating=false;await events.emit(eventTypes.GENERATION_ENDED);
                    setTimeout(()=>{document.querySelector('.mes_text').textContent='正文解析、渲染完成';},150);
                });
                try { await page.waitForFunction(count=>soundPlays===count,previews+1,{timeout:4000}); }
                catch(error){console.log(await page.evaluate(()=>({plays:soundPlays,session:sound.watcher.session,settling:sound.settling,voices:sound.voices.size,context:sound.context?.state,time:sound.context?.currentTime,hidden:document.hidden,root:!!document.querySelector('#chat .mes[mesid="0"]')})));throw error;}
                await page.locator('[data-cla-setting=generationSound]').uncheck();
                assert.equal(await page.evaluate(()=>sound.context),null);
                await page.evaluate(async()=>{await events.emit(eventTypes.GENERATION_STARTED,'normal',{},false);await events.emit(eventTypes.CHARACTER_MESSAGE_RENDERED,0,'normal');await events.emit(eventTypes.GENERATION_ENDED);});
                assert.equal(await page.evaluate(()=>soundPlays),previews+1);
                await page.evaluate(()=>panel.remove());assert.equal(await page.locator('[data-cloudmoon-manual]').count(),0);
                assert.deepEqual(errors,[]);
                console.log(`${name} ${width}px / ${font}px: ${MANUAL.length} manual sections, grouped theme actions, four distinct sound choices, native Popup, rendered completion and disable passed.`);
                await page.close();
            }
        } finally {await browser.close();}
    }
} finally {await new Promise(resolve=>server.close(resolve));}
