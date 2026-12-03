// Focused regression check using native Popup + template + button styles.
// No real SillyTavern server, user data, API calls or performance suite.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const native = process.env.CLA_NATIVE_PUBLIC;
assert.ok(native, 'Set CLA_NATIVE_PUBLIC to an unmodified native public/ directory');
const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.CLOUDMOON_PLAYWRIGHT ?? 'playwright');
const prefix = '/scripts/extensions/third-party/cloudmoon-fixture/';
const manualChunk = (await readdir(path.join(root, 'dist'))).find(name => /^manual-.*\.js$/.test(name));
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
<button id="extensions_details">管理扩展</button><div id="extensions_settings2"></div>
<script type="module">
import {SettingsPanel} from '${prefix}ui/panel.js';import {normalizeSettings} from '${prefix}settings.js';
import {openManual} from '${prefix}dist/${manualChunk}';window.openBuiltManual=openManual;
window.panel=new SettingsPanel({settings:normalizeSettings({}),onSettingChange:async()=>{},getStatus:async()=>({})});panel.mount();
document.getElementById('extensions_details').onclick=()=>queueMicrotask(()=>{const popup=document.createElement('div');popup.className='fixture-manager';popup.innerHTML='<div class="extension_block" data-name="/cloudmoon-fixture"><div class="extension_actions"></div></div>';document.body.append(popup)});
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
        ['Chromium', chromium, { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }, [[1100,16],[390,16],[260,28]]],
        ['WebKit', webkit, {}, [[390,16]]],
    ]) {
        const browser = await engine.launch({headless:true,...options});
        try {
            for (const [width,font] of cases) {
                const page = await browser.newPage({viewport:{width,height:844}});
                page.setDefaultTimeout(10000);
                const errors=[];page.on('pageerror',error=>errors.push(error.message));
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
                    assert.equal(await popup.locator('.cla-manual-content h4').count(),7);
                    assert.equal(await popup.locator('.cla-manual-content p').count(),7);
                    assert.match(await popup.innerText(),/宝宝/);assert.doesNotMatch(await popup.innerText(),/\[object HTMLDivElement\]/);
                    const layout=await popup.evaluate(dialog=>{const r=dialog.getBoundingClientRect(),body=dialog.querySelector('.popup-content');return{width:r.width,height:r.height,x:r.x,y:r.y,overflow:body.scrollWidth>body.clientWidth+1,scrollable:body.scrollHeight>body.clientHeight}});
                    assert.ok(layout.x>=0 && layout.y>=0 && layout.width<=Math.min(width-24,540) && layout.height<=580 && !layout.overflow,JSON.stringify(layout));
                    assert.equal(layout.scrollable,true,'long manual scrolls inside the bounded dialog');
                    await popup.locator('.popup-content').evaluate(body=>{body.scrollTop=body.scrollHeight});
                    assert.ok(await popup.locator('.popup-content').evaluate(body=>body.scrollTop>0));
                    await popup.locator('.popup-content').evaluate(body=>{body.scrollTop=0});
                    await page.screenshot({path:`/private/tmp/cloudmoon-242-manual-${name}-${width}.png`});
                    await popup.getByText('知道啦',{exact:true}).click();await popup.waitFor({state:'detached'});
                };
                await checkPopup();
                await page.getByText('管理扩展',{exact:true}).click();await page.locator('[data-cloudmoon-manual]').click();await checkPopup();
                await page.evaluate(()=>{void openBuiltManual()});await checkPopup();
                await page.evaluate(()=>panel.remove());assert.equal(await page.locator('[data-cloudmoon-manual]').count(),0);
                assert.deepEqual(errors,[]);
                console.log(`${name} ${width}px / ${font}px font: compact entry ${bounds.width.toFixed(1)}×${bounds.height.toFixed(1)}; native Popup renders all seven sections, scrolls, closes and opens from both entries + published chunk.`);
                await page.close();
            }
        } finally {await browser.close();}
    }
} finally {await new Promise(resolve=>server.close(resolve));}
