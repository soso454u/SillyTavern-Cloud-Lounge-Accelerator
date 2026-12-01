// Local browser fixture for the settings entry, file manager and UI-only mode.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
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
nativeAssets.set('/utils.js', `export const uuidv4 = () => crypto.randomUUID();
export const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
export function removeFromArray(array, item) { const index = array.indexOf(item); if(index >= 0) array.splice(index, 1); }
export function runAfterAnimation(element, callback) { setTimeout(callback, 10); }`);
const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/popup.css"><link rel="stylesheet" href="/style.css">
<style>
:root{--SmartThemeBodyColor:#ddd9e5;--SmartThemeBlurTintColor:#24202d;--SmartThemeBorderColor:#766789;--SmartThemeQuoteColor:#b4a6ea;--black30a:#0005;--SmartThemeBlurStrength:2px}
.light{--SmartThemeBodyColor:#28202e;--SmartThemeBlurTintColor:#f6f1fb;--SmartThemeBorderColor:#9d8bad;--SmartThemeQuoteColor:#76529b}
body{color:var(--SmartThemeBodyColor);background:var(--SmartThemeBlurTintColor);font:16px system-ui,sans-serif}
.menu_button,.text_pole{padding:.42rem;color:inherit;background:var(--SmartThemeBlurTintColor);border:1px solid var(--SmartThemeBorderColor);border-radius:.3rem}
</style>
${popupTemplate}<script src="/lib/jquery.js"></script><script>window.toastr={options:{},error:message=>{throw new Error(message)}};</script>
<div id="right-nav-panel" class="closedDrawer"></div><button id="rightNavDrawerIcon" onclick="document.getElementById('right-nav-panel').classList.remove('closedDrawer')">Native characters</button>
<button id="rm_button_characters" onclick="window.characterOpens=(window.characterOpens||0)+1">Character list</button>
<div id="WorldInfo" class="closedDrawer"></div><button id="WIDrawerIcon" onclick="window.worldOpens=(window.worldOpens||0)+1;document.getElementById('WorldInfo').classList.remove('closedDrawer')">Native worlds</button>
<div id="extensions_settings2"></div><div id="chat"><div class="mes" mesid="1">Fixture</div></div>
<script type="module">
import { SettingsPanel } from '/ui/panel.js';
import { PerformanceDiagnostics } from '/modules/performance-diagnostics.js';
if (location.search.includes('light')) document.documentElement.classList.add('light');
const performanceDiagnostics = new PerformanceDiagnostics(window);
window.performanceDiagnostics = performanceDiagnostics;
const scriptApi = {
    characters: [{avatar:'示范角色.png'}, {avatar:'权限示例.png'}, {avatar:'编辑示例.png'}],
    async selectCharacterById(index) { this.this_chid = index; window.nativeCharacter = this.characters[index].avatar; },
    async printCharacters() {}, setCharacterId(index) { this.this_chid = index; },
};
const cacheController = { findRegistration: async () => null, isOurs: () => false, cancelWarmup() {} };
const settings = {};
window.settingsPanel = new SettingsPanel({
    settings, onSettingChange: async (key, value) => { settings[key] = value; }, getStatus: async () => ({}),
    worldInfoPageSize: { read: async () => 25, set: async () => {} },
    resourceOptions: {
        openTransfer: async () => { window.transferOpens = (window.transferOpens ?? 0) + 1; },
        closeTransfer: () => {},
        cacheController, performanceDiagnostics, scriptApi, isBusy: () => false, chat: [{ mes: 'Fixture' }],
        getChatId: () => 'fixture', getRequestHeaders: () => ({ 'X-CSRF-Token': '${token}' }),
    },
});
window.settingsPanel.mount();
</script>`;

const rows = Array.from({ length: 40 }, (_, i) => ({
    root: 'user', path: 'vault/文件-' + String(i).padStart(2, '0') + '.png',
    name: '文件-' + String(i).padStart(2, '0') + '.png', directory: false, category: 'images',
    risk: 'user-image', size: 512, allocated: 4096, modified: Date.now(), stamp: 'fixture-' + i,
}));
const folder = { root: 'user', path: 'vault', name: '图片文件夹', directory: true, category: 'images', risk: 'user' };
const characters = Array.from({ length: 32 }, (_, index) => {
    const name = ['权限示例.png', '编辑示例.png', '示范角色.png'][index - 29] ?? `角色-${index}.png`;
    const native = { kind: 'character', name };
    return { ...rows[index], category: 'characters', path: 'characters/' + name, name, risk: 'native', native, edit: native };
});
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
        if (endpoint === '/access') return json({ ok: true, admin: false, relations: true, collections: { characters: 'characters' }, roots: [{ id: 'user', label: '我的数据' }] });
        if (endpoint === '/list') {
            const selectedPath = url.searchParams.get('path');
            const matching = (selectedPath === 'characters' ? characters : selectedPath ? rows : [folder])
                .filter(item => item.name.includes(url.searchParams.get('q') || ''));
            return json({ ok: true, rows: matching, page: 0, pageSize: 50, total: matching.length, files: matching.length, folders: 1 });
        }
        if (endpoint === '/content') {
            const item = characters.find(character => character.path === url.searchParams.get('path'));
            if (item?.name === '权限示例.png') return json({ ok: false, error: '当前会话无法读取示例角色卡' }, 403);
            if (item) return json({
                ok: true, type: 'character', item, card: { name: item.name, spec: 'chara_card_v3', fields: {}, alternateGreetings: [] },
                refs: [], groups: [], issues: [], history: { rows: [], total: 0, page: 0, pageSize: 24 },
            });
        }
        if (endpoint === '/preview') {
            preview = [...rows, ...characters].filter(item => data.entries.some(entry => entry.path === item.path));
            if (preview.some(item => item.name === '权限示例.png')) return json({ ok: false, error: '服务端拒绝删除示例角色卡' }, 403);
            return json({ ok: true, plan: 'fixture-plan', entries: preview });
        }
        if (endpoint === '/native/prepare') {
            assert.equal(data.confirmUserData, true);
            return json({ ok: true, receipt: 'fixture-receipt' });
        }
        if (endpoint === '/native/execute') {
            assert.equal(data.receipt, 'fixture-receipt');
            assert.equal(data.confirmLinkedCache, false);
            const [, selectedPath] = JSON.parse(data.key);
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
            const index = rows.indexOf(preview[0]);
            rows.splice(index, 1);
            deletes++;
            return json({ ok: true, success: 1, failed: 0, skipped: 0, size: 512, allocated: 4096, issues: [] });
        }
        if (endpoint === '/scan/start') return json({ ok: true, id: 'fixture-scan' });
        if (endpoint === '/scan/step') {
            scanCount++;
            return json({ ok: true, progress: { done: false, visited: 100, partial: false } });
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
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 840 } });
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
    await desktop.getByRole('button', { name: '打开世界书管理' }).click();
    assert.deepEqual(await desktop.evaluate(() => [window.characterOpens, window.worldOpens]), [1, 1]);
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
    assert.ok(Math.abs(frame.height - 840 * .84) < 2 && Math.abs(frame.width - 1280 * .88) < 2, JSON.stringify(frame));
    assert.ok(Math.abs(frame.x - (1280 - frame.width) / 2) < 2 && Math.abs(frame.y - (840 - frame.height) / 2) < 2);
    assert.equal(await desktop.locator('dialog.popup > .popup-body > .popup-content > .cla-resource-dialog').count(), 1);
    assert.ok(!requested.some(url => url.includes('/resources/')));
    await desktop.getByRole('button', { name: '扫描存储' }).click();
    await desktop.getByText('扫描中 · 已检查 100 项').waitFor();
    await desktop.getByRole('button', { name: '文件管理' }).click();
    assert.deepEqual(await bounds(), frame, 'tab switches keep the same frame');
    await desktop.getByRole('button', { name: '图片文件夹' }).click();
    await desktop.getByRole('checkbox', { name: '选择 文件-20.png' }).check();
    await desktop.getByRole('button', { name: '预览删除所选' }).click();
    const confirm = desktop.getByRole('button', { name: '确认删除', exact: true });
    await confirm.waitFor();
    assert.equal(await confirm.isEnabled(), false);
    await desktop.getByRole('checkbox', { name: '确认永久删除所选用户数据' }).check();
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
        await page.getByRole('button', { name: '角色卡', exact: true }).click();
        const row = name => page.locator('.cla-resource-file').filter({ has: page.getByRole('button', { name, exact: true }) });
        const denied = row('权限示例.png');
        await denied.scrollIntoViewIfNeeded();
        await denied.getByRole('button', { name: '展开角色' }).click();
        const details = page.locator('#cla-resource-inline-detail');
        await details.getByText('当前会话无法读取示例角色卡').waitFor();
        assert.equal(await details.evaluate(element => element.previousElementSibling.dataset.path), 'characters/权限示例.png');
        assert.equal(await details.getByRole('button', { name: '重试' }).isVisible(), true);
        await denied.getByRole('button', { name: '删除角色卡' }).click();
        await denied.getByText('服务端拒绝删除示例角色卡').waitFor();
        assert.equal(await page.getByRole('button', { name: '确认删除', exact: true }).count(), 0);

        const target = row(touch ? '角色-27.png' : '示范角色.png');
        await target.getByRole('button', { name: '展开角色' }).click();
        await details.getByText('关联聊天', { exact: true }).waitFor();
        assert.equal(await details.evaluate(element => element.previousElementSibling.dataset.path), touch ? 'characters/角色-27.png' : 'characters/示范角色.png');
        const select = target.getByRole('checkbox');
        assert.equal(await select.isEnabled(), true);
        await select.check();
        if (touch) await target.getByRole('button', { name: '删除角色卡' }).tap();
        else await page.getByRole('button', { name: '预览删除所选' }).click();
        const confirmCard = page.getByRole('button', { name: '确认删除', exact: true });
        await confirmCard.waitFor();
        assert.equal(await confirmCard.isEnabled(), false);
        await page.getByRole('checkbox', { name: '确认永久删除所选用户数据' }).check();
        await confirmCard.click();
        await page.getByText(/删除成功 1/).waitFor();
        assert.equal(await target.count(), 0);
        assert.equal(await denied.count(), 1);
        await row('编辑示例.png').getByRole('button', { name: '在酒馆编辑' }).click();
        await page.waitForFunction(() => window.nativeCharacter === '编辑示例.png');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        await page.close();
    }
    assert.equal(nativeDeletes, 2);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'resource-fixture-mobile' });
    let accessRequests = 0;
    mobile.on('request', request => { if (request.url().endsWith('/resources/access')) accessRequests++; });
    await mobile.goto(url + '/?light&missing');
    await open(mobile);
    await mobile.getByRole('button', { name: '文件管理' }).click();
    await mobile.getByText(/服务器功能需要安装/).waitFor();
    await mobile.getByRole('button', { name: '刷新', exact: true }).click();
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
    })), { color: 'rgb(234, 220, 150)', background: 'rgb(38, 54, 69)', width: 1200 });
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
    console.log('Native Popup sizing, lazy entries, Escape/removal cleanup; resource management desktop/touch selection, inline preview, native edit, permissions, deletion, diagnostics and UI-only checks passed.');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
