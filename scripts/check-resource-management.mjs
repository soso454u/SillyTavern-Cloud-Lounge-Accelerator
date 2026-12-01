// Local browser fixture for the settings entry, file manager and UI-only mode.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createChatTagFilter } from '../utils/chat-tag-filter.js';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');
const root = new URL('../', import.meta.url);
const { version } = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
const css = await readFile(new URL('resource.css', root), 'utf8');
const token = 'fixture-csrf';
// Point at an unmodified SillyTavern public/ checkout: use its real Popup,
// template and CSS, while unrelated application services remain fixture stubs.
if (!process.env.CLA_NATIVE_PUBLIC) throw new Error('Set CLA_NATIVE_PUBLIC to a SillyTavern public/ directory');
const nativeRoot = process.env.CLA_NATIVE_PUBLIC;
const nativeAssets = new Map(await Promise.all([
    ['/popup.js', 'scripts/popup.js'], ['/css/popup.css', 'css/popup.css'],
    ['/css/popup-safari-fix.css', 'css/popup-safari-fix.css'],
    ['/lib/dialog-polyfill.css', 'lib/dialog-polyfill.css'],
    ['/lib/dialog-polyfill.esm.js', 'lib/dialog-polyfill.esm.js'],
    ['/lib/jquery.js', 'lib/jquery-3.5.1.min.js'],
].map(async ([url, file]) => [url, await readFile(path.join(nativeRoot, file), 'utf8')])));
const nativeIndex = await readFile(path.join(nativeRoot, 'index.html'), 'utf8');
const popupTemplate = nativeIndex.match(/<template id="popup_template"[\s\S]*?<\/template>/u)?.[0];
assert.ok(popupTemplate, 'native Popup template exists');
nativeAssets.set('/RossAscends-mods.js', 'export const shouldSendOnEnter = () => true;');
nativeAssets.set('/i18n.js', 'export const t = (strings, ...values) => String.raw({raw: strings}, ...values);');
nativeAssets.set('/power-user.js', 'export const power_user = {}; export const toastPositionClasses = [];');
nativeAssets.set('/world-info.js', "export const world_names = ['示例世界书']; export const selected_world_info = ['示例世界书']; export const worldInfoCache = new Map(); export const world_info = {};");
nativeAssets.set('/preset-manager.js', `export function getPresetManager(apiId) {
    return {
        select: window.jQuery('#fixture-native-preset'),
        findPreset: name => apiId === 'openai' && name === '示例预设' ? 'native-value' : undefined,
        async selectPreset(value) {
            this.select.val(value);
            await Promise.resolve();
            window.nativePreset = [apiId, this.select.val()];
        },
    };
}`);
nativeAssets.set('/utils.js', `export const uuidv4 = () => crypto.randomUUID();
export const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
export function removeFromArray(array, item) { const index = array.indexOf(item); if(index >= 0) array.splice(index, 1); }
export function runAfterAnimation(element, callback) { setTimeout(callback, 10); }`);
let markdown = false;
try {
    const showdown = await readFile(require.resolve('showdown/dist/showdown.min.js'), 'utf8');
    const purify = await readFile(path.join(path.dirname(require.resolve('dompurify')), 'purify.es.mjs'), 'utf8');
    nativeAssets.set('/fixture-showdown.js', showdown);
    nativeAssets.set('/fixture-purify.js', purify);
    nativeAssets.set('/lib.js', 'export { default as DOMPurify } from "/fixture-purify.js"; export const showdown = window.showdown;');
    markdown = true;
} catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/popup.css"><link rel="stylesheet" href="/style.css">
<style>
:root{--SmartThemeBodyColor:#ddd9e5;--SmartThemeBlurTintColor:#24202d;--SmartThemeBorderColor:#766789;--SmartThemeQuoteColor:#b4a6ea;--black30a:#0005;--SmartThemeBlurStrength:2px}
.light{--SmartThemeBodyColor:#384b41;--SmartThemeBlurTintColor:#faf9f3;--SmartThemeBorderColor:#c6d2c8;--SmartThemeQuoteColor:#47705c}
.menu_button{width:min-content}
body{color:var(--SmartThemeBodyColor);background:var(--SmartThemeBlurTintColor);font:16px system-ui,sans-serif}
.menu_button,.text_pole{padding:.42rem;color:inherit;background:var(--SmartThemeBlurTintColor);border:1px solid var(--SmartThemeBorderColor);border-radius:.3rem}
</style>
${popupTemplate}<script src="/lib/jquery.js"></script>
${markdown ? '<script src="/fixture-showdown.js"></script>' : ''}<script>window.toastr={options:{},error:message=>{throw new Error(message)}};</script>
<div id="right-nav-panel" class="closedDrawer"></div><button id="rightNavDrawerIcon" onclick="document.getElementById('right-nav-panel').classList.remove('closedDrawer')">Native characters</button>
<button id="rm_button_characters" onclick="window.characterOpens=(window.characterOpens||0)+1">Character list</button>
<div id="WorldInfo" class="closedDrawer"></div><button id="WIDrawerIcon" onclick="window.worldOpens=(window.worldOpens||0)+1;document.getElementById('WorldInfo').classList.remove('closedDrawer')">Native worlds</button>
<select id="fixture-native-preset" hidden><option value="native-value">示例预设</option></select>
<select id="world_editor_select" hidden><option value="">选择世界书</option><option value="0" selected>示例世界书</option></select>
<div id="extensions_settings2"></div><div id="world_info_pagination" hidden><select class="J-paginationjs-size-select"></select></div><div id="chat"><div class="mes" mesid="1">Fixture</div></div>
<script type="module">
import { SettingsPanel } from '/ui/panel.js';
import { PerformanceDiagnostics } from '/modules/performance-diagnostics.js';
if (location.search.includes('light')) document.documentElement.classList.add('light');
const performanceDiagnostics = new PerformanceDiagnostics(window);
window.performanceDiagnostics = performanceDiagnostics;
const scriptApi = {
    main_api: 'openai',
    characters: [{avatar:'示范角色.png', name:'书库演示角色'}, {avatar:'权限示例.png'}, {avatar:'编辑示例.png'}],
    async selectCharacterById(index) { this.this_chid = index; window.nativeCharacter = this.characters[index].avatar; },
    getThumbnailUrl() { return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="%23637280"/><circle cx="40" cy="28" r="15" fill="%23d7c8ab"/><path d="M8 80q0-36 32-36t32 36" fill="%23b5bfcb"/></svg>'.replaceAll('%23','#')); },
    async printCharacters() {}, setCharacterId(index) { this.this_chid = index; },
};
const cacheController = { findRegistration: async () => null, isOurs: () => false, cancelWarmup() {} };
const settings = {};
window.settingsPanel = new SettingsPanel({
    settings, onSettingChange: async (key, value) => { settings[key] = value; }, getStatus: async () => ({}),
    worldInfoPageSize: { read: async () => { window.worldInfoReads = (window.worldInfoReads ?? 0) + 1; return 25; } },
    resourceOptions: {
        openTransfer: async () => { window.transferOpens = (window.transferOpens ?? 0) + 1; },
        closeTransfer: () => {},
        cacheController, performanceDiagnostics, scriptApi, isBusy: () => false, chat: [{ mes: 'Fixture' }],
        getChatId: () => 'fixture', getRequestHeaders: () => ({ 'X-CSRF-Token': '${token}' }),
        getChatTags: () => settings.chatTags, saveChatTags: value => { settings.chatTags = value; },
    },
});
window.settingsPanel.mount();
</script>`;

const rows = Array.from({ length: 60 }, (_, i) => ({
    root: 'user', path: 'vault/文件-' + String(i).padStart(2, '0') + '.png',
    name: '文件-' + String(i).padStart(2, '0') + '.png', directory: false, category: 'images',
    risk: 'user-image', size: 512, allocated: 4096, modified: Date.now(), stamp: 'fixture-' + i,
}));
const folder = { root: 'user', path: 'vault', name: '图片文件夹', directory: true, category: 'images', risk: 'user' };
const characters = Array.from({ length: 32 }, (_, index) => {
    const name = ['权限示例.png', '编辑示例.png', '示范角色.png'][index - 29] ?? (index === 0 ? '较长的角色名称'.repeat(8) + '.png' : `角色-${index}.png`);
    const native = { kind: 'character', name };
    return { ...rows[index], category: 'characters', path: 'characters/' + name, name, risk: 'native', native, edit: native };
});
const worlds = [{ ...rows[0], path: 'worlds/示例世界书.json', name: '示例世界书.json', category: 'worlds', risk: 'native', native: { kind: 'world', name: '示例世界书' } }];
const chats = [{ ...rows[0], path: 'chats/示例聊天.jsonl', name: '示例聊天.jsonl', category: 'chats', risk: 'protected' }];
const presets = [{ ...rows[0], path: 'OpenAI Settings/示例预设.json', name: '示例预设.json', category: 'presets', edit: {kind:'preset',name:'示例预设',apiId:'openai'}, risk: 'protected' }];
const folders = [folder, ...['characters','worlds','chats','vectors','backups'].map(category => ({ ...folder, path: category, name: category, category })),
    ...['instruct', 'OpenAI Settings'].map(path => ({ ...folder, path, name: path, category: 'presets' }))];
let nativeDeletes = 0;
const noServer = new Set();
let preview, scanCount = 0, cancelled = 0, deletes = 0;
const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const json = (data, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (url.pathname === '/') {
        if (url.searchParams.has('missing')) noServer.add(request.headers['user-agent']);
        return response.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
    }
    if (nativeAssets.has(url.pathname)) return response.writeHead(200, { 'Content-Type': url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript' }).end(nativeAssets.get(url.pathname));
    if (url.pathname.startsWith('/api/plugins/cloud-lounge-accelerator/resources/')) {
        if (noServer.has(request.headers['user-agent'])) return json({ ok: false }, 404);
        const endpoint = url.pathname.split('/resources')[1];
        let data;
        if (request.method === 'POST') {
            assert.equal(request.headers['x-csrf-token'], token);
            assert.equal(request.headers['x-cla-resource'], '1');
            let raw = '';
            for await (const chunk of request) raw += chunk;
            data = JSON.parse(raw);
        }
        if (endpoint === '/access') return json({ ok: true, admin: false, relations: true, worldDeleteChoices: true, collections: { characters: 'characters', worlds: 'worlds' }, roots: [{ id: 'user', label: '我的数据' }] });
        if (endpoint === '/list') {
            const selectedPath = url.searchParams.get('path');
            const wholeFolder = url.searchParams.get('wholeFolder') === '1';
            const matching = (selectedPath === 'characters' ? characters : selectedPath === 'worlds' ? worlds : selectedPath === 'chats' ? chats : selectedPath === 'OpenAI Settings' ? presets : selectedPath ? rows : folders)
                .filter(item => wholeFolder ? !item.directory : item.name.includes(url.searchParams.get('q') || ''));
            const page = wholeFolder ? 0 : Math.min(Number(url.searchParams.get('page')) || 0, Math.max(0, Math.ceil(matching.length / 50) - 1));
            return json({ ok: true, rows: wholeFolder ? matching : matching.slice(page * 50, (page + 1) * 50),
                page, pageSize: 50, total: matching.length, files: matching.length, folders: 1, wholeFolder });
        }
        if (endpoint === '/image' || endpoint === '/avatar') {
            return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64'));
        }
        if (endpoint === '/content') {
            const selected = url.searchParams.get('path');
            if (selected === worlds[0]?.path) return json({ok:true,type:'world',item:worlds[0],name:'示例世界书',book:{rows:[{name:'示例条目',primary:[],secondary:[],conditions:{},content:'保留世界书完整正文',enabled:true}],total:1,enabled:1,page:0,pageSize:20}});
            if (selected === chats[0].path) {
                const filter = createChatTagFilter(Object.fromEntries(url.searchParams));
                const text = url.searchParams.get('swipe') === '0' ? '<content>第一版正文</content>'
                    : '<prewrite>准备文字</prewrite><content>她把**信**放在窗边。\n\n风吹动了信纸，远处传来了敲门声。\n\n<img src="/reader-image-must-not-load"> </content>';
                return json({
                    ok: true, type: 'chat', item: chats[0], character: '示范角色',
                    rows: [{ role: 'user', name: '读者', date: '2026-11-30T04:20:00.000Z', text: '保留聊天记录正文' },
                        { role: 'character', name: '示范角色', date: '2026-11-30T04:22:00.000Z', text: filter(text), swipes: 2 }],
                    next: { offset: 50 }, more: !url.searchParams.has('offset'),
                });
            }
            const item = characters.find(character => character.path === selected);
            if (item?.name === '权限示例.png') return json({ ok: false, error: '当前会话无法读取示例角色卡' }, 403);
            if (item) return json({
                ok: true, type: 'character', item, card: { name: item.name, spec: 'chara_card_v3', fields: {description:'角色描述正文，保留段落。',first_mes:'你好，很高兴见到你。'}, alternateGreetings: ['另一段开场白'] },
                refs: [{ name: '示例世界书', source: '角色绑定', item: worlds[0] }], groups: [], issues: [],
                history: { rows: chats, total: chats.length, page: 0, pageSize: 24 },
            });
        }
        if (endpoint === '/preview') {
            preview = [...rows, ...characters, ...worlds].filter(item => data.entries.some(entry => entry.path === item.path));
            if (preview.some(item => item.name === '权限示例.png')) return json({ ok: false, error: '服务端拒绝删除示例角色卡' }, 403);
            const card = preview.find(item => item.name === '示范角色.png');
            if (card) preview[preview.indexOf(card)] = { ...card, embeddedWorld: { count: 33 } };
            if (data.includeLinkedWorlds && card && !preview.includes(worlds[0])) {
                preview.push({ ...worlds[0], linkedCards: [JSON.stringify([card.root, card.path])] });
            }
            if (data.worldDeleteChoices) preview = preview.map(item => item.native?.kind === 'world' && !item.linkedCards
                ? { ...item, standaloneWorld: true, impact: '旧关联在删除后会失效。' } : item);
            return json({ ok: true, plan: 'fixture-plan', entries: preview, worldDeleteChoices: true });
        }
        if (endpoint === '/native/prepare') {
            assert.equal(data.confirmUserData, true);
            const [, selectedPath] = JSON.parse(data.key);
            if (selectedPath === worlds[0]?.path) assert.equal(data.confirmStandaloneWorld, true);
            return json({ ok: true, receipt: 'fixture-receipt' });
        }
        if (endpoint === '/native/execute') {
            assert.equal(data.receipt, 'fixture-receipt');
            assert.equal(data.confirmLinkedCache, false);
            const [, selectedPath] = JSON.parse(data.key);
            if (selectedPath === worlds[0]?.path) {
                worlds.shift();
                return json({ ok: true });
            }
            const index = characters.findIndex(item => item.path === selectedPath);
            assert.ok(index >= 0);
            characters.splice(index, 1);
            nativeDeletes++;
            return json({ ok: true });
        }
        if (endpoint === '/native/result') return json({ ok: true, removed: true, size: 512, allocated: 4096 });
        if (endpoint === '/delete') {
            assert.equal(data.confirmUserData, true);
            assert.equal(data.plan, 'fixture-plan');
            const selected = rows.filter(item => data.entries.includes(JSON.stringify([item.root, item.path])));
            for (const item of selected) rows.splice(rows.indexOf(item), 1);
            deletes += selected.length;
            return json({ ok: true, success: selected.length, failed: 0, skipped: 0, size: 512, allocated: 4096,
                issues: [], removed: selected.map(item => JSON.stringify([item.root, item.path])) });
        }
        if (endpoint === '/scan/start') return json({ ok: true, id: 'fixture-scan' });
        if (endpoint === '/scan/step') {
            scanCount++;
            return json({ ok: true, progress: { done: process.env.CLA_RESOURCE_SMOKE === '1', visited: 100, partial: false, at: Date.now(),
                totals:{user:{size:123456789,allocated:123460000}},safe:{files:0,size:0},categories:{images:{size:20000000},chats:{size:44000000},characters:{size:35000000},worlds:{size:20000000}},
                files: [rows.at(-1)], directories: [{ ...folder, size: 123456789 }], skipped: 0 } });
        }
        if (endpoint === '/scan/cancel') { cancelled++; return json({ ok: true }); }
        if (endpoint === '/preview/cancel') return json({ ok: true });
        return json({ ok: false }, 404);
    }
    const file = url.pathname.slice(1);
    if (file === 'group-chats.js') return response.writeHead(200, { 'Content-Type': 'application/javascript' }).end('export const groups = []; export const selected_group = null;');
    if (file === 'resource.css') return response.writeHead(200, { 'Content-Type': 'application/javascript' }).end('export default ' + JSON.stringify(css));
    if (!/^(?:style\.css|(?:ui|modules|utils)\/[a-z0-9-]+\.js|client-core\.js)$/.test(file)) return response.writeHead(404).end();
    try {
        const contents = await readFile(new URL(file, root));
        response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'application/javascript' }).end(contents);
    } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
    browser = await (process.env.CLA_RESOURCE_WEBKIT === '1' ? webkit : chromium).launch({ headless: true, ...(process.env.CLA_BROWSER_EXECUTABLE ? { executablePath: process.env.CLA_BROWSER_EXECUTABLE } : {}) });
    if (process.env.CLA_RESOURCE_SMOKE === '1') {
        await appearanceSmoke(browser, url);
    } else {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    desktop.setDefaultTimeout(10000);
    const errors = [];
    desktop.on('pageerror', error => errors.push(error));
    const requested = [];
    desktop.on('request', request => requested.push(request.url()));
    const open = async page => {
        await page.getByRole('tab', { name: '小功能' }).click();
        assert.equal(await page.getByRole('button', { name: '打开资源管理' }).isVisible(), false);
        await page.getByText('存储与资源管理', { exact: true }).click();
        await page.getByRole('button', { name: '打开资源管理' }).click();
        await page.getByRole('dialog').waitFor();
    };
    await desktop.goto(url);
    await desktop.getByRole('tab', { name: '小功能' }).waitFor();
    assert.ok(!requested.some(url => url.includes('/resource-panel.js') || url.includes('/resources/')));
    await desktop.getByRole('tab', { name: '小功能' }).click();
    assert.equal(await desktop.locator('.cla-resource-entry .cla-advanced-body').count(), 0);
    await desktop.getByText('角色卡与世界书', { exact: true }).click();
    const characterOpen = desktop.getByRole('button', { name: '打开角色卡管理' });
    await characterOpen.click();
    await desktop.getByRole('button', {name:'权限示例',exact:true}).waitFor();
    assert.ok(requested.some(url=>url.includes('path=characters')));
    await desktop.getByRole('button',{name:'关闭',exact:true}).click();
    await desktop.getByRole('dialog').waitFor({state:'detached'});
    await desktop.getByRole('button', { name: '打开世界书管理' }).click();
    await desktop.getByText('示例世界书.json', {exact:true}).waitFor();
    assert.ok(requested.some(url=>url.includes('path=worlds')));
    await desktop.getByRole('button', { name: '示例世界书.json', exact: true }).click();
    await desktop.locator('.cla-resource-world-entry summary').filter({hasText:'示例条目'}).waitFor();
    await desktop.getByRole('button',{name:'关闭',exact:true}).click();
    await desktop.getByRole('dialog').waitFor({state:'detached'});
    assert.deepEqual(await desktop.evaluate(() => [window.characterOpens??0, window.worldOpens??0]), [0,0]);
    await desktop.locator('[data-cla-setting="characterManagement"]').uncheck();
    assert.equal(await characterOpen.isDisabled(), true);
    await desktop.locator('[data-cla-setting="characterManagement"]').check();
    await desktop.getByText('条目转移', { exact: true }).click();
    assert.equal(await desktop.locator('[data-cla-setting="transferWandShortcut"]').isChecked(), false);
    await desktop.getByRole('button', { name: '打开转移窗口' }).click();
    assert.equal(await desktop.evaluate(() => window.transferOpens), 1);
    await desktop.locator('[data-cla-setting="transferTools"]').uncheck();
    assert.equal(await desktop.getByRole('button', { name: '打开转移窗口' }).isDisabled(), true);
    await desktop.locator('[data-cla-setting="transferTools"]').check();
    await open(desktop);
    const bounds = () => desktop.getByRole('dialog').evaluate(dialog => {
        const rect = dialog.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    const frame = await bounds();
    assert.ok(Math.abs(frame.height - 840 * .88) < 2 && Math.abs(frame.width - 1248) < 2, JSON.stringify(frame));
    assert.ok(Math.abs(frame.x - (1280 - frame.width) / 2) < 2 && Math.abs(frame.y - (840 - frame.height) / 2) < 2);
    assert.equal(await desktop.locator('dialog.popup > .popup-body > .popup-content > .cla-resource-dialog').count(), 1);
    await desktop.getByRole('button', { name: '扫描存储', exact:true }).first().click();
    await desktop.getByText('扫描中 · 已检查 100 项').waitFor();
    await desktop.getByRole('button', { name: '文件管理' }).click();
    assert.deepEqual(await bounds(), frame, 'tab switches keep the same frame');
    await desktop.locator('.cla-resource-sidebar .cla-resource-nav-group').last().waitFor();
    assert.equal(await desktop.locator('.cla-resource-sidebar .cla-resource-nav-group').count(),7);
    await desktop.getByRole('button', { name: '聊天',exact:true }).click();
    await desktop.getByText('示例聊天.jsonl',{exact:true}).waitFor();
    await desktop.getByRole('button', { name: '示例聊天.jsonl', exact: true }).click();
    await desktop.getByText('保留聊天记录正文',{exact:true}).waitFor();
    await desktop.getByRole('button',{name:'酒馆预设',exact:true}).click();
    await desktop.getByRole('button', { name: '示例预设.json', exact: true }).click();
    await desktop.getByRole('button',{name:'打开酒馆预设',exact:true}).click();
    await desktop.getByRole('dialog').waitFor({ state: 'detached' });
    assert.deepEqual(await desktop.evaluate(() => window.nativePreset), ['openai', 'native-value']);
    await desktop.getByRole('button', { name: '打开资源管理' }).click();
    await desktop.getByRole('button', { name: '文件管理' }).click();
    await desktop.getByRole('button', { name: '图片',exact:true }).click();
    const imageRow = desktop.locator('.cla-resource-file').filter({has:desktop.getByRole('button',{name:'文件-20.png',exact:true})});
    assert.equal(await desktop.getByRole('checkbox', { name: /^选择 文件/ }).count(), 0);
    await imageRow.getByRole('button', {name:'文件-20.png',exact:true}).click();
    assert.equal(await imageRow.getByRole('button', {name:'文件-20.png',exact:true}).getAttribute('aria-pressed'), 'true');
    await desktop.getByRole('button', {name:'删除文件',exact:true}).click();
    const confirm = desktop.getByRole('button', { name: '确认删除', exact: true });
    await confirm.waitFor();
    assert.ok(await confirm.isEnabled());
    await confirm.click();
    await desktop.getByText(/删除成功 1/).waitFor();
    assert.equal(deletes, 1);
    assert.equal(cancelled, 1);
    assert.ok(scanCount >= 1);
    assert.equal(await desktop.getByText('文件-20.png', { exact: true }).count(), 0);
    if (process.env.CLA_SCREENSHOT_DIR) await desktop.screenshot({ path: path.join(process.env.CLA_SCREENSHOT_DIR, 'resource-desktop.png') });

    await desktop.getByRole('button', { name: '内存诊断' }).click();
    await desktop.getByRole('button', { name: '立即检测' }).click();
    await desktop.getByText('浏览器页面快照').waitFor();
    await desktop.getByRole('button', { name: '记录 30 秒' }).click();
    await desktop.getByRole('button', { name: '打开面板' }).waitFor();
    assert.equal(await desktop.getByRole('dialog').count(), 0, 'recording creates no second dialog');
    assert.equal(await desktop.locator('.cla-resource-entry .cla-resource-compact').count(), 1);
    assert.equal(await desktop.evaluate(() => window.performanceDiagnostics.active), true);
    await desktop.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await desktop.evaluate(() => window.performanceDiagnostics.active), false);
    assert.equal(await desktop.getByRole('dialog').count(), 0);
    assert.equal(await desktop.evaluate(async () => (await import('/popup.js')).Popup.util.popups.length), 0);
    assert.equal(await desktop.locator('style').evaluateAll(nodes => nodes.filter(node => node.textContent.includes('cla-resource-popup')).length), 0);
    // Escape and plugin removal must go through native completion and clean up.
    await desktop.getByRole('button', { name: '打开资源管理' }).click();
    await desktop.getByRole('dialog').waitFor();
    await desktop.keyboard.press('Escape');
    await desktop.getByRole('dialog').waitFor({ state: 'detached' });
    await desktop.getByRole('button', { name: '打开资源管理' }).click();
    await desktop.getByRole('dialog').waitFor();
    await desktop.evaluate(() => window.settingsPanel.remove());
    await desktop.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await desktop.evaluate(async () => (await import('/popup.js')).Popup.util.popups.length), 0);
    await desktop.evaluate(async () => {
        const { ResourcePanel } = await import('/ui/resource-panel.js');
        let finish;
        const panel = new ResourcePanel({ loadPopup: () => new Promise(resolve => { finish = resolve; }) });
        const opening = panel.open();
        panel.close();
        finish(await import('/popup.js'));
        await opening;
    });
    assert.equal(await desktop.getByRole('dialog').count(), 0, 'late Popup import cannot reopen a closed panel');
    assert.deepEqual(errors, []);

    for (const touch of [false, true]) {
        const page = await browser.newPage(touch ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 840 } });
        await page.goto(url);
        await open(page);
        await page.getByRole('button', { name: '文件管理' }).click();
        if (touch) await page.getByRole('button', { name: '资源导航', exact: true }).click();
        await page.getByRole('button', { name: '角色卡', exact: true }).click();
        const row = name => page.locator('.cla-resource-file').filter({ has: page.getByRole('button', { name, exact: true }) });
        assert.equal(await page.locator('.cla-resource-content').evaluate(element => element.scrollWidth > element.clientWidth), false, 'long file names fit the resource content');
        const denied = row('权限示例');
        await denied.scrollIntoViewIfNeeded();
        await denied.locator('.cla-resource-file-name').click();
        const details = page.locator('#cla-resource-inspector');
        await details.getByText('当前会话无法读取示例角色卡').waitFor();
        assert.equal(await denied.evaluate(element => element.classList.contains('is-selected')), true);
        assert.equal(await details.getByRole('button', { name: '重试' }).isVisible(), true);
        await details.getByRole('button', { name: '删除角色卡' }).click();
        await details.getByText('服务端拒绝删除示例角色卡').waitFor();
        assert.equal(await page.getByRole('button', { name: '确认删除', exact: true }).count(), 0);

        const target = row(touch ? '角色-27' : '书库演示角色');
        await target.locator('.cla-resource-file-name').click();
        await details.getByRole('heading', { name: '关联聊天', exact: true }).waitFor();
        const select = target.locator('.cla-resource-file-name');
        assert.equal(await select.getAttribute('aria-pressed'), 'true');
        await details.getByRole('button', { name: '删除角色卡' }).click();
        const confirmCard = page.getByRole('button', { name: '确认删除', exact: true });
        await confirmCard.waitFor();
        assert.ok(await confirmCard.isEnabled());
        await confirmCard.click();
        await page.getByText(/删除成功 1/).waitFor();
        assert.equal(await target.count(), 0);
        assert.equal(await denied.count(), 1);
        await row('编辑示例').locator('.cla-resource-file-name').click();
        await details.getByRole('button', { name: '打开酒馆角色卡' }).click();
        await page.waitForFunction(() => window.nativeCharacter === '编辑示例.png');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        await page.close();
    }
    assert.equal(nativeDeletes, 2);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'resource-fixture-mobile' });
    let accessRequests = 0;
    mobile.on('request', request => { if (request.url().endsWith('/resources/access')) accessRequests++; });
    await mobile.goto(url + '/?light&missing');
    await mobile.getByRole('tab',{name:'小功能'}).click();
    await mobile.getByText('条目转移',{exact:true}).click();
    const transferButton = mobile.getByRole('button',{name:'打开转移窗口'});
    assert.ok(await transferButton.evaluate(button=>button.getBoundingClientRect().width > button.getBoundingClientRect().height*2));
    if (process.env.CLA_SCREENSHOT_DIR) await mobile.screenshot({path:path.join(process.env.CLA_SCREENSHOT_DIR,'resource-settings-mobile.png')});
    await open(mobile);
    await mobile.getByRole('button', { name: '文件管理' }).click();
    await mobile.getByText(/服务器功能需要安装/).waitFor();
    await mobile.getByRole('button', { name: '刷新目录', exact: true }).click();
    assert.equal(accessRequests, 1);
    const cacheName = 'cloud-lounge-static-v2-' + version;
    await mobile.evaluate(async name => {
        const own = await caches.open(name);
        await own.put('/fixture.css', new Response('abc', { headers: { 'Content-Length': '3' } }));
        await own.put('/fixture.js', new Response('def'));
        await (await caches.open('another-plugin')).put('/fixture.css', new Response('unchanged'));
        await (await caches.open('cloud-lounge-static-v2-metadata')).put('/signature', new Response('keep'));
    }, cacheName);
    await mobile.getByRole('button', { name: '缓存清理', exact: true }).click();
    await mobile.getByRole('button', { name: '读取浏览器缓存' }).click();
    await mobile.getByRole('checkbox', { name: version + ' 样式' }).check();
    await mobile.getByRole('button', { name: '清理选中缓存' }).click();
    await mobile.getByRole('button', { name: '确认清理', exact: true }).click();
    await mobile.getByText(/删除成功 1/).waitFor();
    assert.deepEqual(await mobile.evaluate(async name => [
        Boolean(await (await caches.open(name)).match('/fixture.css')),
        Boolean(await (await caches.open(name)).match('/fixture.js')),
        Boolean(await (await caches.open('another-plugin')).match('/fixture.css')),
        Boolean(await (await caches.open('cloud-lounge-static-v2-metadata')).match('/signature')),
    ], cacheName), [false, true, true, true]);
    const dimensions = await mobile.getByRole('dialog').evaluate(dialog => ({
        width: dialog.getBoundingClientRect().width, inner: window.innerWidth,
        overflow: dialog.querySelector('.cla-resource-content').scrollWidth > dialog.querySelector('.cla-resource-content').clientWidth,
    }));
    assert.ok(dimensions.width <= dimensions.inner && !dimensions.overflow, JSON.stringify(dimensions));
    await mobile.getByRole('button', { name: '关闭', exact: true }).click();
    await mobile.getByRole('dialog').waitFor({ state: 'detached' });
    const custom = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await custom.goto(url);
    await custom.evaluate(() => {
        document.documentElement.style.setProperty('--SmartThemeBodyColor', 'rgb(234, 220, 150)');
        document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgb(38, 54, 69)');
        document.documentElement.style.setProperty('--SmartThemeBorderColor', 'rgb(156, 129, 55)');
    });
    await open(custom);
    assert.deepEqual(await custom.getByRole('dialog').evaluate(dialog => ({
        color: getComputedStyle(dialog).color, background: getComputedStyle(dialog).backgroundColor,
        width: dialog.getBoundingClientRect().width,
    })), { color: 'rgb(234, 220, 150)', background: 'rgb(38, 54, 69)', width: 1376 });
    await custom.getByRole('button', { name: '关闭', exact: true }).click();
    await custom.getByRole('dialog').waitFor({ state: 'detached' });
    await custom.evaluate(async () => {
        const { Popup, POPUP_TYPE } = await import('/popup.js');
        const popup = new Popup(document.createElement('p'), POPUP_TYPE.TEXT);
        window.otherPopup = popup;
        void popup.show();
    });
    assert.equal(await custom.getByRole('dialog').evaluate(dialog => dialog.getBoundingClientRect().width), 530, 'other popups keep native sizing');
    await custom.evaluate(() => window.otherPopup.complete(0));
    await custom.close();
    // Reopen the mobile cache tab for a visual artifact after cleanup checks.
    await mobile.getByRole('button', { name: '打开资源管理' }).click();
    await mobile.getByRole('dialog').waitFor();
    await mobile.getByRole('button', { name: '缓存清理', exact: true }).click();
    if (process.env.CLA_SCREENSHOT_DIR) await mobile.screenshot({ path: path.join(process.env.CLA_SCREENSHOT_DIR, 'resource-mobile.png') });
    if (process.env.CLA_SCREENSHOT_DIR) {
        const preview = await browser.newPage({viewport:{width:1440,height:1000}});
        await preview.goto(url+'/?light');
        await preview.getByRole('tab',{name:'小功能'}).click();
        await preview.getByText('角色卡与世界书',{exact:true}).click();
        await preview.getByRole('button',{name:'打开角色卡管理'}).click();
        await preview.getByRole('button',{name:'权限示例',exact:true}).waitFor();
        await preview.getByRole('button',{name:'存储概览',exact:true}).click();
        await preview.getByRole('button',{name:'扫描存储',exact:true}).first().click();
        await preview.getByText('扫描中 · 已检查 100 项').waitFor();
        await preview.getByRole('button',{name:'文件管理',exact:true}).click();
        await preview.getByRole('button',{name:'权限示例',exact:true}).waitFor();
        await preview.screenshot({path:path.join(process.env.CLA_SCREENSHOT_DIR,'resource-manager-light.png')});
        await preview.close();
    }
    console.log('Native Popup sizing, lazy entries, Escape/removal cleanup; resource management desktop/touch selection, inspector preview, native edit, permissions, deletion, diagnostics and UI-only checks passed.');
    }
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}

async function appearanceSmoke(browser, url) {
    for (const [label, viewport, light] of [
        ['desktop-light', { width: 1440, height: 1000 }, true],
        ['mobile-light', { width: 390, height: 844 }, true],
        ['desktop-dark', { width: 1280, height: 840 }, false],
    ]) {
        const touch = label.startsWith('mobile');
        const page = await browser.newPage({ viewport, isMobile: touch, hasTouch: touch });
        page.setDefaultTimeout(8000);
        const errors = [], requests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => requests.push(request.url()));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedText = text; } } });
            window.resourcePointerListeners = 0;
            const add = document.addEventListener.bind(document);
            document.addEventListener = (name, callback, options) => {
                if (name === 'pointerdown' && options?.signal) {
                    window.resourcePointerListeners++;
                    options.signal.addEventListener('abort', () => { window.resourcePointerListeners--; }, { once: true });
                }
                return add(name, callback, options);
            };
        });
        await page.goto(url + (light ? '/?light' : '/'));
        await page.addStyleTag({ content: '.menu_button,.text_pole{border:1px solid #8b998b!important;box-shadow:0 0 0 1px #8b998b!important} summary{list-style:disclosure-closed}' });
        const nav = async name => {
            if (touch) await page.getByRole('button', { name: '资源导航', exact: true }).click();
            await page.locator('.cla-resource-sidebar').getByRole('button', { name, exact: true }).click();
        };
        const screenshot = file => process.env.CLA_SCREENSHOT_DIR
            ? page.screenshot({ path: path.join(process.env.CLA_SCREENSHOT_DIR, file + '-' + label + '.png') }) : null;
        const inspector = page.locator('#cla-resource-inspector');
        const fits = () => page.locator('.cla-resource-content, .cla-resource-browser-scroll, .cla-resource-inspector')
            .evaluateAll(nodes => nodes.every(node => !node.clientWidth || node.scrollWidth <= node.clientWidth + 1));
        const hasCustomArrows = comboboxes => comboboxes.evaluateAll(nodes => nodes.length > 0 && nodes.every(select => {
            const icon = select.nextElementSibling;
            const bounds = select.getBoundingClientRect();
            const arrow = icon?.getBoundingClientRect();
            return getComputedStyle(select).appearance === 'none' && arrow?.width > 0
                && getComputedStyle(icon).pointerEvents === 'none' && arrow.right < bounds.right;
        }));
        assert.equal(await page.locator('[data-cla-page] > *').count(), 0, 'startup mounts only settings navigation');
        if (label === 'desktop-light') {
            await page.getByRole('tab', { name: '聊天显示' }).click();
            await page.locator('[data-cla-setting="worldInfoPageSize"]:enabled').waitFor();
            assert.equal(await page.evaluate(() => window.worldInfoReads), 1);
            await page.getByRole('tab', { name: '常用' }).click();
            assert.equal(await page.locator('[data-cla-setting="worldInfoPageSize"]').count(), 0);
            await page.locator('#world_info_pagination select').dispatchEvent('change');
            assert.equal(await page.evaluate(() => window.worldInfoReads), 1, 'the native pager listener is gone when hidden');
            assert.equal(await page.locator('[data-cla-advanced]').count(), 0, 'advanced rows wait for disclosure');
            await page.getByText('高级信息', { exact: true }).click();
            await page.locator('[data-cla-advanced="version"]').waitFor();
        }
        await page.getByRole('tab', { name: '小功能' }).click();
        await page.getByText('角色卡与世界书', { exact: true }).click();
        await page.getByRole('button', { name: '打开角色卡管理' }).click();
        const first = page.locator('.cla-resource-file').first();
        await first.locator('img').waitFor();
        await page.waitForFunction(() => document.querySelector('.cla-resource-file img')?.naturalWidth > 0);
        assert.ok(await page.locator('.cla-resource-file-list.is-grid').isVisible());
        assert.ok(!requests.some(url => url.includes('/resources/content')), 'browsing covers does not read card details');
        await screenshot('resource');
        await first.evaluate(row => { row.querySelector('img').dataset.claFixtureRetained = 'true'; });
        await page.getByRole('button', { name: '文件列表', exact: true }).click();
        assert.equal(await page.locator('.cla-resource-file-list.is-grid').count(), 0);
        await page.getByRole('button', { name: '封面网格', exact: true }).click();
        assert.equal(await first.locator('img[data-cla-fixture-retained]').count(), 1, 'view switches preserve loaded cover nodes');
        const sort = page.getByRole('combobox', { name: '排序依据' });
        const order = page.getByRole('combobox', { name: '排序方向' });
        assert.ok(await hasCustomArrows(page.locator('.cla-resource-ordering').getByRole('combobox')));
        await sort.selectOption({ label: '按大小' });
        await order.selectOption({ label: '从大到小' });
        await page.waitForFunction(() => document.querySelector('.cla-resource-status')?.textContent === '');
        await page.getByLabel('筛选文件', { exact: true }).click();
        const filters = page.locator('.cla-resource-filter-menu').getByRole('combobox');
        assert.equal(await filters.count(), 2);
        assert.ok(await page.getByRole('option', { name: '大于 10 MB' }).count());
        assert.ok(await hasCustomArrows(filters));
        await screenshot('filters');
        await page.getByLabel('筛选文件', { exact: true }).click();

        const search = page.getByRole('searchbox', { name: '搜索角色名或文件名' });
        await search.fill('书库演示');
        await page.getByRole('button', { name: /书库演示角色.*示范角色.png/ }).click();
        await inspector.getByRole('heading', { name: '关联聊天', exact: true }).waitFor();
        assert.equal(await inspector.locator('.cla-resource-character-hero').count(), 1);
        assert.ok(await fits(), label + ' character layout fits');
        const divider = page.getByRole('separator', { name: '调整详情宽度' });
        const before = await inspector.evaluate(el => el.clientWidth);
        await divider.focus();
        await page.keyboard.press('End');
        assert.ok(await inspector.evaluate(el => el.clientWidth) > before);
        await page.keyboard.press('Home');
        if (!touch) {
            const box = await divider.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x - 80, box.y + box.height / 2, { steps: 4 });
            await page.mouse.up();
            assert.ok(Number(await divider.getAttribute('aria-valuenow')) > 27);
        } else {
            assert.ok(await page.locator('.cla-resource-browser').isVisible(), 'phone keeps the list visible');
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('ArrowLeft');
        }
        const jump = inspector.getByRole('combobox', { name: '跳转角色详情' });
        assert.ok(await hasCustomArrows(jump));
        await jump.selectOption({ label: '备用开场白 1' });
        await inspector.getByText('另一段开场白', { exact: true }).waitFor();
        await inspector.getByRole('button', { name: '复制备用开场白 1' }).click();
        assert.equal(await page.evaluate(() => window.copiedText), '另一段开场白');
        await inspector.getByRole('heading', { name: '角色设定' }).scrollIntoViewIfNeeded();
        await screenshot('character');

        await inspector.getByRole('button', { name: '删除角色卡' }).click();
        const confirmation = page.locator('.cla-resource-confirm');
        await confirmation.waitFor();
        const card = confirmation.getByRole('checkbox', { name: '删除 示范角色.png', exact: true });
        const world = confirmation.getByRole('checkbox', { name: '同时删除主绑定世界书 示例世界书.json' });
        assert.ok(await card.isChecked());
        assert.equal(await world.isChecked(), false);
        const embedded = confirmation.getByRole('checkbox', { name: '随卡删除 示范角色.png 的内嵌世界书' });
        assert.equal(await embedded.isChecked(), false);
        await embedded.check();
        await world.check();
        await confirmation.getByText(/选中 2 项 ·/).waitFor();
        await card.uncheck();
        assert.equal(await world.isChecked(), false);
        assert.ok(await world.isDisabled());
        assert.equal(await embedded.isChecked(), false);
        assert.ok(await embedded.isDisabled());
        assert.equal(await confirmation.getByRole('button', { name: '确认删除', exact: true }).isDisabled(), true);
        await confirmation.getByRole('button', { name: '取消' }).click();

        await inspector.getByRole('button', { name: '阅读聊天' }).click();
        await inspector.getByText('保留聊天记录正文', { exact: true }).waitFor();
        assert.equal(await inspector.locator('.cla-resource-reader time').first().getAttribute('datetime'), '2026-11-30T04:20:00.000Z');
        assert.equal(await page.locator('.cla-resource-browser').isVisible(), false);
        if (markdown) {
            await inspector.locator('.cla-resource-reader-text strong').getByText('信', { exact: true }).waitFor();
            assert.equal(await inspector.locator('.cla-resource-reader-text img').count(), 0);
            assert.ok(!requests.some(url => url.endsWith('/reader-image-must-not-load')));
        }
        assert.ok(await hasCustomArrows(inspector.getByRole('combobox')));
        await inspector.getByRole('combobox', { name: '阅读排版' }).selectOption('large');
        await inspector.getByRole('combobox', { name: '第 2 条消息的回复版本' }).selectOption('0');
        await inspector.getByText('第一版正文', { exact: true }).waitFor();
        await inspector.getByRole('button', { name: '下一页' }).click();
        await inspector.getByText('第 2 页', { exact: true }).waitFor();
        await inspector.getByText('标签筛选', { exact: true }).click();
        await inspector.getByLabel('只读标签').fill('<content>');
        await inspector.getByLabel('排除标签').fill('<prewrite>');
        await inspector.getByRole('button', { name: '应用标签筛选' }).click();
        await inspector.getByText('第 1 页', { exact: true }).waitFor();
        assert.equal(await inspector.getByText(/准备文字/).count(), 0);
        await screenshot('chat');
        await inspector.getByRole('button', { name: '返回关联详情' }).click();
        await inspector.getByRole('heading', { name: '关联世界书' }).waitFor();
        await inspector.getByRole('button', { name: '阅读聊天' }).click();
        assert.equal(await inspector.getByLabel('只读标签').inputValue(), 'content');
        assert.equal(await inspector.getByLabel('排除标签').inputValue(), 'prewrite');
        await inspector.getByRole('button', { name: '返回关联详情' }).click();

        await nav('世界书');
        await page.getByRole('button', { name: '示例世界书.json', exact: true }).click();
        const summary = inspector.locator('.cla-resource-world-entry summary').first();
        await summary.waitFor();
        assert.equal(await summary.locator('.cla-resource-badge').textContent(), '启用');
        const worldText = inspector.locator('.cla-resource-world-entry pre').first();
        assert.equal(await worldText.count(), 0, 'collapsed entries have no text nodes or copy controls');
        await summary.click();
        await worldText.waitFor();
        assert.ok(await inspector.getByText('保留世界书完整正文', { exact: true }).isVisible());
        await summary.click();
        await worldText.waitFor({ state: 'detached' });
        await summary.click();
        await worldText.waitFor();
        assert.ok(await fits(), label + ' world layout fits');
        await screenshot('world');
        await inspector.getByRole('button', { name: '删除文件' }).click();
        assert.ok(await confirmation.getByRole('checkbox', { name: '删除 示例世界书.json' }).isChecked());
        const confirmWorld = confirmation.getByRole('button', { name: '确认删除', exact: true });
        assert.ok(await confirmWorld.isEnabled());
        const [sampleWorld] = worlds;
        await confirmWorld.click();
        await page.getByText(/删除成功 1/).waitFor();
        assert.equal(await page.locator('#world_editor_select').inputValue(), '');
        assert.equal(worlds.length, 0);
        worlds.push(sampleWorld);
        if (label === 'desktop-light') {
            const cleared = await page.evaluate(async () => {
                const { prepareNativeDelete } = await import('/modules/resource-native.js');
                const worldApi = await import('/world-info.js');
                worldApi.world_names.push('连删夹具');
                worldApi.world_info.charLore = [{ name: '已删除角色', extraBooks: ['连删夹具'] }];
                const editor = document.getElementById('world_editor_select');
                editor.append(new Option('连删夹具', '0', false, true));
                for (const [id, value] of [['character_world', '连删夹具'], ['avatar_url_pole', '已删除角色.png']]) {
                    const input = document.createElement('input');
                    input.type = 'hidden';
                    input.id = id;
                    input.value = value;
                    document.body.append(input);
                }
                const perform = await prepareNativeDelete({ kind: 'world', name: '连删夹具' }, {
                    scriptApi: { characters: [], menu_type: 'characters' }, checkIdle() {},
                    removedAvatars: new Set(['已删除角色.png']),
                });
                let executed = false;
                await perform(async () => { executed = true; });
                return executed && editor.value === '' && !worldApi.world_names.includes('连删夹具');
            });
            assert.ok(cleared, 'the deleted card and its stale native editor selections do not block the linked world');
        }

        await nav('酒馆预设');
        await page.getByRole('button', { name: '示例预设.json', exact: true }).click();
        assert.ok(await inspector.getByRole('button', { name: '打开酒馆预设' }).isVisible());
        assert.ok(requests.some(url => url.includes('path=OpenAI+Settings')));

        await nav('图片');
        await page.waitForFunction(() => document.querySelector('.cla-resource-file img')?.naturalWidth > 0);
        await first.locator('.cla-resource-file-name').click();
        await page.waitForFunction(() => document.querySelector('.cla-resource-image-preview img')?.naturalWidth > 0);
        await page.evaluate(() => { window.previousPreviewImage = document.querySelector('.cla-resource-image-preview img'); });
        await inspector.getByRole('button', { name: '关闭预览', exact: true }).click();
        assert.ok(await page.evaluate(() => {
            const image = window.previousPreviewImage;
            delete window.previousPreviewImage;
            return !image.isConnected && !image.hasAttribute('src') && image.onerror === null;
        }), 'closing image preview detaches it and releases its source and callback');
        await page.getByRole('button', { name: '多选文件' }).click();
        await first.locator('.cla-resource-file-name').click();
        await page.locator('.cla-resource-file').nth(1).locator('.cla-resource-file-name').click();
        await page.getByText('已选 2 项', { exact: true }).waitFor();
        await page.getByRole('button', { name: '删除选中', exact: true }).click();
        await confirmation.waitFor();
        assert.equal(await confirmation.locator('.cla-resource-confirm-row').count(), 2);
        await confirmation.getByRole('button', { name: '取消' }).click();
        const fileCount = rows.length;
        await page.getByRole('button', { name: '全选当前文件夹' }).click();
        await page.getByText(`已选 ${fileCount} 项`, { exact: true }).waitFor();
        await page.getByRole('button', { name: '下一页' }).click();
        await page.getByText('2 / 2', { exact: true }).waitFor();
        assert.ok(await page.getByRole('checkbox', { name: '选择 ' + rows.at(-1).name }).isChecked());

        const overview = page.getByRole('button', { name: '存储概览', exact: true });
        await overview.click();
        await page.getByRole('button', { name: '扫描存储', exact: true }).first().click();
        await page.getByText(/扫描结束 · 已检查/).waitFor();
        const rankings = page.locator('.cla-resource-rankings');
        await rankings.getByText('大文件', { exact: true }).click();
        await rankings.getByText('大目录', { exact: true }).click();
        assert.equal(await rankings.locator('details[open]').count(), 2);
        await screenshot('rankings');
        const rankedName = rows.at(-1).name;
        await rankings.getByRole('button', { name: new RegExp(rankedName) }).click();
        const rankedFile = page.getByRole('button', { name: rankedName, exact: true });
        await rankedFile.waitFor();
        if (label === 'desktop-light') {
            await rankedFile.click();
            await inspector.getByRole('button', { name: '删除文件' }).click();
            await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
            await page.getByText(/删除成功 1/).waitFor();
        }
        await overview.click();
        assert.equal(await rankings.locator('details[open]').count(), 2);
        assert.equal(requests.filter(url => url.endsWith('/resources/scan/start')).length, 1);
        if (label === 'desktop-light') {
            assert.equal(await rankings.getByRole('button', { name: new RegExp(rankedName) }).count(), 0);
            assert.ok(await page.getByText('文件可能已变更，容量仍为上次扫描的数据。').isVisible());
            await page.getByRole('button', { name: '内存诊断' }).click();
            await page.getByRole('button', { name: '记录 30 秒' }).click();
            await page.getByRole('button', { name: '打开面板' }).click();
            await page.getByRole('button', { name: '结束记录' }).click();
            await page.getByRole('button', { name: '复制诊断' }).click();
            const samples = await page.evaluate(() => JSON.parse(window.copiedText).documentSamples);
            assert.equal(samples.length, 2, 'a short manual capture samples start and stop');
            assert.ok(samples.every(sample => sample.elements > 0 && Number.isInteger(sample.images)));
            assert.equal(await page.evaluate(() => window.performanceDiagnostics.active), false);
        }
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'detached' });
        if (label === 'desktop-light') {
            assert.equal(await page.evaluate(() => window.resourcePointerListeners), 0);
            const open = page.getByRole('button', { name: '打开角色卡管理' });
            for (let cycle = 0; cycle < 10; cycle++) {
                await open.click();
                await page.locator('.cla-resource-file').first().waitFor();
                assert.equal(await page.evaluate(() => window.resourcePointerListeners), 1);
                await page.getByRole('button', { name: '关闭', exact: true }).click();
                await page.getByRole('dialog').waitFor({ state: 'detached' });
                assert.equal(await page.evaluate(() => window.resourcePointerListeners), 0);
                assert.equal(await page.locator('.cla-resource-dialog, .cla-resource-file').count(), 0);
            }
        }
        assert.deepEqual(errors, []);
        await page.close();
    }
    console.log('Resource workbench passed desktop light/dark and mobile checks for reader tags, folder selection, deletion and returning to stored rankings.');
}
