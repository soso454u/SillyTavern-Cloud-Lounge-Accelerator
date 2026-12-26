// Exercises the committed production bundle with real plugin modules and mocked
// native SillyTavern APIs. No connection to user servers or chat files.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';

const themeStyles = process.env.CLA_REGEX_THEME_CSS ? await readFile(process.env.CLA_REGEX_THEME_CSS,'utf8') : '';
const pluginRoot = '/scripts/extensions/third-party/cloud-lounge-accelerator/';
const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
const assets = new Map(await Promise.all((await readdir(new URL('../dist/', import.meta.url))).map(async name => [
    `${pluginRoot}dist/${name}`, await readFile(new URL(`../dist/${name}`, import.meta.url), 'utf8'),
])));
const styleUrl = pluginRoot + manifest.css;
assets.set(styleUrl, await readFile(new URL('../' + manifest.css.split('?')[0], import.meta.url), 'utf8'));
assets.set('/script.js', `
    export const chat = [];
    export const characters = [{avatar:'fixture.png',name:'Fixture',chat:'fixture-chat'}];
    export const groups = [];
    export let chat_metadata = {integrity:'fixture-integrity'};
    export const main_api='openai'; export let online_status='no_connection';
    export const markConnected=()=>{online_status='online'};
    export const event_types = {SETTINGS_LOADED:'settings', APP_INITIALIZED:'initialized', APP_READY:'ready', CHAT_CHANGED:'chat',
        STREAM_TOKEN_RECEIVED:'token', GENERATION_STARTED:'start', GENERATION_ENDED:'end', GENERATION_STOPPED:'stop',
        MESSAGE_SENT:'sent', MESSAGE_RECEIVED:'received', MESSAGE_EDITED:'edited', MESSAGE_SWIPED:'swiped', MESSAGE_DELETED:'deleted'};
    export let streamingProcessor = null;
    const handlers = new Map();
    export const listenerCount = () => [...handlers.values()].reduce((sum, list) => sum + list.length, 0);
    export const eventSource = {
        on(name, callback) { handlers.set(name, [...(handlers.get(name) || []), callback]); },
        once(name, callback) { const once = (...args) => { this.removeListener(name, once); return callback(...args); }; this.on(name, once); },
        removeListener(name, callback) { handlers.set(name, (handlers.get(name) || []).filter(item => item !== callback)); },
        async emit(name, ...args) { for (const callback of [...(handlers.get(name) || [])]) await callback(...args); },
    };
    export const getCurrentChatId = () => null;
    export const getRequestHeaders = () => ({'Content-Type':'application/json'});
    export const isGenerating = () => Boolean(streamingProcessor?.running);
    export const refreshSwipeButtons = () => {};
    export const scrollChatToBottom = () => {};
    export const saveSettingsDebounced = () => { window.settingsSaves = (window.settingsSaves || 0) + 1; };
    const getContext = () => ({chat,characters,groups,characterId:0,groupId:null,chatId:characters[0].chat,chatMetadata:chat_metadata,
        saveChat:async()=>undefined});
    globalThis.SillyTavern = {getContext};
    class FixtureProcessor {
        constructor() { this.type='normal'; this.running=true; this.renders=[]; }
        async onProgressStreaming(id, text, final) {
            this.renders.push({id,text,final});
            chat[id].mes=text;
            document.querySelector('#chat .mes_text').textContent=text;
        }
        async finalizeIntermediaryMessage(id, text) { await this.onProgressStreaming(id,text,true); }
    }
    export function beginStream() {
        chat[0]={mes:''};
        document.querySelector('#chat').innerHTML='<div class="mes" mesid="0"><div class="mes_block"><div class="mes_text"></div></div></div>';
        streamingProcessor=new FixtureProcessor();
        return streamingProcessor;
    }
`);
assets.set('/scripts/extensions.js', `export const extension_settings = {cloud_lounge_accelerator:{
    pageAcceleration:true, chatOptimization:true, interactionOptimization:true, autoConnect:true,regexCollections:true,transferTools:true,presetEntryActions:true,presetTokenPreview:true,secretKeyBatch:true,chatHistoryBatch:true, chatPageSize:5, settingsVersion:'2.1.32',
}};`);
assets.set('/scripts/power-user.js', 'export const power_user = {chat_truncation:100,streaming_fps:30,stream_fade_in:true};');
assets.set('/lib.js', 'export const hljs = {highlightElement() {}, highlightBlock() {}, highlightAll() {}};');
assets.set('/scripts/openai.js', 'export const promptManager = null;');
// Native Popup.show stays pending until completion, including when the plugin closes it.
assets.set('/scripts/popup.js', `
    export const POPUP_TYPE={TEXT:'text'};
    export class Popup {
        constructor(body) {
            this.dlg=document.createElement('div');
            this.dlg.append(body);
            this.dlg.closeFixture=()=>this.complete(0);
        }
        show() {
            document.body.append(this.dlg);
            return new Promise(resolve=>this.resolve=resolve);
        }
        complete(result) {
            this.dlg.remove();
            this.resolve(result);
        }
    }
    Popup.util={popups:[]};
    Popup.show={confirm:async()=>true};
`);
assets.set('/scripts/user.js', 'export const getCurrentUserHandle=()=>"fixture-user";');
assets.set('/scripts/secrets.js', 'export const SECRET_KEYS={CUSTOM:"api_key_custom"}; export const resolveSecretKey=()=>"api_key_custom";export const secret_state={}; export async function deleteSecret() {}');
assets.set('/scripts/tokenizers.js','export const countTokensOpenAIAsync=async()=>0;export const getTokenizerModel=()=>"fixture";');
assets.set('/scripts/group-chats.js', 'export const selected_group=null; export const groups=[];');
assets.set('/scripts/utils.js', 'export const regexFromString = input => new RegExp(input);');
assets.set('/scripts/extensions/regex/engine.js', `
    export const SCRIPT_TYPES = {GLOBAL:0, PRESET:1, SCOPED:2};
    export const getScriptsByType = type => type === 0 ? (window.fixtureScripts || []) : [];
    export const saveScriptsByType = async (next, type) => {
        if (type !== 0) throw new Error('unexpected fixture scope');
        window.fixtureScripts = next;
        window.ruleOrderWrites = (window.ruleOrderWrites || 0) + 1;
        (await import('/script.js')).saveSettingsDebounced();
    };
`);
async function checkStreamingBudget(page, moduleUrl) {
    const result = await page.evaluate(async url => {
        const { ChatRendering } = await import(url);
        const { eventSource } = await import('/script.js');
        const chat = document.getElementById('chat');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        let callbacks = 0, scheduled = 0, maxPending = 0, pending = 0;
        class Probe extends ChatRendering {
            collect(records) {
                callbacks++;
                super.collect(records);
            }
        }
        const rendering = new Probe({
            eventSource, eventTypes: { MESSAGE_UPDATED: 'fixture-update' }, getCurrentChatId: () => 'fixture',
            scheduler: {
                async schedule(callback, { signal }) {
                    scheduled++;
                    maxPending = Math.max(maxPending, ++pending);
                    await frame();
                    pending--;
                    signal.throwIfAborted();
                    callback(performance.now() + 4);
                },
            },
        });
        const settle = async count => {
            let idle = 0;
            for (let i = 0; i < 100; i++) {
                await frame();
                if (pending || rendering.job || rendering.tracked.size !== count) idle = 0;
                else if (++idle === 3) return;
            }
            throw new Error('Chat rendering failed to settle');
        };
        const samples = [];
        chat.replaceChildren(...Array.from({ length: 40 }, (_, id) => makeRow(id)));
        rendering.start();
        try {
            for (const size of [40, 160]) {
                const added = Array.from({ length: size - chat.children.length }, (_, i) => makeRow(chat.children.length + i));
                if (added.length) chat.append(...added);
                await settle(size - 1);
                const tail = chat.lastElementChild.querySelector('.mes_text');
                const initial = { callbacks, scheduled };
                for (let i = 0; i < 100; i++) {
                    tail.innerHTML = '<p>token</p>';
                    tail.firstChild.firstChild.data = 'token ' + i;
                    await Promise.resolve();
                }
                await settle(size - 1);
                samples.push([callbacks - initial.callbacks, scheduled - initial.scheduled, rendering.tracked.has(tail)]);
            }
            const oldTail = chat.lastElementChild;
            oldTail.remove();
            await settle(158);
            callbacks = scheduled = 0;
            chat.lastElementChild.querySelector('.mes_text').replaceChildren('regenerating');
            await settle(158);
            samples.push([callbacks, scheduled, rendering.tracked.has(chat.lastElementChild.querySelector('.mes_text'))]);
            const edited = chat.children[60].querySelector('.mes_text');
            edited.firstChild.firstChild.data = 'short';
            await eventSource.emit('fixture-update', 60);
            await settle(158);
            const height = edited.style.containIntrinsicHeight;
            rendering.stop();
            callbacks = scheduled = 0;
            edited.textContent = 'after stop';
            await eventSource.emit('fixture-update', 60);
            await frame();
            return { samples, maxPending, height, stopped: [callbacks, scheduled, pending, rendering.tracked.size, rendering.changes.size] };
        } finally {
            rendering.stop();
            chat.replaceChildren();
        }
    }, moduleUrl);
    assert.deepEqual(result.samples, [[0, 0, false], [0, 0, false], [0, 0, false]]);
    assert.equal(result.maxPending, 1);
    assert.equal(result.height, 'auto 20px');
    assert.deepEqual(result.stopped, [0, 0, 0, 0, 0]);
}

async function checkRendering(page, requests) {
    const toggle = page.locator('[data-cla-setting="chatRendering"]');
    async function setRendering(enabled) {
        await page.waitForFunction(() => !document.querySelector('[data-cla-setting="chatRendering"]').disabled);
        if (page.context().browser().browserType().name() === 'webkit') await toggle.press('Space');
        else await toggle.setChecked(enabled);
        assert.equal(await toggle.isChecked(), enabled);
    }
    assert.equal(await toggle.isChecked(), false);
    assert.equal(requests.some(url => url.includes('/dist/chat-rendering-')), false);
    assert.equal(await page.locator('[data-cla-setting="avatarLoading"]').count(), 0);
    await page.evaluate(() => {
        const row = document.querySelector('#character_template .character_select').cloneNode(true);
        row.style.cssText = 'position:absolute;top:20000px';
        const image = row.querySelector('img');
        image.width = image.height = 40;
        image.onerror = () => { image.alt = 'native fallback'; };
        image.src = '/distant-avatar.png';
        document.getElementById('rm_print_characters_block').append(row);
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.waitForFunction(() => document.querySelector('#rm_print_characters_block img').fetchPriority === 'low');
    assert.ok(!requests.includes('/distant-avatar.png'));
    await page.locator('#rm_print_characters_block .character_select').evaluate(row => { row.style.top = '0px'; });
    await page.waitForFunction(() => document.querySelector('#rm_print_characters_block img').alt === 'native fallback');
    assert.equal(requests.filter(url => url === '/distant-avatar.png').length, 1);
    assert.equal(await page.locator('#rm_print_characters_block img').getAttribute('fetchpriority'), null);
    const avatars = await page.evaluate(async () => {
        const images = [];
        for (const [template, list] of [['character_template', 'rm_print_characters_block'], ['user_avatar_template', 'user_avatar_block']]) {
            const row = document.getElementById(template).firstElementChild.cloneNode(true);
            const image = row.querySelector('img');
            image.src = '/avatar-missing.png';
            row.style.cssText = 'position:fixed;top:0;left:0';
            image.width = image.height = 40;
            document.getElementById(list).replaceChildren(row);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            images.push([image.loading, image.decoding, image.fetchPriority]);
        }
        const chat = document.getElementById('chat');
        chat.innerHTML = '<div class="welcomePanel"><div class="recentChatList"><div class="recentChat"><div class="avatar"><img src="/avatar-missing.png"></div></div></div></div>';
        await Promise.resolve();
        const recent = chat.querySelector('img');
        images.push([recent.getAttribute('loading'), recent.decoding, recent.fetchPriority]);
        const list = document.getElementById('user_avatar_block');
        list.innerHTML = '<div class="avatar-container"><div class="avatar"><img loading="eager" src="/avatar-missing.png"></div></div>';
        await Promise.resolve();
        const replacement = list.querySelector('img');
        images.push([replacement.loading, replacement.decoding, replacement.getAttribute('src')]);
        const custom = document.createElement('img');
        custom.setAttribute('loading', 'eager');
        custom.setAttribute('decoding', 'sync');
        custom.setAttribute('fetchpriority', 'high');
        replacement.replaceWith(custom);
        await Promise.resolve();
        images.push([custom.loading, custom.decoding, custom.fetchPriority, replacement.getAttribute('decoding')]);
        return images;
    });
    assert.deepEqual(avatars, [
        ['lazy', 'async', 'auto'], ['lazy', 'async', 'auto'], [null, 'async', 'auto'],
        ['eager', 'async', '/avatar-missing.png'], ['eager', 'sync', 'high', null],
    ]);
    await page.evaluate(() => {
        const chat = document.getElementById('chat');
        chat.style.cssText = 'height:260px;width:320px;overflow:auto;overflow-anchor:none';
        window.makeRow = id => {
            const row = document.createElement('div');
            row.className = 'mes';
            row.setAttribute('mesid', id);
            row.innerHTML = '<div class="mes_block"><div class="mes_text"><p>Plain text '.concat('content '.repeat(45), '</p></div></div>');
            return row;
        };
        const style = document.createElement('style');
        style.textContent = '#chat .mes_text {padding:5px 0;line-height:20px} #chat p {margin:0}';
        document.head.append(style);
        chat.replaceChildren(...Array.from({ length: 29 }, (_, index) => makeRow(index + 15)));
        chat.scrollTop = 850;
    });
    await setRendering(true);
    await page.waitForFunction(() => !document.querySelector('[data-cla-setting="chatRendering"]').disabled);
    assert.equal(await page.locator('#chat [style*="content-visibility"]').count(), 0);
    const before = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const anchor = chat.children[4];
        const top = anchor.getBoundingClientRect().top - chat.getBoundingClientRect().top;
        chat.prepend(...Array.from({ length: 15 }, (_, index) => makeRow(index)));
        chat.scrollTop += anchor.getBoundingClientRect().top - chat.getBoundingClientRect().top - top;
        return { top: chat.scrollTop, height: chat.scrollHeight };
    });
    const distant = '#chat [mesid="0"] .mes_text';
    await page.waitForFunction(selector => document.querySelector(selector).style.contentVisibility === 'auto', distant);
    const after = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        return { top: chat.scrollTop, height: chat.scrollHeight };
    });
    assert.deepEqual(after, before);
    assert.equal(await page.locator('#chat [mesid="19"] .mes_text').evaluate(node => node.style.contentVisibility), '');
    assert.equal(await page.locator('#chat .mes:last-child .mes_text').evaluate(node => node.style.contentVisibility), '');
    await page.locator(distant).evaluate(node => { node.innerHTML = '<textarea class="edit_textarea">edit</textarea>'; });
    await page.waitForFunction(selector => !document.querySelector(selector).style.contentVisibility, distant);
    await page.locator(distant).evaluate(node => { node.textContent = 'edited'; });
    await page.waitForFunction(selector => document.querySelector(selector).style.containIntrinsicHeight === 'auto 20px', distant);
    await page.evaluate(() => {
        const chat = document.getElementById('chat');
        ['<img src="/avatar-missing.png">', '<pre><code>code</code></pre>', '<video></video>', '<div class="custom">theme</div>']
            .forEach((html, index) => { chat.children[index].querySelector('.mes_text').innerHTML = html; });
        chat.append(makeRow(44));
    });
    await page.waitForFunction(() => [...document.querySelectorAll('#chat .mes_text')].slice(0, 4).every(node => !node.style.contentVisibility));
    await page.waitForFunction(() => document.querySelector('#chat [mesid="43"] .mes_text').style.contentVisibility === 'auto');
    const size = await page.locator('#chat [mesid="5"] .mes_text').evaluate(node => node.style.containIntrinsicHeight);
    await page.locator('#chat').evaluate(chat => { chat.style.width = '180px'; });
    await page.waitForFunction(previous => {
        const node = document.querySelector('#chat [mesid="5"] .mes_text');
        return node.style.contentVisibility === 'auto' && node.style.containIntrinsicHeight !== previous;
    }, size);
    const narrow = await page.locator('#chat [mesid="5"] .mes_text').evaluate(node => node.style.containIntrinsicHeight);
    await page.evaluate(() => {
        document.getElementById('chat').style.fontSize = '22px';
        document.fonts.dispatchEvent(new Event('loadingdone'));
    });
    await page.waitForFunction(previous => {
        const node = document.querySelector('#chat [mesid="5"] .mes_text');
        return node.style.contentVisibility === 'auto' && node.style.containIntrinsicHeight !== previous;
    }, narrow);
    await page.evaluate(() => { document.getElementById('chat').lastElementChild.remove(); });
    await page.waitForFunction(() => !document.querySelector('#chat [mesid="43"] .mes_text').style.contentVisibility);
    await page.evaluate(() => {
        const chat = document.getElementById('chat');
        while (chat.children.length > 29) chat.firstElementChild.remove();
    });
    await page.waitForFunction(() => !document.querySelector('#chat [style*="content-visibility"]'));
    await page.evaluate(() => document.getElementById('chat').append(makeRow(44)));
    await page.waitForFunction(() => document.querySelector('#chat [style*="content-visibility"]'));
    await setRendering(false);
    assert.equal(await page.locator('#chat [style*="contain-intrinsic"], #chat [style*="content-visibility"]').count(), 0);
    await setRendering(true);
    await page.waitForFunction(() => document.querySelector('#chat [style*="content-visibility"]'));
    await page.evaluate(async () => {
        const chat = document.getElementById('chat');
        window.detachedRow = chat.querySelector('[style*="content-visibility"]');
        chat.replaceChildren(makeRow(0));
        await (await import('/script.js')).eventSource.emit('chat');
    });
    assert.equal(await page.evaluate(() => detachedRow.style.contentVisibility), '');
    await setRendering(false);
}

let deferredDelay = 0;
const server = createServer((request, response) => {
    if (request.url === '/scripts/extensions/third-party/PrivateFixture/start.js') {
        response.setHeader('Content-Type', 'text/javascript');
        setTimeout(() => response.end('export const fixture = true;'), 100);
    } else if (assets.has(request.url)) {
        response.setHeader('Content-Type', request.url.split('?')[0].endsWith('.css')?'text/css':'text/javascript');
        const send = () => response.end(assets.get(request.url));
        if (request.url.includes('/dist/deferred-runtime-') && deferredDelay) setTimeout(send, deferredDelay);
        else send();
    } else if (request.url.startsWith('/api/')) {
        response.writeHead(404, {'Content-Type':'application/json'});
        response.end('{"ok":false}');
    } else if (request.url === '/') {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="' + styleUrl + '"><style>:root{--im-bubble-filter:blur(8px)}#chat .mes_block::before{content:"";backdrop-filter:var(--im-bubble-filter)}</style></head><body><div id="extensionsMenu"></div><input id="custom_api_url_text" hidden value="https://example.invalid/v1"><button id="api_button_openai" class="api_button" hidden>连接</button><script>window.apiConnections=0;document.querySelector("#api_button_openai").onclick=async()=>{window.apiConnections++;(await import("/script.js")).markConnected()};</script><div id="chat"></div><div id="extensions_settings2"></div><div id="regex_container"><div class="regex_settings"><div class="inline-drawer-content" hidden><div class="flex-container"></div><div id="saved_regex_scripts"></div><div id="saved_preset_scripts"></div><div id="saved_scoped_scripts"></div></div></div></div></body></html>');
    } else {
        response.writeHead(404);
        response.end('missing fixture');
    }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    const engine = process.env.CLA_BROWSER === 'webkit' ? webkit : chromium;
    browser = await engine.launch({headless:true, ...(process.env.CLA_BROWSER_EXECUTABLE ? {executablePath:process.env.CLA_BROWSER_EXECUTABLE} : {})});
    for (const options of [
        {viewport:{width:1100,height:900}},
        {viewport:{width:390,height:844}, isMobile:true, hasTouch:true,
            userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'},
    ]) {
        const page = await browser.newPage(options);
        const errors = [];
        const requests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => requests.push(new URL(request.url()).pathname));
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `
            <div id="character_template" hidden><div class="character_select"><div class="avatar"><img></div></div></div>
            <div id="user_avatar_template" hidden><div class="avatar-container"><div class="avatar"><img></div></div></div>
            <div id="rm_print_characters_block"></div><div id="user_avatar_block"></div>`));
        await page.evaluate(async entry => {
            window.accelerator = await import(entry);
            accelerator.onActivate();
        }, `${pluginRoot}dist/index.js`);
        assert.equal(requests.filter(url => url.includes('/dist/') && url.endsWith('.js')).length, 2);
        assert.equal(requests.some(url => url.includes('deferred-runtime-')), false);
        await page.locator('#cloud-lounge-accelerator-settings .inline-drawer-toggle').waitFor({ state: 'attached' });
        await page.evaluate(async () => {
            const {eventSource} = await import('/script.js');
            const script = document.createElement('script');
            script.id = 'PrivateFixture-js';
            script.type = 'module';
            script.src = '/scripts/extensions/third-party/PrivateFixture/start.js';
            await new Promise((resolve, reject) => {
                script.onload = resolve;
                script.onerror = reject;
                document.body.appendChild(script);
            });
            await eventSource.emit('settings');
        });
        await page.waitForFunction(async () => (await import('/scripts/power-user.js')).power_user.chat_truncation === 5);
        assert.equal(requests.some(url => url.includes('deferred-runtime-')), false);
        assert.equal(await page.evaluate(() => window.settingsSaves || 0), 0);
        await page.evaluate(async () => {
            const {eventSource} = await import('/script.js');
            await eventSource.emit('initialized');
            await eventSource.emit('ready');
        });
        await page.locator('#cloud-lounge-accelerator-settings .cla-body').waitFor({state:'attached'});
        const optional = /(?:regex-ui-adapter|performance-diagnostics|memory-diagnostics|resource-panel|transfer-tools)-/;
        assert.equal(requests.some(url => optional.test(url)), false, 'optional modules stay unloaded after APP_READY');
        await page.locator('#regex_container .inline-drawer-content').evaluate(drawer => { drawer.hidden = false; });
        await page.waitForFunction(() => document.querySelector('.cla-regex-reorder-toggle'));
        assert.equal(requests.filter(url => url.includes('/dist/regex-ui-adapter-')).length, 1);
        assert.equal(requests.some(url => /(?:performance-diagnostics|memory-diagnostics)-/.test(url)), false);
        await page.locator('#cloud-lounge-accelerator-settings .inline-drawer-toggle').click();
        await page.locator('.cla-advanced > summary').filter({ hasText: '高级信息' }).click();
        assert.equal(requests.some(url => /(?:performance-diagnostics|memory-diagnostics)-/.test(url)), false);
        await page.getByRole('button', { name: '记录 30 秒性能数据', exact: true }).click();
        await page.getByRole('button', { name: '结束性能记录', exact: true }).waitFor();
        await page.getByRole('button', { name: '结束性能记录', exact: true }).click();
        assert.equal(requests.filter(url => url.includes('/dist/performance-diagnostics-')).length, 1);
        assert.equal(requests.some(url => url.includes('/dist/memory-diagnostics-')), false);
        await page.evaluate(async () => {
            const {extension_settings} = await import('/scripts/extensions.js');
            for (let i = 0; i < 15; i++) extension_settings['Fixture' + i] = {};
            extension_settings.PrivateConfig = { data: 'PRIVATE-DATA'.repeat(1000) };
            window[Symbol.for('cloudmoon.settings.v1')] = {
                started: 10, enabled: false, async persist(on) { this.enabled = on; },
                reads: [{ at: 11, mode: 'full', base: 'disk', reason: 'no-index', digest: 'PRIVATE-DATA' },
                    { at: 12, mode: 'delta', base: 'disk', match: 'history', write: 'written', wireBytes: 1000, referenceBytes: 2001000 }],
                manifests: { batches: 1, supplied: 51, used: 50, lastUsed: 12, names: ['PrivateFixture'] },
            };
            window.originalContext = SillyTavern.getContext;
            SillyTavern.getContext = () => ({ ...window.originalContext(), getPresetManager: id => id === 'openai' ? {
                getPresetList: () => ({ presets: [{ prompts: ['PRIVATE-TEXT'] }, { prompts: ['test'] }],
                    preset_names: { 'PrivatePreset<img>': 0, 'OtherPreset': 1 } }),
                getSelectedPresetName: () => 'PrivatePreset<img>',
            } : null });
        });
        await page.getByRole('button', { name: '本机启动与体积排行', exact: true }).click();
        const local = page.locator('.cla-startup-details');
        await local.getByText('PrivatePreset<img>', { exact: false }).first().waitFor({ timeout: 5000 });
        const text = await local.innerText();
        assert.match(text, /PrivateFixture/);
        assert.match(text, /PrivateConfig/);
        assert.match(text, /当前选择 PrivatePreset/);
        assert.doesNotMatch(text, /PRIVATE-TEXT|PRIVATE-DATA/);
        assert.equal(await local.locator('img').count(), 0);
        const more = local.getByRole('button', { name: '显示更多' }).first();
        await more.waitFor();
        await page.evaluate(() => {
            navigator.clipboard.writeText = async text => { window.copiedRanking = text; };
        });
        await local.getByRole('button', { name: '复制本机排行', exact: true }).click();
        const ranking = await page.evaluate(() => window.copiedRanking);
        assert.match(ranking, /启动设置 · 酒馆原生读取/);
        assert.match(ranking, /PrivateFixture/);
        assert.match(ranking, /当前选择 PrivatePreset<img>/);
        assert.match(ranking, /PrivateConfig/);
        assert.match(ranking, /Fixture14 · /);
        assert.doesNotMatch(ranking, /显示更多|复制本机排行|PRIVATE-TEXT|PRIVATE-DATA/);
        assert.equal(await local.innerText(), text);
        assert.match(ranking, /云月传输模块启动于 0.01 秒/);
        assert.match(ranking, /实际复用 50 次/);
        assert.match(ranking, /完整下载 · 使用跨次基准 · 服务端没有对应分块索引/);
        assert.match(ranking, /命中历史索引 · 跨次缓存已写入 · 下载正文 1.0 KB · 较上次整包少下载 2.00 MB/);
        assert.doesNotMatch(ranking, /开启跨次增量下载/);
        await local.getByRole('button', { name: '开启跨次增量下载' }).click();
        await local.getByRole('button', { name: '关闭并清除跨次缓存' }).click();
        assert.equal(await page.evaluate(() => window[Symbol.for('cloudmoon.settings.v1')].enabled), false);
        const theme = await page.addStyleTag({ content: `
            .menu_button { width: min-content; display: flex; }
            .cla-panel .cla-advanced { width: 252px; max-width: 100%; }
        ` });
        const wrapped = await page.locator('.cla-startup-more, .cla-advanced-row > span:first-child').evaluateAll(nodes =>
            nodes.filter(node => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return new Set([...range.getClientRects()].map(rect => rect.top)).size > 1;
            }).map(node => node.textContent));
        assert.deepEqual(wrapped, []);
        await more.click();
        await theme.evaluate(node => node.remove());
        await page.evaluate(() => {
            navigator.clipboard.write = async ([item]) => { window.copiedDiagnostics = await (await item.getType('text/plain')).text(); };
        });
        await page.getByRole('button', { name: '复制完整诊断', exact: true }).click();
        await page.waitForFunction(() => Boolean(window.copiedDiagnostics && JSON.parse(window.copiedDiagnostics).memory));
        assert.equal(requests.filter(url => url.includes('/dist/memory-diagnostics-')).length, 1);
        const { copied, stored } = await page.evaluate(() => ({
            copied: window.copiedDiagnostics, stored: localStorage.getItem('cla-startup-diagnostic-v1'),
        }));
        assert.doesNotMatch(copied + stored, /PrivateFixture|PrivateConfig|PrivatePreset|PRIVATE-TEXT|PRIVATE-DATA/);
        const report = JSON.parse(copied);
        assert.equal(report.settingsTiming.decisions[0].reason, 'no-index');
        assert.equal(report.settingsTiming.decisions[1].match, 'history');
        assert.equal(report.settingsTiming.manifests.used, 50);
        assert.ok(report.extensionTiming.rows.some(row => row.loadObserved && row.spanMs >= 70));
        assert.equal(report.settingsFootprint.presets.openai.count, 2);
        await page.getByRole('button', { name: '收起本机排行', exact: true }).click();
        assert.equal(await local.count(), 0);
        await page.evaluate(async () => {
            SillyTavern.getContext = window.originalContext;
            delete window[Symbol.for('cloudmoon.settings.v1')];
            delete (await import('/scripts/extensions.js')).extension_settings.PrivateConfig;
        });
        assert.equal(await page.evaluate(() => window.settingsSaves || 0), 0);
        assert.equal(await page.locator('#cla-transfer-menu').count(),0);
        assert.equal(requests.some(url=>/world-info|preset-manager/.test(url)),false,'transfer repositories stay lazy');
        await page.waitForFunction(()=>window.apiConnections===1);
        const idleScroll = await page.evaluate(async () => {
            const native = await import('/script.js');
            const chat = document.querySelector('#chat');
            chat.style.cssText = 'height:200px;overflow:auto';
            chat.innerHTML = '<div class="mes"><div class="mes_block"><div class="mes_text" style="height:3000px">Existing unchanged message</div></div></div>';
            const bubble = chat.querySelector('.mes_block');
            const height = bubble.getBoundingClientRect().height;
            chat.scrollTop = 600;
            chat.dispatchEvent(new Event('scroll'));
            const during = getComputedStyle(bubble,'::before').backdropFilter;
            const duringHeight = bubble.getBoundingClientRect().height;
            await new Promise(resolve => setTimeout(resolve, 260));
            return {generating:native.isGenerating(), during, after:getComputedStyle(bubble,'::before').backdropFilter,
                height, duringHeight, afterHeight:bubble.getBoundingClientRect().height,
                top:chat.scrollTop,text:bubble.textContent};
        });
        assert.equal(idleScroll.generating,false,'exercise ordinary scrolling without a generation');
        assert.equal(idleScroll.during,'blur(8px)');
        assert.equal(idleScroll.after,'blur(8px)');
        // WebKit can round a 3000px DOMRect to 2999.999755859375 after scrolling.
        for (const height of [idleScroll.duringHeight, idleScroll.afterHeight]) {
            assert.ok(Math.abs(idleScroll.height - height) < 0.001, `message height changed from ${idleScroll.height} to ${height}`);
        }
        assert.equal(idleScroll.top,600,'scrolling preserves the reading position');
        assert.equal(idleScroll.text,'Existing unchanged message');
        const streaming = await page.evaluate(async () => {
            const native = await import('/script.js');
            const processor = native.beginStream();
            window.streamingFixture = processor;
            window.originalProgress = processor.onProgressStreaming;
            let tokens = 0;
            native.eventSource.on('token', () => tokens++);
            await native.eventSource.emit('start');
            for (let i = 0; i < 80; i++) {
                processor.result = 'snapshot-' + i;
                await native.eventSource.emit('token', processor.result);
                await processor.onProgressStreaming(0, processor.result);
                if (i === 20) document.querySelector('#chat .mes_text').dispatchEvent(new WheelEvent('wheel', {bubbles:true,deltaY:-100}));
                await new Promise(resolve => setTimeout(resolve, 4));
            }
            await processor.finalizeIntermediaryMessage(0, 'Complete final text');
            const state = {tokens,renders:processor.renders.length,last:processor.renders.at(-1),message:native.chat[0].mes,
                text:document.querySelector('#chat .mes_text').textContent,hooked:processor.onProgressStreaming!==originalProgress,
                glassDuring:getComputedStyle(document.querySelector('#chat .mes_block'),'::before').backdropFilter};
            processor.running = false;
            await native.eventSource.emit('end');
            state.restored = processor.onProgressStreaming === originalProgress;
            state.glassAfter=getComputedStyle(document.querySelector('#chat .mes_block'),'::before').backdropFilter;
            return state;
        });
        assert.equal(streaming.tokens,80,'all token events still reach other subscribers');
        assert.ok(streaming.renders>1 && streaming.renders<30,'native full-message previews are coalesced');
        assert.equal(streaming.hooked,true,'production runtime hooks the live native binding');
        assert.equal(streaming.restored,true);
        assert.equal(streaming.glassDuring,'blur(8px)');
        assert.equal(streaming.glassAfter,'blur(8px)','glass remains unchanged at generation end');
        assert.deepEqual(streaming.last,{id:0,text:'Complete final text',final:true});
        assert.equal(streaming.message,streaming.text);
        assert.equal(streaming.message,'Complete final text');
        assert.deepEqual(await page.evaluate(async()=>{
            const {power_user}=await import('/scripts/power-user.js');
            return {fps:power_user.streaming_fps,fade:power_user.stream_fade_in,saves:window.settingsSaves||0};
        }),{fps:30,fade:true,saves:0},'render budgets do not mutate or save native preferences');
        if (themeStyles && options.hasTouch) {
            const theme = await page.addStyleTag({content:themeStyles});
            const styledScroll = await page.evaluate(async () => {
                const chat = document.querySelector('#chat');
                let bubble = chat.querySelector('.mes_block');
                const snapshot = () => {
                    const style = getComputedStyle(bubble,'::before'), bounds = bubble.getBoundingClientRect();
                    return {filter:style.backdropFilter,mask:style.maskImage,background:style.backgroundColor,
                        width:bounds.width,height:bounds.height,top:chat.scrollTop,text:bubble.textContent};
                };
                chat.style.setProperty('height','200px','important');
                chat.style.setProperty('overflow','auto','important');
                bubble.querySelector('.mes_text').style.height='3000px';
                chat.scrollTop=600;
                await new Promise(resolve=>setTimeout(resolve,260));
                const before=snapshot();
                chat.dispatchEvent(new Event('scroll'));
                const during=snapshot();
                await new Promise(resolve=>setTimeout(resolve,260));
                const after = snapshot();
                const native = await import('/script.js');
                const processor = native.beginStream();
                bubble = chat.querySelector('.mes_block');
                const text = bubble.querySelector('.mes_text');
                text.style.height = '3000px';
                text.textContent = 'Theme preview';
                chat.scrollTop = 600;
                const beforeGeneration = snapshot();
                await native.eventSource.emit('token', 'Theme preview');
                await processor.onProgressStreaming(0, 'Theme preview');
                const duringGeneration = snapshot();
                text.dispatchEvent(new WheelEvent('wheel', {bubbles:true,deltaY:-100}));
                chat.dispatchEvent(new Event('scroll'));
                const scrollingGeneration = snapshot();
                await processor.finalizeIntermediaryMessage(0, 'Theme preview');
                processor.running = false;
                await native.eventSource.emit('end');
                return {before,during,after,beforeGeneration,duringGeneration,scrollingGeneration,afterGeneration:snapshot()};
            });
            assert.match(styledScroll.before.filter,/blur\(/,'exercise actual theme glass, including its stronger selectors');
            assert.deepEqual(styledScroll.during,styledScroll.before,'glass, mask, fill, geometry, text and reading position stay unchanged during scrolling');
            assert.deepEqual(styledScroll.after,styledScroll.before,'every sampled theme property stays unchanged after scrolling');
            assert.deepEqual(styledScroll.duringGeneration,styledScroll.beforeGeneration,'actual theme glass stays unchanged during streaming');
            assert.deepEqual(styledScroll.scrollingGeneration,styledScroll.beforeGeneration,'actual theme glass stays unchanged when scrolling during streaming');
            assert.deepEqual(styledScroll.afterGeneration,styledScroll.beforeGeneration,'actual theme glass stays unchanged at generation end');
            await theme.evaluate(element=>element.remove());
        }
        assert.equal(await page.locator('.cla-regex-organizer-toggle').count(),0);
        await page.locator('[data-cla-regex-create-scope="GLOBAL"]').click();
        await page.locator('.cla-regex-rename-form:not([hidden]) input').fill('发布包分组');
        await page.locator('.cla-regex-rename-form:not([hidden]) input').press('Enter');
        assert.deepEqual(await page.evaluate(async()=>{
            const {extension_settings}=await import('/scripts/extensions.js');
            return {groups:extension_settings.cloud_lounge_accelerator_regex_collections?.['["GLOBAL"]']?.groups,
                saves:window.settingsSaves||0};
        }),{groups:['发布包分组'],saves:2},'custom group catalog uses the live native settings object and save callback');
        await page.evaluate(() => {
            window.fixtureScripts = [{id:'bundle-numbered',scriptName:'00b | iMessage | 会话视角'}];
            const row = document.createElement('div');
            row.id = 'bundle-numbered';
            row.className = 'regex-script-label';
            row.innerHTML = '<input class="regex_bulk_checkbox" type="checkbox"><span class="regex_script_name">00b | iMessage | 会话视角</span>';
            document.querySelector('#saved_regex_scripts').append(row);
        });
        await page.waitForFunction(() => document.getElementById('bundle-numbered').dataset.claRegexCollection === 'iMessage');
        assert.equal(await page.locator('[data-cla-regex-create-scope]').count(), 3);
        await page.locator('[data-cla-regex-create-scope="GLOBAL"]').click();
        assert.equal(await page.locator('#saved_regex_scripts [data-cla-regex-fold="新分组"] .cla-regex-rename-form').isVisible(), true);
        await page.locator('#saved_regex_scripts [data-cla-regex-fold="新分组"] input').press('Escape');
        assert.deepEqual(await page.evaluate(async () => {
            const {extension_settings} = await import('/scripts/extensions.js');
            return {groups:extension_settings.cloud_lounge_accelerator_regex_collections?.['["GLOBAL"]']?.groups,
                saves:window.settingsSaves||0};
        }), {groups:['发布包分组','新分组'],saves:3}, 'quick empty groups persist through the published runtime');
        await page.evaluate(() => {
            fixtureScripts.push({id:'bundle-numbered-2',scriptName:'01 | iMessage | 正文'});
            const row=document.createElement('div');row.id='bundle-numbered-2';row.className='regex-script-label';
            row.innerHTML='<input class="regex_bulk_checkbox" type="checkbox"><span class="regex_script_name">01 | iMessage | 正文</span>';
            document.querySelector('#saved_regex_scripts').append(row);
        });
        await page.waitForFunction(()=>document.querySelector('#bundle-numbered-2 .cla-regex-group-handle'));
        await page.locator('#saved_regex_scripts [data-cla-regex-fold="iMessage"] .cla-regex-collection-toggle').click();
        const handle=page.locator('#bundle-numbered-2 .cla-regex-group-handle');
        assert.equal(await handle.textContent(),'⠿','published rules expose one unified grip');
        await handle.scrollIntoViewIfNeeded();
        const grip=await handle.boundingBox();
        await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
        await page.mouse.down();await page.mouse.move(grip.x+grip.width/2+10,grip.y+grip.height/2);
        await page.locator('.cla-regex-drop-tray').waitFor();
        const target=await page.locator('#bundle-numbered').boundingBox();
        await page.mouse.move(target.x+target.width/2,target.y+target.height/4);await page.mouse.up();
        await page.waitForFunction(()=>window.ruleOrderWrites===1);
        assert.deepEqual(await page.evaluate(()=>fixtureScripts.map(script=>script.id)),['bundle-numbered-2','bundle-numbered']);
        assert.equal(await page.locator('.cla-regex-reorder-toggle').textContent(),'查看原始顺序','sorting remains in collection view');
        await page.evaluate(() => {
            const root = document.createElement('div');
            root.className = 'secretKeyManager';
            root.innerHTML = '<div class="secretKeyManagerHeader"><div class="secretKeyManagerInfo"><code>api_key_custom</code></div></div><div class="secretKeyManagerList"><div class="secretKeyManagerItem"><div class="secretKeyManagerItemInfo">测试密钥</div><button data-action="delete-secret" data-id="bundle-key">删除</button></div></div>';
            document.body.append(root);
        });
        await page.locator('[data-cla-secret-action="toggle"]').waitFor();
        await page.locator('[data-cla-secret-action="toggle"]').click();
        await page.locator('[data-cla-secret-select]').check();
        assert.match(await page.locator('[data-cla-secret-action="delete"]').textContent(), /1/);
        await page.getByRole('tab',{name:'小功能',exact:true}).click();
        const mini=page.locator('[data-cla-page="mini-features"]');
        assert.equal(await mini.locator('[data-cla-setting="autoConnect"]').isChecked(), true);
        assert.deepEqual(await mini.locator('input[type="checkbox"]:not(:checked)').evaluateAll(inputs => inputs.map(input => input.dataset.claSetting)),
            ['emptyReplyRetry', 'chatGuard', 'exportOptimization', 'generationNotification', 'generationSound']);
        await mini.locator('[data-cla-feature="emptyReplyRetry"] button').click();
        await page.locator('.cla-empty-retry-popup [data-cla-setting="emptyReplyRetryCount"]').fill('25');
        await page.locator('.cla-empty-retry-popup [data-cla-setting="emptyReplyRetryCount"]').evaluate(input=>input.dispatchEvent(new Event('change',{bubbles:true})));
        await page.locator('.cla-empty-retry-popup [data-cla-setting="retryTail"]').fill('[截断]');
        await page.locator('.cla-empty-retry-popup [data-cla-setting="retryTail"]').evaluate(input=>input.dispatchEvent(new Event('change',{bubbles:true})));
        await page.waitForFunction(async()=>{const {extension_settings}=await import('/scripts/extensions.js');return extension_settings.cloud_lounge_accelerator.emptyReplyRetryCount===25&&extension_settings.cloud_lounge_accelerator.retryTail==='[截断]'});
        await page.evaluate(()=>document.querySelector('.cla-empty-retry-popup').closeFixture());
        await page.evaluate(() => {
            const container = document.createElement('div');
            container.id = 'toast-container';
            container.style.cssText = 'position:fixed;top:20px;left:10px;width:280px;z-index:999999;background:teal;color:white';
            document.body.append(container);
            window.toastr = {
                info(text, title) {
                    const node = document.createElement('div');
                    node.innerHTML = '<div class="toast-title"></div>';
                    node.firstChild.textContent = title;
                    node.append(text);
                    container.append(node);
                    return [node];
                },
                clear(toast) { toast[0].remove(); },
            };
        });
        const retryToggle = mini.locator('[data-cla-setting="emptyReplyRetry"]');
        await retryToggle.check();
        await page.waitForFunction(() => !document.querySelector('[data-cla-setting="emptyReplyRetry"]').disabled);
        await page.evaluate(async () => {
            const native = await import('/script.js');
            native.chat.push({ is_user: true, mes: 'test' });
            await native.eventSource.emit('start', 'normal', {}, false);
            await native.eventSource.emit('end');
        });
        const cancelRetry = page.locator('#toast-container').getByRole('button', { name: '取消', exact: true });
        if (options.hasTouch) await cancelRetry.tap();
        else await cancelRetry.click();
        assert.match(await page.locator('#toast-container').textContent(), /已取消本轮自动重试/);
        assert.equal(await retryToggle.isChecked(), true);
        await retryToggle.uncheck();
        await page.evaluate(async () => {
            (await import('/script.js')).chat.pop();
            document.querySelector('#toast-container').remove();
            delete window.toastr;
        });
        await page.screenshot({ path: join(tmpdir(), 'cla-mini-features-' + (options.isMobile ? 'touch' : 'desktop') + '.png') });
        await mini.locator('summary').filter({ has: page.getByText('条目转移', { exact: true }) }).click();
        await mini.locator('[data-cla-setting="transferWandShortcut"]').check();
        await page.locator('#cla-transfer-menu').waitFor();
        await mini.locator('[data-cla-setting="transferTools"]').uncheck();
        await page.waitForFunction(()=>!document.querySelector('#cla-transfer-menu'));
        assert.ok(await page.locator('.cla-regex-group-handle').count()>0,'turning transfer off leaves regex classification on');
        await mini.locator('[data-cla-setting="transferTools"]').check();await page.locator('#cla-transfer-menu').waitFor();
        await mini.locator('[data-cla-setting="regexCollections"]').uncheck();
        await page.waitForFunction(()=>!document.querySelector('[data-cla-regex-fold]'));
        assert.equal(await page.locator('.cla-regex-group-handle').count(),0);
        assert.equal(await page.locator('#cla-transfer-menu').count(),1);
        await mini.locator('[data-cla-setting="regexCollections"]').check();
        await page.waitForFunction(()=>document.querySelector('[data-cla-regex-fold]'));
        await page.getByRole('tab',{name:'常用',exact:true}).click();
        await checkRendering(page, requests);
        await checkStreamingBudget(page, requests.find(url => url.includes('/dist/chat-rendering-')));
        await page.evaluate(async()=>{
            const native=await import('/script.js');
            window.streamingFixture=native.beginStream();window.originalProgress=streamingFixture.onProgressStreaming;
            await native.eventSource.emit('token','pending');
        });
        await page.getByRole('tab',{name:'小功能',exact:true}).click();
        await page.evaluate(async()=>{
            const native=await import('/script.js');
            native.chat.splice(0,native.chat.length,{mes:'raw chat',swipes:['raw chat','candidate'],extra:{reasoning:'raw reasoning'}});
            window.guardNotices=[];
            window.toastr={error:(...args)=>guardNotices.push(['error',...args]),warning:(...args)=>guardNotices.push(['warning',...args]),info:(...args)=>guardNotices.push(['info',...args]),success:(...args)=>guardNotices.push(['success',...args])};
            window.fixtureNativeFetch=window.fetch;
            window.fetch=async(input,init)=>String(input).includes('/api/chats/get')
                ? new Response(JSON.stringify([{chat_metadata:native.chat_metadata},...native.chat]),{status:200,headers:{'Content-Type':'application/json'}})
                : window.fixtureNativeFetch(input,init);
        });
        await page.getByRole('tab',{name:'常用',exact:true}).click();
        assert.equal(await page.locator('[data-cla-setting="follow"]').isChecked(), true, 'independent follow is enabled by default');
        await page.getByRole('tab',{name:'小功能',exact:true}).click();
        await mini.locator('[data-cla-setting="chatGuard"]').check();
        assert.equal(await page.evaluate(async()=>{const native=await import('/script.js');return native.getContext===undefined&&typeof SillyTavern.getContext==='function'}), true,
            'SillyTavern 1.19.1 exposes getContext through the global API, not script.js exports');
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(()=>new Promise((resolve,reject)=>{
            const request=indexedDB.open('cloudmoon-chat-guard',1);
            request.onsuccess=()=>{const db=request.result;const read=db.transaction('snapshots').objectStore('snapshots').getAll();read.onsuccess=()=>{resolve(read.result.length>0);db.close()};read.onerror=()=>reject(read.error)};
            request.onerror=()=>reject(request.error);
        })), true, 'enabling ChatGuard writes the initial raw snapshot');
        await page.evaluate(async()=>{
            const native=await import('/script.js');
            native.chat.push({mes:'last hidden message',extra:{reasoning:'hidden raw'}});
            await native.eventSource.emit('received',1,'normal');
            Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.waitForFunction(()=>new Promise((resolve,reject)=>{
            const request=indexedDB.open('cloudmoon-chat-guard',1);request.onsuccess=()=>{const db=request.result;const read=db.transaction('snapshots').objectStore('snapshots').getAll();read.onsuccess=()=>{const records=read.result.sort((a,b)=>(b.sequence??b.createdAt)-(a.sequence??a.createdAt));resolve(records[0]?.length===2&&records[0]?.reason==='hidden');db.close()};read.onerror=()=>reject(read.error)};request.onerror=()=>reject(request.error);
        }), undefined, {polling:100});
        await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'))});
        await mini.locator('[data-cla-feature="chatGuard"] button').click();
        await page.locator('.cla-chat-guard-popup .cla-chat-guard-record').first().waitFor();
        await page.locator('.cla-chat-guard-popup').getByRole('button', { name: '检查当前聊天保存状态' }).click();
        await page.waitForFunction(()=>document.querySelector('.cla-chat-guard-storage')?.textContent.includes('已确认保存'));
        await page.locator('.cla-chat-guard-record button').filter({hasText:'预览'}).first().click();
        await page.waitForFunction(()=>document.querySelector('.cla-chat-guard-preview')?.textContent.includes('raw reasoning'));
        await page.evaluate(()=>document.querySelector('.cla-chat-guard-popup').closeFixture());
        await mini.locator('[data-cla-setting="chatGuard"]').uncheck();
        await mini.locator('[data-cla-setting="chatGuard"]').check();
        await page.waitForTimeout(500);
        await mini.locator('[data-cla-feature="chatGuard"] button').click();
        await page.locator('.cla-chat-guard-popup .cla-chat-guard-record').first().waitFor();
        await page.evaluate(() => accelerator.onDisable());
        assert.equal(await page.locator('.cla-chat-guard-popup').count(), 0, 'disable closes the active recovery popup');
        assert.equal(await page.locator('[data-cla-avatar-hints]').count(), 0);
        assert.equal(await page.locator('#user_avatar_block img').getAttribute('loading'), 'eager');
        assert.equal(await page.locator('#user_avatar_block img').getAttribute('decoding'), 'sync');
        assert.equal(await page.locator('#user_avatar_block img').getAttribute('fetchpriority'), 'high');
        assert.equal(await page.locator('#character_template img').getAttribute('loading'), null);
        assert.equal(await page.evaluate(()=>streamingFixture.onProgressStreaming===originalProgress),true,'disable during generation restores the native method');
        assert.equal(await page.locator('#cloud-lounge-accelerator-settings').count(), 0);
        assert.equal(await page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.chat_truncation), 100);
        assert.equal(await page.locator('.cla-regex-organizer-toggle').count(), 0);
        assert.equal(await page.locator('[data-cla-regex-scope-actions]').count(), 0);
        assert.equal(await page.locator('.cla-secret-batch-toolbar, .cla-secret-batch-choice').count(), 0);
        assert.equal(await page.locator('.cla-secret-batch-mode').count(), 0);
        assert.equal(await page.locator('#cla-transfer-menu').count(), 0);
        assert.equal(await page.evaluate(()=>new Promise((resolve,reject)=>{
            const request=indexedDB.open('cloudmoon-chat-guard',1);request.onsuccess=()=>{const db=request.result;const read=db.transaction('snapshots').objectStore('snapshots').getAll();read.onsuccess=()=>{resolve(read.result.length>0);db.close()};read.onerror=()=>reject(read.error)};request.onerror=()=>reject(request.error);
        })), true, 'disabling ChatGuard preserves recovery data');
        assert.deepEqual(errors, []);
        await page.close();
    }
    deferredDelay = 300;
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const requested = page.waitForRequest(request => request.url().includes('/dist/deferred-runtime-'));
    await page.evaluate(async entry => {
        window.accelerator = await import(entry);
        accelerator.onActivate();
        const {eventSource} = await import('/script.js');
        await eventSource.emit('settings');
        await eventSource.emit('ready');
    }, `${pluginRoot}dist/index.js`);
    await requested;
    await page.evaluate(() => accelerator.onDisable());
    await page.waitForTimeout(450);
    assert.equal(await page.locator('#cloud-lounge-accelerator-settings').count(), 0);
    assert.deepEqual(errors, []);
    await checkRestarts(page);
    assert.deepEqual(errors, []);
    console.log('PASS production bundle on desktop/mobile: avatar requests and priority, bounded rendering and streaming callbacks, history pagination, edit/resize/font remeasurement, rendering cleanup, unified grip and native order saving in collection view, recognition, empty groups, startup budget, scroll/stream glass preservation, streaming/finalization, disable and delayed startup');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}


async function checkRestarts(page) {
    // This isolated page has just cancelled a deferred import. Probe only
    // resources installed during the following full activation cycles.
    await page.evaluate(async () => {
        const observed = new Set();
        for (const key of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
            const Native = window[key];
            window[key] = class extends Native {
                observe(...args) { super.observe(...args); observed.add(this); }
                disconnect() { super.disconnect(); observed.delete(this); }
            };
        }
        const { listenerCount } = await import('/script.js');
        window.resources = () => ({ listeners: listenerCount(), observers: observed.size,
            panels: document.querySelectorAll('#cloud-lounge-accelerator-settings').length });
    });
    const cdp = page.context().browser().browserType().name() === 'chromium'
        ? await page.context().newCDPSession(page) : null;
    const samples = [];
    const cycles = Number(process.env.CLA_RESTART_CYCLES) || 10;
    for (let cycle = 1; cycle <= cycles; cycle++) {
        await page.evaluate(async () => {
            await accelerator.onActivate();
            await accelerator.onActivate();
            accelerator.onUpdate();
        });
        const panel = page.locator('#cloud-lounge-accelerator-settings');
        await panel.waitFor({ state: 'attached' });
        assert.equal(await panel.count(), 1);
        await page.evaluate(() => Promise.all([accelerator.onDisable(), accelerator.onDisable()]));
        assert.deepEqual(await page.evaluate(() => resources()), { listeners: 0, observers: 0, panels: 0 });
        if (cdp && ([1, 5].includes(cycle) || cycle % 10 === 0)) {
            await cdp.send('HeapProfiler.collectGarbage');
            const { usedSize } = await cdp.send('Runtime.getHeapUsage');
            const { jsEventListeners, nodes } = await cdp.send('Memory.getDOMCounters');
            samples.push({ cycle, usedSize, jsEventListeners, nodes });
        }
    }
    await cdp?.detach();
    console.log('PASS', cycles, 'activation/update/disable cycles', JSON.stringify(samples));
}
