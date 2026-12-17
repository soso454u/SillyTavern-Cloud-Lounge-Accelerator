// Small isolated browser/native-format fixture. No real user server or data.
// CLOUDMOON_NATIVE_ROOT: unmodified SillyTavern checkout (tested with 1.19.0).
// CLOUDMOON_TEST_DEPENDENCIES: temp node_modules with playwright, lodash,
// png-chunks-extract, png-chunk-text, crc. No production dependencies added.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { MANUAL } from '../ui/manual.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const native = process.env.CLOUDMOON_NATIVE_ROOT;
assert.ok(native, 'Set CLOUDMOON_NATIVE_ROOT to an unmodified native checkout');
const require = createRequire(path.join(process.env.CLOUDMOON_TEST_DEPENDENCIES ?? root, 'package.json'));
const { chromium, webkit } = process.env.CLOUDMOON_PLAYWRIGHT ? createRequire(import.meta.url)(process.env.CLOUDMOON_PLAYWRIGHT) : require('playwright');
const temp = await mkdtemp(path.join(os.tmpdir(), 'cloudmoon-export-'));
const nativeCharacters = await readFile(path.join(native, 'src/endpoints/characters.js'), 'utf8');
const nativeWorld = await readFile(path.join(native, 'public/scripts/world-info.js'), 'utf8');
const _ = require('lodash');
const extract = require('png-chunks-extract');
const pngText = require('png-chunk-text');
// The native parser/encoder are unchanged apart from dependency resolution.
const dependency = name => pathToFileURL(require.resolve(name)).href;
const encodeSource = (await readFile(path.join(native, 'src/png/encode.js'), 'utf8')).replace("'crc'", JSON.stringify(dependency('crc').replace('/cjs-default-unwrap/', '/mjs/')));
await writeFile(path.join(temp, 'encode.mjs'), encodeSource);
const parserSource = (await readFile(path.join(native, 'src/character-card-parser.js'), 'utf8'))
    .replace("'./png/encode.js'", "'./encode.mjs'")
    .replace("'png-chunks-extract'", JSON.stringify(dependency('png-chunks-extract')))
    .replace("'png-chunk-text'", JSON.stringify(dependency('png-chunk-text')));
await writeFile(path.join(temp, 'parser.mjs'), parserSource);
const { read, write } = await import(pathToFileURL(path.join(temp, 'parser.mjs')));
const nativeFunction = (source, name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
};
// Apply/reverse-check only a temporary copy; verify the bridge and original
// export closure really share one current object, not a cache or visible rows.
await fs.promises.mkdir(path.join(temp, 'public/scripts'), { recursive: true });
await writeFile(path.join(temp, 'public/scripts/world-info.js'), nativeWorld);
const patch = path.join(root, 'patches/sillytavern-world-export-bridge.patch');
execFileSync('git', ['apply', '--check', patch], { cwd: temp });
execFileSync('git', ['apply', patch], { cwd: temp });
execFileSync('git', ['apply', '--reverse', '--check', patch], { cwd: temp });
const bridgedWorld = await readFile(path.join(temp, 'public/scripts/world-info.js'), 'utf8');
const bindingStart = bridgedWorld.indexOf("    $('#world_popup_export').off('click').on('click', () => {");
const bindingEnd = bridgedWorld.indexOf('    cloudMoonWorldInfoEditor = { schema: 1, name, data };', bindingStart);
assert.ok(bindingStart > 0 && bindingEnd > bindingStart);
let originalWorldExport, originalWorldJson;
const bridge = new Function('$', 'download', `let cloudMoonWorldInfoEditor=null;
    ${nativeFunction(bridgedWorld, 'getCloudMoonWorldInfoEditor')}
    return {get:getCloudMoonWorldInfoEditor,bind(name,data){${bridgedWorld.slice(bindingStart, bindingEnd)}cloudMoonWorldInfoEditor={schema:1,name,data};}};
`)(() => ({ off() { return this; }, on(type, callback) { originalWorldExport = callback; } }), json => { originalWorldJson = json; });
const liveData = { entries: { 0: { content: 'before' }, 99: { disable: true, content: 'hidden page' } } };
bridge.bind('book', liveData); liveData.entries[0].content = 'unsaved edit';
assert.equal(bridge.get().data, liveData); originalWorldExport();
assert.deepEqual(JSON.parse(originalWorldJson), liveData);
assert.match(bridgedWorld, /async function displayWorldEntries[^\n]+\n    cloudMoonWorldInfoEditor = null;/);
const unsetPrivateFields = new Function('_', `return ${nativeFunction(nativeCharacters, 'unsetPrivateFields')}`)(_);
const readFromV2 = new Function('_', 'humanizedDateTime', `return ${nativeFunction(nativeCharacters, 'readFromV2')}`)(_, () => 'fixture');
const getCharaCardV2 = new Function('readFromV2', `return ${nativeFunction(nativeCharacters, 'getCharaCardV2')}`)(readFromV2);
const util = await readFile(path.join(native, 'src/util.js'), 'utf8');
const mutateJsonString = new Function(`return ${nativeFunction(util, 'mutateJsonString')}`)();
const card = { spec: 'chara_card_v3', spec_version: '3.0', name: 'Moon', fav: true, chat: 'PRIVATE', data: {
    name: 'Moon', description: '完整角色正文', personality: 'kind', scenario: 'night', first_mes: 'hello', mes_example: 'example', tags: ['tag'],
    character_book: { name: 'embedded', entries: [{ keys: ['moon'], content: '内嵌世界书', extensions: { custom: true } }] },
    extensions: { fav: true, talkativeness: 0.5, regex_scripts: [{ id: 'keep' }], custom: { nested: ['keep'] } },
}, extensions: { foreign: 'keep' } };
const { default: encode } = await import(pathToFileURL(path.join(temp, 'encode.mjs')));
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
const pixel = Buffer.from(encode([{ name: 'IHDR', data: ihdr }, { name: 'IDAT', data: deflateSync(Buffer.from([0, 255, 0, 0, 255])) }, { name: 'IEND', data: new Uint8Array() }]));
const png = write(pixel, JSON.stringify(card));
await writeFile(path.join(temp, 'a.png'), png);
let nativeHandler;
const router = { post(route, middleware, handler) { assert.equal(route, '/export'); nativeHandler = handler; } };
const start = nativeCharacters.indexOf("router.post('/export',");
assert.ok(start > 0);
const end = nativeCharacters.indexOf('\n});', start) + 4;
new Function('router', 'validateAvatarUrlMiddleware', 'path', 'sanitize', 'fs', 'fsPromises', 'read', 'write', 'mutateJsonString', 'unsetPrivateFields', 'mime', 'readCharacterData', 'getCharaCardV2', nativeCharacters.slice(start, end))(
    router, () => {}, path, value => path.basename(value), fs, fs.promises, read, write, mutateJsonString, unsetPrivateFields,
    { lookup: () => 'image/png' }, async file => read(await readFile(file)), getCharaCardV2,
);
const pluginRoot = '/scripts/extensions/third-party/cloudmoon-fixture/';
const chunk = (await readdir(path.join(root, 'dist'))).find(name => name.startsWith('export-optimizer-'));
const requests = [];
const popupStub = `export const POPUP_TYPE={TEXT:1}; export class Popup {
    constructor(body){this.body=body;this.content=body;this.dlg=body;if(body.classList.contains('cla-manual-content')){window.manualBody=body;window.manualPopup=this;}}
    show(){document.body.append(this.body);return new Promise(resolve=>this.resolve=resolve);}
    completeCancelled(){this.body.remove();this.resolve?.();return Promise.resolve();}
    static show={text:async(title,text)=>{const body=document.createElement('div');body.innerHTML='<h3>'+title+'</h3>'+text;return new Popup(body).show();}};
}`;
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px sans-serif;margin:12px}.menu_button{display:block;margin:8px 0;padding:8px;max-width:100%;white-space:normal}section{max-width:500px}p{overflow-wrap:anywhere}</style>
<button id="extensions_details">管理扩展</button><div id="extensions_settings2"></div>
<form id="form_create"><input name="description" value="unsaved draft"></form>
<select id="world_editor_select"><option value="0">book</option><option value="1">other</option></select>
<button id="world_popup_export">原生导出</button>
<script type="module">
import { ExportOptimizer, serializeWorldInWorker } from '${pluginRoot}dist/${chunk}';
import { SettingsPanel } from '${pluginRoot}ui/panel.js';
import { normalizeSettings } from '${pluginRoot}settings.js';
window.scriptApi={this_chid:0,characters:[{avatar:'a.png'},{avatar:'b.png'}]};
window.optimizer=new ExportOptimizer({scriptApi,getRequestHeaders:()=>({'X-CSRF-Token':'fixture'})});optimizer.start();
window.serializeWorldInWorker=serializeWorldInWorker;
window.panel=new SettingsPanel({settings:normalizeSettings({}),onSettingChange:async()=>{},getStatus:async()=>({}),resourceOptions:{openExport:()=>optimizer.open()}});panel.mount();
window.current={schema:1,name:'book',data:{entries:{0:{uid:0,content:'latest unsaved'},101:{uid:101,content:'hidden other page',disable:true,extensions:{keep:1}}},originalData:{name:'book',extensions:{keep:true}}}};
window.worldApi={world_names:['book','other'],getCloudMoonWorldInfoEditor:()=>current};
window.originalExportClicks=0;document.getElementById('world_popup_export').onclick=()=>originalExportClicks++;
document.getElementById('extensions_details').onclick=()=>queueMicrotask(()=>{const root=document.createElement('div');root.className='popup';root.innerHTML='<div class="extension_block" data-name="/cloudmoon-fixture"><div class="extension_actions"></div></div>';document.body.append(root);});
window.ready=true;
</script>`;
const server = createServer(async (req, res) => {
    try {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        if (pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
        if (pathname === '/api/characters/export') {
            let body = ''; for await (const part of req) body += part;
            requests.push(JSON.parse(body));
            const response = { setHeader: (...args) => res.setHeader(...args), type(type) { res.setHeader('Content-Type', type === 'json' ? 'application/json' : type); return this; },
                send: data => res.end(data), sendStatus: code => { res.statusCode = code; res.end(); } };
            await nativeHandler({ body: JSON.parse(body), user: { directories: { characters: temp } } }, response);
            return;
        }
        res.setHeader('Content-Type', 'text/javascript');
        if (pathname === '/scripts/popup.js') { res.end(popupStub); return; }
        if (pathname === '/scripts/world-info.js') { res.end('export const world_names=["book","other"];'); return; }
        assert.ok(pathname.startsWith(pluginRoot));
        const file = path.resolve(root, pathname.slice(pluginRoot.length)); assert.ok(file.startsWith(root + path.sep));
        res.end(await readFile(file));
    } catch (error) { res.statusCode = 500; res.end(error.message); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const metrics = [];
try {
    for (const [engineName, engine, launchOptions] of [
        ['Chromium', chromium, { executablePath: process.env.CLA_BROWSER_EXECUTABLE ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }],
        ['WebKit', webkit, { executablePath: process.env.CLA_WEBKIT_EXECUTABLE }],
    ]) {
        let browser;
        try { browser = await engine.launch({ headless: true, ...launchOptions }); }
        catch (error) { console.log(`${engineName} unavailable: ${error.message.split('\n')[0]}`); continue; }
        try {
            const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
            const errors = []; page.on('pageerror', error => { errors.push(error.message); console.log('Page error:', error.message); });
            page.on('response', response => { if (response.status() >= 400) console.log('HTTP', response.status(), response.url()); });
            page.setDefaultTimeout(10000);
            await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => window.ready, null, { timeout: 10000 });
            await page.locator('.cla-overall-status .cla-manual-button').click();
            assert.equal(await page.locator('.cla-manual-content h3').textContent(), '简单说明书');
            assert.equal(await page.locator('.cla-manual-content p').count(), MANUAL.length);
            await page.evaluate(() => manualPopup.completeCancelled());
            await page.evaluate(() => optimizer.open());
            for (const format of ['png', 'json']) {
                const download = page.waitForEvent('download');
                await page.getByRole('button', { name: `导出已保存角色卡 · ${format.toUpperCase()}`, exact: true }).click();
                await page.waitForFunction(() => !optimizer.job, null, { timeout: 5000 });
                const file = await download; assert.equal(file.suggestedFilename(), `a.${format}`);
                const bytes = await readFile(await file.path());
                const data = format === 'png' ? JSON.parse(read(bytes)) : JSON.parse(bytes);
                assert.equal(data.fav, false); assert.equal(data.data.extensions.fav, false); assert.equal(data.chat, undefined);
                assert.deepEqual(data.data.character_book, card.data.character_book);
                assert.deepEqual(data.data.extensions.custom, card.data.extensions.custom);
                assert.deepEqual(data.extensions, card.extensions);
                assert.equal(await page.locator('[name=description]').inputValue(), 'unsaved draft');
                if (format === 'png') {
                    assert.deepEqual(extract(bytes).filter(c => c.name === 'IDAT'), extract(png).filter(c => c.name === 'IDAT'));
                    for (const key of ['chara', 'ccv3']) {
                        const metadata = extract(bytes).filter(c => c.name === 'tEXt').map(c => pngText.decode(c.data)).find(c => c.keyword === key);
                        assert.ok(metadata, key); const value = JSON.parse(Buffer.from(metadata.text, 'base64'));
                        assert.equal(value.chat, undefined); assert.equal(value.fav, false);
                        assert.deepEqual(value.data.character_book, card.data.character_book);
                    }
                }
            }
            await page.evaluate(() => { optimizer.worldApi=worldApi; });
            const worldDownload = page.waitForEvent('download');
            await page.evaluate(() => optimizer.exportWorld());
            const world = await readFile(await (await worldDownload).path(), 'utf8');
            assert.deepEqual(JSON.parse(world), await page.evaluate(() => current.data));
            const perf = await page.evaluate(async () => {
                const data = { entries: Object.fromEntries(Array.from({ length: 1024 }, (_, i) => [i, { uid: i, content: '完整世界书测试'.repeat(1024), disable: i % 3 === 0 }])) };
                let start = performance.now(); const text=JSON.stringify(data); const original=new Blob([text],{type:'application/json'}); const nativeMs=performance.now()-start;
                start=performance.now();const pending=serializeWorldInWorker(data,new AbortController().signal);const workerMainMs=performance.now()-start;
                const blob=await pending; const workerTotalMs=performance.now()-start;
                if(await blob.text()!==text)throw Error('worker content differs');
                return {bytes:original.size,nativeMainMs:nativeMs,workerMainMs,workerTotalMs};
            });
            metrics.push({ engine: engineName, ...perf });
            await page.evaluate(async () => {
                current.data.entries[0].content='x'.repeat(1024*1024);
                optimizer.worldApi=worldApi;
                const pending=optimizer.exportWorld();
                document.getElementById('world_editor_select').value='1';
                document.getElementById('world_editor_select').dispatchEvent(new Event('change'));
                if(await pending)throw Error('switched world was downloaded');
                optimizer.worldApi={};await optimizer.exportWorld();
                if(originalExportClicks!==1)throw Error('native fallback not reached');
                optimizer.stop();await Promise.resolve();
                if(document.querySelector('[data-cloudmoon-export]'))throw Error('export dialog retained');
                document.getElementById('world_popup_export').click();
                if(originalExportClicks!==2)throw Error('native behavior changed');
                panel.remove();
                if(document.querySelector('[data-cloudmoon-manual]'))throw Error('manual manager entry retained');
            });
            assert.deepEqual(errors, []);
            console.log(`${engineName}: native PNG/JSON metadata + private cleanup, unchanged draft/avatar, complete world data, Worker byte equality, cancellation, native fallback, manager manual and disable cleanup passed.`);
        } finally { await browser.close(); }
    }
    assert.ok(metrics.length, 'at least one browser must run');
    assert.ok(requests.every(request => request.avatar_url === 'a.png' && ['png', 'json'].includes(request.format)));
    assert.equal(await readFile(path.join(native, 'public/scripts/world-info.js'), 'utf8'), nativeWorld, 'native source unchanged');
    console.log(JSON.stringify({ metrics, requests }, null, 2));
} finally { await new Promise(resolve => server.close(resolve)); await rm(temp, { recursive: true, force: true }); }
