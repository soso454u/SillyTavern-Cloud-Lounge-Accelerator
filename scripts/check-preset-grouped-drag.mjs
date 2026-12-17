// Focused drag check with the real native jQuery UI/Touch Punch and prompt CSS.
// CLA_SILLYTAVERN_PUBLIC=/path/to/public NODE_PATH=/path/to/node_modules node scripts/check-preset-grouped-drag.mjs
// Append --scroll-only for quick swipes, held row drag/save and cleanup only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const { version } = JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
const useWebKit = process.env.CLA_PRESET_WEBKIT === '1';
const scrollOnly = process.argv.includes('--scroll-only');
const nativeRoot = process.env.CLA_SILLYTAVERN_PUBLIC;
assert.ok(nativeRoot, 'Set CLA_SILLYTAVERN_PUBLIC');
const theme = process.env.CLA_PRESET_THEME_CSS ? await readFile(process.env.CLA_PRESET_THEME_CSS,'utf8') : null;
const sources = new Map();
for (const file of ['lib/jquery-3.5.1.min.js', 'lib/jquery-ui.min.js', 'lib/jquery.ui.touch-punch.min.js', 'css/promptmanager.css', 'css/fontawesome.min.css', 'css/solid.min.css']) {
    sources.set(`/${file}`, await readFile(path.join(nativeRoot, file), 'utf8'));
}
sources.set('/webfonts/fa-solid-900.woff2', await readFile(path.join(nativeRoot, 'webfonts/fa-solid-900.woff2')));
const nativeManager = await readFile(path.join(nativeRoot,'scripts/PromptManager.js'),'utf8');
const methodStart = nativeManager.indexOf('    makeDraggable() {');
assert.ok(methodStart>=0);
const method = nativeManager.slice(methodStart,nativeManager.indexOf('\n    }',methodStart)+6).trim();
sources.set('/native-sortable.js', `const isMobile=()=>matchMedia('(pointer:coarse)').matches;export function ${method}`);
for (const file of ['style.css', ...['preset-drag-guard', 'preset-entry-actions', 'preset-entry-groups', 'preset-grouped-drag', 'preset-fold-motion', 'preset-entry-selection', 'preset-scroll-anchor', 'preset-folder-model', 'preset-section-boundaries', 'preset-row-index', 'preset-method-hooks', 'preset-sortable-setup', 'preset-name-fit'].map(name => `modules/${name}.js`)]) {
    sources.set(`/${file}`, await readFile(new URL(`../${file === 'style.css' ? 'dist/style.css' : file}`, import.meta.url), 'utf8'));
}
sources.set('/adapters/preset-panel.js', await readFile(new URL('../adapters/preset-panel.js', import.meta.url), 'utf8'));
if (process.env.CLA_PRESET_ACTIONS_SOURCE) sources.set('/modules/preset-entry-actions.js', await readFile(process.env.CLA_PRESET_ACTIONS_SOURCE, 'utf8'));
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/promptmanager.css"><link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/css/fontawesome.min.css"><link rel="stylesheet" href="/css/solid.min.css">
<style>*{box-sizing:border-box}body{font:16px sans-serif;margin:8px}#scroll{height:1000px;overflow:auto}#completion_prompt_manager{max-width:550px}ul{padding:0;margin:0}li[data-pm-identifier]{min-height:32px;background:#eee}</style>
<body class="cla-preset-drag-guard"><div id="completion_prompt_manager"><div id="scroll"><ul id="completion_prompt_manager_list"></ul></div></div>
<script src="/lib/jquery-3.5.1.min.js"></script><script src="/lib/jquery-ui.min.js"></script><script src="/lib/jquery.ui.touch-punch.min.js"></script>
<script type="module">
import {PresetEntryActions} from '/modules/preset-entry-actions.js';
import {PresetDragGuard} from '/modules/preset-drag-guard.js';
import {makeDraggable} from '/native-sortable.js';
window.actions = new PresetEntryActions({loadApi:async()=>({manager:actions.manager,getPresetName:()=>'drag fixture'})});
window.list = document.querySelector('ul');
window.saves = 0; window.renders = 0; window.failSave = false; window.delaySave = false; window.pendingSaves = [];
const prompts = Array.from({length:240}, (_,i) => ({identifier:'n'+i,name:({1:'↓Outer↓',210:'↓A↓',212:'↓B↓',214:'↓Inner↓',216:'↑Inner↑',217:'↑B↑',218:'↑A↑',120:'↑Outer↑',130:'↓Next↓',200:'↑Next↑'})[i] || String.fromCharCode(0x4e00+i)+' item',content:'content '+i}));
actions.manager = {listElement:list,activeCharacter:{id:1},serviceSettings:{prompts,prompt_order:[{character_id:1,order:prompts.map(p=>({identifier:p.identifier,enabled:!p.identifier.endsWith('2')}))}]},
    configuration:{prefix:'completion_',sortableDelay:30}, makeDraggable,
    getPromptById(id){return prompts.find(p=>p.identifier===id)},
    loadPromptIntoEditForm(){},updatePromptWithPromptEditForm(){},getUuidv4(){return crypto.randomUUID()},
    clearEditForm(){},clearInspectForm(){},showPopup(){},hidePopup(){},
    async renderPromptManagerListItems(){
        if($(list).sortable('instance')) $(list).sortable('destroy');
        list.innerHTML=order().map(id=>'<li class="completion_prompt_manager_prompt completion_prompt_manager_prompt_draggable" data-pm-identifier="'+id+'"><span class="drag-handle">☰</span><span class="completion_prompt_manager_prompt_name">'+prompts.find(p=>p.identifier===id).name+'</span><span class="prompt_manager_prompt_controls"></span><span class="prompt_manager_prompt_tokens">1</span></li>').join('');
    },
    getPromptOrderForCharacter(){return actions.context().order},
    removePromptOrderForCharacter(character){this.serviceSettings.prompt_order=this.serviceSettings.prompt_order.filter(p=>p.character_id!==character.id)},
    addPromptOrderForCharacter(character,order){this.serviceSettings.prompt_order.push({character_id:character.id,order})}, log(){},
    async saveServiceSettings(){ window.saves++; if(window.failSave) throw Error('offline'); if(window.delaySave) await new Promise((resolve,reject)=>pendingSaves.push({resolve,reject})); },
    render(){ window.renders++; draw(); }};
window.order = () => actions.context().order.map(p=>p.identifier);
window.draw = async () => {
    await actions.manager.renderPromptManagerListItems();
    // Native order: the list wrapper decorates first; Sortable is set up last.
    actions.manager.makeDraggable();
};
await actions.start();
await draw();window.guard=new PresetDragGuard();guard.start();window.ready = true;
</script>`;
const server = createServer((request, response) => {
    const body = sources.get(request.url);
    response.setHeader('Content-Type', request.url.endsWith('.js') ? 'text/javascript' : request.url.endsWith('.css') ? 'text/css' : request.url.endsWith('.woff2') ? 'font/woff2' : 'text/html');
    response.end(body ?? html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await (useWebKit ? webkit : chromium).launch({ headless: true, ...(process.env.CLA_BROWSER_EXECUTABLE ? { executablePath: process.env.CLA_BROWSER_EXECUTABLE } : {}) });
    for (const mobile of scrollOnly ? [true] : [false, true]) {
        const page = await browser.newPage({ viewport: mobile ? {width:390,height:1400} : {width:1000,height:1400}, isMobile:mobile, hasTouch:mobile });
        page.setDefaultTimeout(5000);
        await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}`); await page.waitForFunction(() => window.ready);
        // Probe before opening a toolbar or folding a group: those actions can
        // accidentally repair options overwritten by native makeDraggable.
        const freshCapture = await page.evaluate(() => {
            const instance = $(list).sortable('instance'), original = instance._refreshItems;
            let refreshes = 0;
            instance._refreshItems = function (...args) { refreshes++; return original.apply(this, args); };
            try {
                const captured = instance._mouseCapture({ target: list.querySelector('.completion_prompt_manager_prompt_name'), identifier: 9 });
                return { captured, refreshes };
            } finally { instance._refreshItems = original; }
        });
        assert.deepEqual(freshCapture, { captured: false, refreshes: 0 }, 'a fresh native render protects ordinary touch before any further group interaction');
        if(theme) await page.addStyleTag({content:theme});
        await page.addStyleTag({content:'#completion_prompt_manager #completion_prompt_manager_list > .cla-preset-folder-end[hidden]{display:block!important}'});
        const cdp = useWebKit ? null : await page.context().newCDPSession(page);
        const webKitTouch = (type, coordinates) => page.evaluate(({ type, coordinates }) => {
            if (type === 'touchstart') {
                const point = coordinates;
                const target = document.elementFromPoint(point.x, point.y);
                window.fixtureTouch = { target, identifier: 1, clientX: point.x, clientY: point.y, pageX: point.x, pageY: point.y };
            }
            const touch = window.fixtureTouch;
            if (!touch) return;
            if (coordinates) {
                touch.clientX = touch.pageX = coordinates.x;
                touch.clientY = touch.pageY = coordinates.y;
            }
            const end = type === 'touchend' || type === 'touchcancel';
            const pointerType = { touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup', touchcancel: 'pointercancel' }[type];
            touch.target.dispatchEvent(new PointerEvent(pointerType, { bubbles: true, pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: touch.clientX, clientY: touch.clientY }));
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
                touches: { value: end ? [] : [touch] }, changedTouches: { value: [touch] },
            });
            touch.target.dispatchEvent(event);
            if (end) window.fixtureTouch = null;
        }, { type, coordinates });
        const row = id => page.locator(`[data-pm-identifier="${id}"] > .drag-handle`);
        const folder = name => page.locator('.cla-preset-fold-header').filter({has:page.getByText(name,{exact:true})});
        const box = async locator => { await locator.scrollIntoViewIfNeeded(); return locator.boundingBox(); };
        const point = (rect, bottom = false) => ({x:rect.x+rect.width/2,y:rect.y+(bottom ? rect.height-4 : 4)});
        const down = async p => {
            if(mobile && !cdp) await webKitTouch('touchstart', p);
            else if(mobile) await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});
            else {await page.mouse.move(p.x,p.y);await page.mouse.down();}
        };
        const move = async p => {
            if(mobile && !cdp) await webKitTouch('touchmove', p);
            else if(mobile) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]});
            else await page.mouse.move(p.x,p.y);
        };
        const up = async () => {
            if(mobile && !cdp) await webKitTouch('touchend');
            else if(mobile) await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
            else await page.mouse.up();
            await page.waitForTimeout(60);
        };
        const drag = async (from, to, hold = 0, bottom = false) => {
            await box(from);
            const b = await box(to), a = await from.boundingBox();
            const origin = { x:a.x+a.width/2, y:a.y+a.height/2 };
            await down(origin); await page.waitForTimeout(mobile ? Math.max(hold, 320) : hold);
            const start=origin,end=point(b,bottom);
            const steps = Math.max(8, Math.ceil(Math.abs(end.y-start.y)/14));
            for(let i=1;i<=steps;i++) { await move({x:start.x+(end.x-start.x)*i/steps,y:start.y+(end.y-start.y)*i/steps}); await page.waitForTimeout(16); }
            await page.waitForTimeout(20);
            await up();
        };
        const initial = await page.evaluate(() => order());
        const data = await page.evaluate(() => JSON.stringify(actions.context().prompts));
        if (scrollOnly) {
            // Real Touch Punch must not claim a quick swipe, even when it
            // begins on a row handle. A sortable delay alone is too late:
            // Touch Punch cancels touchstart before that delay is checked.
            for (const target of [
                page.locator('[data-pm-identifier="n126"] .completion_prompt_manager_prompt_name'),
                row('n126'),
                folder('Next').locator('.cla-preset-folder-drag-handle'),
            ]) {
                await page.locator('#scroll').evaluate(node => { node.scrollTop = 0; });
                const rect = await box(target), start = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                await page.evaluate(() => {
                    const instance = $(list).sortable('instance'), original = instance._refreshItems;
                    window.scrollProbe = { refreshes: 0, cancelled: 0, helpers: 0, before: document.querySelector('#scroll').scrollTop };
                    instance._refreshItems = function (...args) { scrollProbe.refreshes++; return original.apply(this, args); };
                    const touch = event => { if (event.defaultPrevented) scrollProbe.cancelled++; };
                    document.addEventListener('touchstart', touch);
                    document.addEventListener('touchmove', touch);
                    window.finishScrollProbe = () => {
                        instance._refreshItems = original;
                        document.removeEventListener('touchstart', touch);
                        document.removeEventListener('touchmove', touch);
                        return { ...scrollProbe, after: document.querySelector('#scroll').scrollTop, pending: !!actions.groups.groupedDrag.hold };
                    };
                });
                await down(start);
                for (let i = 1; i <= 8; i++) {
                    await move({ x: start.x, y: start.y - i * 12 });
                    await page.waitForTimeout(16);
                    await page.evaluate(() => { scrollProbe.helpers += document.querySelectorAll('.ui-sortable-helper').length; });
                }
                await up();
                const result = await page.evaluate(() => finishScrollProbe());
                assert.deepEqual({ refreshes: result.refreshes, cancelled: result.cancelled, helpers: result.helpers, pending: result.pending },
                    { refreshes: 0, cancelled: 0, helpers: 0, pending: false }, JSON.stringify(result));
                if (cdp) assert.ok(result.after > result.before, `native scroll must advance: ${JSON.stringify(result)}`);
                assert.deepEqual(await page.evaluate(() => order()), initial);
                assert.equal(await page.evaluate(() => saves), 0);
            }
            await drag(row('n0'), folder('Outer'), 320, true);
            const moved = await page.evaluate(() => order());
            assert.ok(moved.indexOf('n0') > moved.indexOf('n120'), 'a held handle still reorders with native Sortable');
            assert.equal(await page.evaluate(() => saves), 1, 'native save runs once');
            const name = page.locator('[data-pm-identifier="n126"] .completion_prompt_manager_prompt_name');
            await name.dispatchEvent('click', { ctrlKey: true });
            assert.deepEqual(await page.evaluate(() => [...actions.selection.selected]), ['n126']);
            await name.dispatchEvent('click');
            assert.deepEqual(await page.evaluate(() => [actions.selection.mode, actions.selection.selected.size, actions.selection.marked.size]), [false, 0, 0]);
            await page.evaluate(() => {
                actions.stop(); guard.stop();
                const instance = $(list).sortable('instance');
                if (instance.options.handle && [...list.querySelectorAll('[data-pm-identifier] > .drag-handle')].some(node => !node.classList.contains('ui-sortable-handle'))) throw Error('native handles were not restored');
            });
            assert.equal(await page.locator('.ui-sortable-helper,.cla-preset-native-placeholder').count(), 0);
            assert.deepEqual(errors, []);
            console.log('Touch preset scroll: names, row/folder handles stay native; hold-drag saves once; cleanup passed.');
            await page.close();
            continue;
        }
        assert.equal(await folder('Outer').count(),1);
        assert.equal(await page.locator('.cla-preset-folder-end:visible').count(),0);
        await page.evaluate(() => document.fonts.ready);
        const settings = page.locator('.cla-preset-settings'), summary = settings.locator('summary');
        const checkToolbar = async () => {
            const surface = await settings.evaluate(node => {
                const style = getComputedStyle(node), summary = node.querySelector('summary');
                return {border:style.borderTopWidth,display:getComputedStyle(summary).display,
                    marker:getComputedStyle(summary).listStyleType,after:getComputedStyle(summary,'::after').content};
            });
            assert.deepEqual(surface,{border:'1px',display:'flex',marker:'none',after:'none'});
            const bar = await summary.boundingBox(), chevron = await settings.locator('.cla-preset-settings-chevron').boundingBox();
            assert.ok(chevron.x>bar.x+bar.width-30,'arrow stays on the right');
            const geometry = await folder('Outer').evaluate(header => {
                const rect = header.getBoundingClientRect(), handle = header.querySelector('.cla-preset-folder-drag-handle').getBoundingClientRect();
                const glyph = header.querySelector('.cla-preset-folder-arrow').getBoundingClientRect();
                return {center:rect.y+rect.height/2,handle:handle.y+handle.height/2,glyph:glyph.y+glyph.height/2};
            });
            assert.ok(Math.abs(geometry.center-geometry.handle)<=2,JSON.stringify(geometry));
            assert.ok(Math.abs(geometry.center-geometry.glyph)<=2,JSON.stringify(geometry));
        };
        await checkToolbar();
        const conflicts = await page.addStyleTag({content:`
            #completion_prompt_manager details {border:0!important;background:none!important}
            #completion_prompt_manager summary {display:list-item!important;list-style:disclosure-closed!important}
            #completion_prompt_manager summary::after {content:'▼'!important}
            #completion_prompt_manager .cla-preset-fold-header > span {position:absolute;top:0;left:0;display:block!important}
        `});
        await checkToolbar();
        await page.screenshot({path:`/tmp/cla-toolbar-${version}-${mobile?'touch':'desktop'}-closed.png`,clip:{x:0,y:0,width:mobile?390:650,height:500}});
        if(mobile) await summary.tap(); else await summary.click();
        assert.equal(await settings.evaluate(node=>node.open),true);
        assert.equal(await settings.getByRole('button',{name:'全部展开',exact:true}).isVisible(),true);
        const automaticSubgroups = settings.getByRole('checkbox',{name:'自动识别子分类'});
        assert.equal(await automaticSubgroups.isChecked(),false);
        assert.equal(await folder('Inner').count(),0);
        if (mobile) await automaticSubgroups.tap(); else await automaticSubgroups.click();
        assert.equal(await folder('Inner').count(),1);
        await page.screenshot({path:`/tmp/cla-toolbar-${version}-${mobile?'touch':'desktop'}-open.png`,clip:{x:0,y:0,width:mobile?390:650,height:650}});
        if(mobile) await summary.tap(); else {await summary.focus();await page.keyboard.press('Enter');}
        assert.equal(await settings.evaluate(node=>node.open),false);
        await conflicts.evaluate(node=>node.remove());
        // Swiping a name or action button must scroll, never drag, toggle or
        // delete a group (Touch Punch used to capture the whole header).
        const swipe = async target => {
            const rect = await box(target), start = {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
            const before = await page.locator('#scroll').evaluate(node => node.scrollTop);
            await page.evaluate(() => {
                const sortable = $(list).sortable('instance');
                const original = [sortable.option, sortable._refreshItems, Element.prototype.getClientRects];
                const counts = [0,0,0];
                sortable.option = function (...args) { counts[0]++; return original[0].apply(this,args); };
                sortable._refreshItems = function (...args) { counts[1]++; return original[1].apply(this,args); };
                Element.prototype.getClientRects = function (...args) {
                    if (this.parentElement === list && this.dataset.pmIdentifier) counts[2]++;
                    return original[2].apply(this,args);
                };
                window.finishPresetProbe = () => {
                    [sortable.option, sortable._refreshItems, Element.prototype.getClientRects] = original;
                    return counts;
                };
                actions.groups.groupedDrag.reconcile();
                actions.groups.groupedDrag.reconcile();
            });
            await down(start); await page.waitForTimeout(300);
            for (let i=1;i<=8;i++) { await move({x:start.x,y:start.y-i*12}); await page.waitForTimeout(16); }
            assert.equal(await page.locator('.ui-sortable-helper').count(),0);
            await up();
            assert.deepEqual(await page.evaluate(() => finishPresetProbe()), [0,0,0], 'ordinary swipe and repeated reconcile perform no sortable writes, refreshes, or row layout reads');
            // Also reject a late synthetic click from a touch compatibility layer.
            await target.dispatchEvent('click');
            if (mobile && cdp) assert.ok(await page.locator('#scroll').evaluate(node => node.scrollTop)>before, 'folder controls allow native scrolling');
            assert.equal(await folder('Next').count(),1);
            assert.equal(await page.locator('.cla-preset-entry-menu').count(),0,'swiping must not open the folder menu');
            assert.equal(await folder('Next').locator('.cla-preset-fold-toggle').getAttribute('aria-expanded'),'false');
            assert.deepEqual(await page.evaluate(() => order()),initial);
            assert.equal(await page.evaluate(() => saves),0);
            await page.locator('#scroll').evaluate(node => { node.scrollTop=0; });
            await page.waitForTimeout(100);
        };
        await swipe(folder('Next').locator('.cla-preset-fold-name'));
        await swipe(folder('Next').getByRole('button',{name:'Next的分类操作'}));
        // A fresh deliberate tap still toggles normally after a swipe.
        const toggle = folder('Next').locator('.cla-preset-fold-toggle');
        if (mobile) await toggle.tap(); else await toggle.click();
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        if (mobile) await toggle.tap(); else await toggle.click();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        await page.waitForTimeout(240);
        if (mobile) {
            const name = page.locator('[data-pm-identifier="n0"] .completion_prompt_manager_prompt_name');
            const start = point(await box(name));
            await down(start);
            await move({ x: start.x, y: start.y + 20 });
            await up();
            assert.equal(await page.evaluate(() => actions.selection.gesture), null);
            assert.equal(await page.evaluate(() => Boolean(actions.selection.mode)), false);
            await down(point(await box(name)));
            await page.waitForTimeout(550);
            assert.deepEqual(await page.evaluate(() => [...actions.selection.selected]), ['n0']);
            await up();
            assert.equal(await page.evaluate(() => actions.selection.gesture), null);
            await page.keyboard.press('Escape');
            assert.equal(await page.evaluate(() => actions.selection.selected.size), 0);
        }
        // Single item crosses a folded 120-row section, keeping all hidden rows.
        await drag(row('n0'), folder('Outer'), 0, true);
        const firstMove = await page.evaluate(() => order());
        assert.ok(firstMove.indexOf('n0')>firstMove.indexOf('n120'));
        assert.deepEqual(firstMove.filter(id=>id!=='n0'),initial.slice(1));
        assert.deepEqual(await page.evaluate(() => [saves,renders]), [1,0]);
        // Multi-selection moves as one transaction, preserving native item objects.
        await page.evaluate(() => { actions.selection.enter(); actions.selection.selected = new Set(['n121','n125']); actions.selection.render(); });
        await drag(row('n121'), folder('Outer'));
        assert.deepEqual((await page.evaluate(() => order())).slice(0,3), ['n121','n125','n1']);
        assert.deepEqual(await page.evaluate(() => [saves,renders,actions.selection.mode]), [2,0,false]);
        // The native flat 120-row range moves as one transaction.
        await drag(folder('Outer').locator('.cla-preset-folder-drag-handle'), folder('Next'), 440, true);
        const moved = await page.evaluate(() => order());
        assert.ok(moved.indexOf('n1')>moved.indexOf('n200'));
        assert.deepEqual(moved.slice(moved.indexOf('n1'),moved.indexOf('n1')+120), initial.slice(1,121));
        assert.deepEqual(await page.evaluate(() => [saves,renders]), [3,0]);
        // After touch activation, movement uses the native helper and placeholder.
        await page.evaluate(() => { document.querySelector('#scroll').scrollTop=0;window.delaySave=true; });
        const a = await box(row('n121')), b = await box(row('n125'));
        await down(point(a)); if (mobile) await page.waitForTimeout(320); await move(point(b,true)); await page.waitForTimeout(30);
        assert.equal(await page.locator('.ui-sortable-helper').count(),1);
        assert.equal(await page.locator('.cla-preset-native-placeholder').isVisible(),true);
        const helper = await page.locator('.ui-sortable-helper').boundingBox();
        await move({x:point(b,true).x,y:point(b,true).y+20}); await page.waitForTimeout(20);
        assert.ok(Math.abs((await page.locator('.ui-sortable-helper').boundingBox()).y-helper.y)>=10);
        await page.screenshot({path:`/tmp/cla-preset-${version}-native-${mobile?'touch':'desktop'}.png`,clip:{x:0,y:0,width:mobile?390:650,height:600}});
        // Cancellation restores the native position without saving.
        await page.keyboard.press('Escape'); await up();
        assert.deepEqual(await page.evaluate(() => order()),moved);
        assert.equal(await page.locator('.ui-sortable-helper,.cla-preset-native-placeholder').count(),0);
        assert.equal(await page.evaluate(() => saves),3);
        // Saving remains pending: DOM and model move immediately, then another
        // drag is allowed without waiting for SETTINGS_UPDATED or a full render.
        await drag(row('n121'),row('n125'),0,true);
        const optimistic = await page.evaluate(() => order());
        assert.notDeepEqual(optimistic,moved);
        assert.deepEqual(await page.evaluate(() => [saves,renders,pendingSaves.length]),[4,0,1]);
        assert.deepEqual(await page.locator('[data-pm-identifier]').evaluateAll(rows=>rows.map(r=>r.dataset.pmIdentifier)),optimistic);
        await drag(row('n121'),row('n125'));
        assert.deepEqual(await page.evaluate(() => order()),moved);
        assert.deepEqual(await page.evaluate(() => [saves,renders,pendingSaves.length]),[5,0,2]);
        await page.evaluate(() => { pendingSaves[0].reject(Error('late save failure'));pendingSaves[1].resolve();pendingSaves=[];window.delaySave=false; });
        assert.deepEqual(await page.evaluate(() => order()),moved,'an older failed save cannot undo a newer drop');
        // Failed save rolls back the exact native order without rebuilding the list.
        await page.evaluate(() => { window.failSave=true; });
        await drag(row('n121'), row('n125'),0,true);
        assert.deepEqual(await page.evaluate(() => order()), moved);
        assert.deepEqual(await page.evaluate(() => [saves,renders]), [6,0]);
        await page.evaluate(() => { window.failSave=false; });
        // Original-order view still uses the native jQuery UI update callback.
        await page.evaluate(() => { actions.groups.rawOrder=true; actions.groups.render();document.querySelector('#scroll').scrollTop=0; });
        await drag(row('n121'),row('n0'),180,true);
        assert.notDeepEqual(await page.evaluate(() => order()),moved);
        assert.equal(await page.evaluate(() => saves),7);
        // Expanded groups use the same path, preserving flat folder boundaries.
        await page.evaluate(() => {
            const g=actions.groups; g.rawOrder=false;g.render();
            g.setFold(g.context(),[...g.folderNodes.keys()],false);
        });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const beforeExpanded = await page.evaluate(() => order());
        await drag(row('n2'), row(useWebKit && mobile ? 'n9' : 'n5'), 0, true);
        const expanded = await page.evaluate(() => order());
        assert.ok(expanded.indexOf('n2') > expanded.indexOf('n4'), JSON.stringify({
            previous: beforeExpanded.slice(beforeExpanded.indexOf('n2') - 2, beforeExpanded.indexOf('n2') + 8), current: expanded.slice(expanded.indexOf('n2') - 4, expanded.indexOf('n2') + 7), indexes: ['n2','n4','n5'].map(id => [id, beforeExpanded.indexOf(id), expanded.indexOf(id)]), saves: await page.evaluate(() => saves),
        }));
        assert.deepEqual(expanded.filter(id=>id!=='n2'),beforeExpanded.filter(id=>id!=='n2'));
        assert.equal(await page.evaluate(() => saves),8);
        assert.equal(await page.evaluate(() => JSON.stringify(actions.context().prompts)),data);
        assert.equal(new Set(await page.evaluate(() => order())).size,240);
        // An empty spacer separates an expanded group from the next row.
        const boundary = await page.evaluate(() => {
            const g=actions.groups,context=g.context(),ids=context.order.slice(0,5).map(p=>p.identifier);
            ids.forEach((id,i)=>{context.prompts.find(p=>p.identifier===id).name='身份'+(i+1)});
            context.prompts.find(p=>p.identifier===context.order[5].identifier).name='语言、叙述规则';
            g.saveMeta(context,{names:{},manual:[{start:ids[0],end:ids[4],name:'新分组'}],hidden:[]});g.render();
            g.setFold(g.context(),[...g.folderNodes.keys()],true);
            g.foldMotion.finish();
            const collapsed=[...g.folderNodes.values()].every(r=>r.end.hidden&&getComputedStyle(r.end).display==='none');
            const id=JSON.stringify([ids[0],ids[4]]);g.setFold(g.context(),[id],false);
            const record=g.folderNodes.get(id),last=[...list.querySelectorAll('[data-pm-identifier]')].find(row=>row.dataset.pmIdentifier===ids[4]);
            document.querySelector('#scroll').scrollTop=0;window.scrollTo(0,0);
            return {collapsed,text:record.end.textContent,hidden:record.end.hidden,afterLast:last.nextElementSibling===record.end,
                line:getComputedStyle(record.end).borderBottomWidth,
                gap:record.end.nextElementSibling.getBoundingClientRect().top-last.getBoundingClientRect().bottom};
        });
        assert.deepEqual({...boundary,gap:undefined},{collapsed:true,text:'',hidden:false,afterLast:true,line:'0px',gap:undefined});
        assert.ok(boundary.gap>=12,JSON.stringify(boundary));
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await page.evaluate(()=>{document.querySelector('#scroll').scrollTop=0;window.scrollTo(0,0)});
        await page.screenshot({path:`/tmp/cla-preset-${version}-boundary-${mobile?'touch':'desktop'}.png`,clip:{x:0,y:0,width:mobile?390:650,height:700}});
        // A large preset switches directly, with the reading anchor intact.
        await page.emulateMedia({reducedMotion:'reduce'});
        const motionSetup = await page.evaluate(() => {
            const g=actions.groups,record=[...g.folderNodes.values()].find(r=>r.folder.name==='新分组');
            window.motionFolder=record;
            g.setFold(g.context(),[record.folder.id],true,record.header);
            document.querySelector('#scroll').scrollTop=0;window.scrollTo(0,0);
            window.motionOrder=order();window.motionPrompts=JSON.stringify(actions.context().prompts);
            window.motionStyles=new Map([...list.children].map(node=>[node,node.style.cssText]));
            return g.foldMotion.records.length;
        });
        assert.equal(motionSetup,0,'reduced motion skips animation');
        await page.emulateMedia({reducedMotion:'no-preference'});
        await cdp?.send('Emulation.setCPUThrottlingRate',{rate:4});
        const motion = await page.evaluate(async () => {
            const g=actions.groups,record=window.motionFolder;
            const row=[...list.querySelectorAll('[data-pm-identifier]')].find(node=>node.dataset.pmIdentifier===record.ids[0]);
            const anchor=record.header.getBoundingClientRect().top;
            const frames=[],heights=[];let last=performance.now();
            g.setFold(g.context(),[record.folder.id],false,record.header);
            const count=g.foldMotion.records.length,start=performance.now();
            while(performance.now()-start<260) {
                await new Promise(resolve=>requestAnimationFrame(resolve));
                const now=performance.now();frames.push(now-last);last=now;heights.push(row.getBoundingClientRect().height);
            }
            return {count,frames,heights,drift:Math.abs(record.header.getBoundingClientRect().top-anchor),
                remaining:g.foldMotion.records.length,final:row.getBoundingClientRect().height,
                direct:[...list.querySelectorAll('[data-pm-identifier]')].every(node=>node.parentElement===list)};
        });
        await cdp?.send('Emulation.setCPUThrottlingRate',{rate:1});
        assert.equal(motion.count,0,JSON.stringify(motion));
        assert.ok(motion.heights.every(height=>height===motion.final),'large presets switch directly');
        assert.equal(motion.remaining,0);assert.equal(motion.direct,true);assert.ok(motion.drift<=2,JSON.stringify(motion));
        await page.evaluate(async () => {
            const g=actions.groups,record=window.motionFolder;
            for(const folded of [true,false,true,false,true]) {
                g.setFold(g.context(),[record.folder.id],folded,record.header);
                await new Promise(resolve=>setTimeout(resolve,35));
            }
            await new Promise(resolve=>setTimeout(resolve,240));
        });
        const cleanup=await page.evaluate(()=>({
            order:order(),prompts:JSON.stringify(actions.context().prompts),remaining:actions.groups.foldMotion.records.length,
            clean:[...motionStyles].every(([node,style])=>node.style.cssText===style),saves,renders,
            changed:[...motionStyles].filter(([node,style])=>node.style.cssText!==style).map(([node,style])=>({id:node.dataset.pmIdentifier||node.dataset.claPresetEnd,before:style,after:node.style.cssText})),
        }));
        assert.deepEqual(cleanup.order,await page.evaluate(()=>motionOrder));
        assert.equal(cleanup.prompts,await page.evaluate(()=>motionPrompts));
        assert.deepEqual([cleanup.remaining,cleanup.clean,cleanup.saves,cleanup.renders],[0,true,8,0],JSON.stringify(cleanup.changed));
        const restored = await page.evaluate(() => {
            const instance = $(list).sortable('instance'), nativeUpdate = actions.groups.groupedDrag.original.update;
            actions.stop(); guard.stop();
            return {
                update: instance.options.update === nativeUpdate,
                items: instance.options.items,
                captureOwned: Object.hasOwn(instance, '_mouseCapture'),
                syntheticItems: instance.items.filter(item => item.item[0].classList.contains('cla-preset-folder')).length,
                syntheticBindings: instance.bindings.get().filter(node => node.closest?.('.cla-preset-folder')).length,
            };
        });
        assert.deepEqual(restored, { update: true, items: '.completion_prompt_manager_prompt_draggable', captureOwned: false, syntheticItems: 0, syntheticBindings: 0 });
        console.log(`${mobile?'Touch':'Desktop'} large preset folding: direct switch, anchor drift ${motion.drift.toFixed(1)}px; reduced motion, rapid reversals and exact style cleanup passed.`);
        assert.deepEqual(errors,[]);
        console.log(`${mobile?'Touch':'Desktop'}: native helper follows pointer; visible placeholder; immediate/rapid drops with pending saves; single/multi/folder moves preserve 240 rows; cancel, rollback and raw view passed (${await page.evaluate(() => renders)} full rerenders).`);
        await page.close();
    }
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
