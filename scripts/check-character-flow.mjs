// Local synthetic fixture; never imported by the extension or connected to user data.
// Reuses an existing Playwright installation. See the 2.3.10 maintenance record.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
assert.ok(process.env.CLA_SILLYTAVERN_SCRIPT, 'Provide a verified official public/script.js');
const nativeSource = await readFile(process.env.CLA_SILLYTAVERN_SCRIPT, 'utf8');
const emitterSource = await readFile(process.env.CLA_SILLYTAVERN_EVENTEMITTER || path.join(path.dirname(process.env.CLA_SILLYTAVERN_SCRIPT), 'lib/eventemitter.js'), 'utf8');
const extract = signature => {
    const start = nativeSource.indexOf(signature);
    assert.ok(start >= 0, `Missing native ${signature}`);
    const end = nativeSource.indexOf('\n}', start);
    assert.ok(end >= 0);
    return nativeSource.slice(start, end + 2).replace(/^export /, '');
};
const native = ['export async function selectCharacterById(', 'export function select_selected_character(', 'async function getChatResult('].map(extract).join('\n');
const baseline = process.env.CLA_BASELINE_RESOURCE_NATIVE && await readFile(process.env.CLA_BASELINE_RESOURCE_NATIVE, 'utf8');
const server = createServer(async (req, res) => {
    try {
        res.setHeader('Content-Type', 'text/javascript');
        if (req.url === '/native-eventemitter.js') return res.end(emitterSource);
        if (req.url === '/baseline.js' && baseline) return res.end(baseline);
        const file = path.resolve(root, '.' + req.url.split('?')[0]);
        if (!file.startsWith(root + path.sep)) throw new Error('outside fixture');
        res.end(await readFile(file));
    } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const results = [];
let browser;
try {
    const engine = process.env.CLA_BROWSER_ENGINE === 'webkit' ? webkit : chromium;
    browser = await engine.launch({ ...(process.env.CLA_BROWSER_EXECUTABLE ? { executablePath: process.env.CLA_BROWSER_EXECUTABLE } : {}) });
    for (const mobile of [false, true]) {
        const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: mobile, hasTouch: mobile });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/settings.js`);
        const result = await page.evaluate(async ({ native, baseline, mobile }) => {
            const { PerformanceDiagnostics } = await import('/modules/performance-diagnostics.js');
            const { EventEmitter } = await import('/native-eventemitter.js');
            const modules = [['after', await import('/modules/resource-native.js')]];
            if (baseline) modules.unshift(['before', await import('/baseline.js')]);
            const check = (value, message) => { if (!value) throw new Error(message); };
            document.body.innerHTML = '<textarea id="description_textarea"></textarea><textarea id="character_json_data"></textarea><input id="avatar_url_pole"><input id="character_import_file" type="file"><div id="rm_print_characters_block"><div class="character_select"></div></div>';
            const runs = [];
            for (const [version, module] of modules) for (const alreadySelected of [true, false]) {
                const eventSource = new EventEmitter();
                // Only surrounding dependencies are stubbed. All three native
                // functions above execute unchanged, including their event sites.
                const createApi = new Function('eventSource', `
                    const event_types = { CHARACTER_EDITOR_OPENED: 'editor', CHAT_CHANGED: 'changed', CHAT_LOADED: 'loaded', CHARACTER_PAGE_LOADED: 'page' };
                    const characters = [{ avatar: 'fixture.png', name: 'Fixture', description: 'x'.repeat(262144), json_data: 'y'.repeat(262144), data: {} }];
                    let this_chid, selected_group = null, is_group_generating = false, is_send_press = false, isChatSaving = false;
                    let selected_button, this_edit_mes_id, chat_metadata, name2;
                    const chat = [{ mes: 'existing' }, { mes: 'second' }];
                    const counts = { fieldWrites: 0, saves: 0, chatLoads: 0 };
                    const $ = selector => { const api = new Proxy({}, { get(_target, key) {
                        if (key === 'val') return value => {
                            const element = document.querySelector(selector);
                            if (element && value !== undefined) { element.value = value; if (selector === '#character_json_data') counts.fieldWrites++; }
                            return api;
                        };
                        return () => api;
                    } }); return api; };
                    const noop = () => {};
                    const select_rm_create = noop, setMenuType = noop, updateFavButtonState = noop, setWorldInfoButtonClass = noop, checkEmbeddedWorld = noop;
                    const cancelTtsPlay = noop, setCharacterName = noop, clearChat = async () => {}, unshallowCharacter = async () => {};
                    const resetSelectedGroup = () => { selected_group = null; }, setCharacterId = id => { this_chid = id; };
                    const loadItemizedPrompts = async () => {}, printMessages = async () => {}, getCurrentChatId = () => 'fixture-chat';
                    // Older hosts empty the previous chat before loading the selected one.
                    const getChat = async () => {
                        counts.chatLoads++;
                        if (!chat.length) chat.push({ mes: 'existing' }, { mes: 'second' });
                        await getChatResult();
                    };
                    const saveSettingsDebounced = () => { counts.saves++; };
                    const formatCreatorNotes = () => '', timestampToMoment = () => ({ toISOString: () => '' });
                    const getThumbnailUrl = () => '', default_avatar = '', depth_prompt_depth_default = 4, depth_prompt_role_default = 'system', talkativeness_default = 0.5;
                    const isExternalMediaAllowed = () => false, getCharacterSource = () => '';
                    ${native}
                    return { characters, eventSource, event_types, counts, selectCharacterById, select_selected_character,
                        get this_chid() { return this_chid; }, set this_chid(value) { this_chid = value; } };
                `);
                const api = createApi(eventSource);
                api.this_chid = alreadySelected ? 0 : undefined;
                let editorEvents = 0;
                let listenerDone;
                const otherExtension = () => {
                    editorEvents++;
                    return listenerDone = new Promise(resolve => setTimeout(resolve, 1));
                };
                eventSource.on('editor', otherExtension);
                const diagnostics = new PerformanceDiagnostics(window, { eventSource, eventTypes: api.event_types });
                const listenerCount = () => Object.values(eventSource.events).reduce((sum, callbacks) => sum + callbacks.length, 0);
                for (let cycle = 0; cycle < 20; cycle++) {
                    diagnostics.start();
                    const file = new File(['{}'], 'PRIVATE-FILE.json', { type: 'application/json' });
                    const transfer = new DataTransfer(); transfer.items.add(file);
                    const input = document.getElementById('character_import_file'); input.files = transfer.files;
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    document.querySelector('.character_select').click();
                    const perform = await module.prepareNativeEdit({ kind: 'character', name: 'fixture.png' }, { scriptApi: api, checkIdle() {} });
                    await perform();
                    // Native editor dispatch is asynchronous and not awaited by the host.
                    await listenerDone;
                    await eventSource.emit('page');
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    const report = diagnostics.stop();
                    check(report.characterOperations.some(item => item.stage === 'import-files-selected' && item.formats.json === 1), 'missing bounded file selection');
                    check(report.characterOperations.some(item => item.stage === 'editor-opened'), 'missing native editor boundary');
                    check(report.interactions.some(item => item.operation === 'character-list-dom-ready'), 'missing frame sample');
                    check(!JSON.stringify(report).includes('PRIVATE-FILE'), 'filename leaked');
                    check(listenerCount() === 1 && !diagnostics.active, 'capture or temporary editor listener retained');
                    input.value = '';
                }
                check(api.counts.fieldWrites === (version === 'after' ? 20 : 40), 'unexpected native editor work');
                check(document.getElementById('character_json_data').value === api.characters[0].json_data, 'large native field changed');
                check(document.getElementById('avatar_url_pole').value === 'fixture.png', 'wrong native character selected');
                runs.push({ version, initiallySelected: alreadySelected, cycles: 20, editorEvents, ...api.counts, remainingExtensionListeners: listenerCount() });
                eventSource.removeListener('editor', otherExtension);
            }
            return { mobileViewport: mobile, runs };
        }, { native, baseline: Boolean(baseline), mobile });
        results.push(result);
        await context.close();
    }
    const report = {
        scope: 'synthetic DOM, unchanged official native functions and asynchronous EventEmitter with surrounding dependencies stubbed; no real imports, network or cloud session',
        nativeScriptSha256: createHash('sha256').update(nativeSource).digest('hex'),
        nativeEmitterSha256: createHash('sha256').update(emitterSource).digest('hex'),
        engine: process.env.CLA_BROWSER_ENGINE || 'chromium', browserVersion: browser.version(), results,
    };
    if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
