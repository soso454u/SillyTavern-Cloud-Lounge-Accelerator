// Explicit local fixture only; never imported by the extension.
// NODE_PATH=/path/to/existing/node_modules CLA_BROWSER_EXECUTABLE=/path/to/chrome
// node scripts/check-global-lifecycle.mjs [source-root] [output.json]
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)));
const optimized = await readFile(path.join(root, 'modules/mini-feature-regions.js')).then(() => true, () => false);
let nativePreset = null;
if (process.env.CLA_SILLYTAVERN_OPENAI) {
    const source = await readFile(process.env.CLA_SILLYTAVERN_OPENAI, 'utf8');
    const start = source.indexOf('function onSettingsPresetChange()');
    const mapStart = source.indexOf('export const settingsToUpdate =');
    assert.ok(start >= 0 && mapStart >= 0);
    nativePreset = {
        handler: source.slice(start, source.indexOf('\n/**', start)),
        mapping: source.slice(mapStart, source.indexOf('\n};', mapStart) + 3).replace('export ', ''),
    };
}
const server = createServer(async (req, res) => {
    try {
        const file = path.resolve(root, '.' + req.url.split('?')[0]);
        if (!file.startsWith(root + path.sep)) throw new Error('outside fixture');
        res.setHeader('Content-Type', 'text/javascript');
        res.end(await readFile(file));
    } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({ executablePath: process.env.CLA_BROWSER_EXECUTABLE });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/settings.js`);
    const result = await page.evaluate(async ({ optimized, nativePreset }) => {
        document.body.innerHTML = '<div id="work"></div><div id="shadow_select_chat_popup" style="display:none"><div id="select_chat_popup"><div id="select_chat_div"></div></div></div>';
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const { InteractionRecoveryGuard } = await import('/modules/interaction-recovery-guard.js');
        const guard = new InteractionRecoveryGuard();
        let bodyCallbacks = 0;
        const original = guard.onBodyMutations;
        guard.onBodyMutations = records => { bodyCallbacks++; original(records); };
        guard.start();
        const work = document.getElementById('work');
        for (let index = 0; index < 500; index++) { work.replaceChildren(document.createElement('span')); await Promise.resolve(); }
        guard.stop();

        const { FrameScheduler } = await import('/utils/scheduler.js');
        let hidden = true;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        const scheduler = new FrameScheduler();
        let hiddenTasks = 0;
        const tasks = Array.from({ length: 50 }, () => scheduler.schedule(() => { hiddenTasks++; }, { priority: 3 }));
        await wait(80);
        const backgroundTasksWhileHidden = hiddenTasks;
        hidden = false; document.dispatchEvent(new Event('visibilitychange'));
        await Promise.all(tasks);
        scheduler.destroy();

        const { MiniFeatures } = await import('/modules/mini-features.js');
        const regions = optimized ? new (await import('/modules/mini-feature-regions.js')).MiniFeatureRegions() : null;
        const { ChatHistoryBatchActions } = await import('/modules/chat-history-batch.js');
        const { SecretKeyBatchActions } = await import('/modules/secret-key-batch.js');
        const handlers = new Map();
        const scriptApi = { event_types: { CHAT_CHANGED: 'chat' }, eventSource: {
            on(name, callback) { handlers.set(callback, name); }, removeListener(name, callback) { handlers.delete(callback); },
        } };
        let historyImports = 0, secretImports = 0;
        const features = new MiniFeatures({ regions, regexUiAdapter: { setCollectionsEnabled() {}, start() {}, stop() {} }, factories: {
            chatHistoryBatch: async () => { historyImports++; return new ChatHistoryBatchActions({ scriptApi, loadApis: async () => [{}, {}] }); },
            secretKeyBatch: async () => { secretImports++; return new SecretKeyBatchActions({ loadApis: async () => [{ deleteSecret() {}, SECRET_KEYS: {}, secret_state: {} }, { Popup: { show: { confirm() {} } } }] }); },
        } });
        // Before async factories were supported they were synchronous factories.
        if (!optimized) {
            features.factories.chatHistoryBatch = () => { historyImports++; return new ChatHistoryBatchActions({ scriptApi, loadApis: async () => [{}, {}] }); };
            features.factories.secretKeyBatch = () => { secretImports++; return new SecretKeyBatchActions({ loadApis: async () => [{ deleteSecret() {}, SECRET_KEYS: {}, secret_state: {} }, { Popup: { show: { confirm() {} } } }] }); };
        }
        await features.apply({});
        const unopenedImports = historyImports + secretImports;
        const samples = [];
        for (let index = 1; index <= 20; index++) {
            document.getElementById('shadow_select_chat_popup').style.display = 'block';
            const dialog = document.createElement('dialog'); dialog.className = 'popup'; dialog.innerHTML = '<div class="secretKeyManager"></div>';
            document.body.append(dialog); dialog.showModal();
            await wait(15); await features.queue;
            check(features.modules.chatHistoryBatch?.started && features.modules.secretKeyBatch?.started, 'opened region did not start');
            document.getElementById('shadow_select_chat_popup').style.display = 'none'; dialog.remove();
            await wait(15); await features.queue;
            if ([1, 10, 20].includes(index)) samples.push({ cycle: index, chatListeners: handlers.size,
                historyStarted: features.modules.chatHistoryBatch.started, secretStarted: features.modules.secretKeyBatch.started,
                historyRoot: Boolean(features.modules.chatHistoryBatch.root), secretRoot: Boolean(features.modules.secretKeyBatch.root),
                toolObservers: [features.modules.chatHistoryBatch.observer, features.modules.secretKeyBatch.observer, features.modules.secretKeyBatch.rootObserver].filter(Boolean).length,
                toolTimers: [features.modules.chatHistoryBatch.timer, features.modules.secretKeyBatch.timer].filter(value => value != null).length });
        }
        if (optimized) {
            const shadow = document.getElementById('shadow_select_chat_popup');
            shadow.style.display = 'block'; await wait(15); await features.queue;
            const wrapper = document.createElement('section'); document.body.append(wrapper); wrapper.append(shadow);
            await wait(15); wrapper.remove(); await wait(15); await features.queue;
            check(!features.modules.chatHistoryBatch.started && !features.modules.chatHistoryBatch.root, 'removing a region ancestor retained its tool');
        }
        const historyInstance = features.modules.chatHistoryBatch, secretInstance = features.modules.secretKeyBatch;
        features.stop(); features.stop();
        const stopped = { chatListeners: handlers.size, historyRoot: Boolean(historyInstance.root), secretRoot: Boolean(secretInstance.root),
            regionObserver: Boolean(regions?.observer), regionListener: Boolean(regions?.started) };
        const connection = {};
        if (optimized) {
            const { PresetConnectionSeparation, ModelListPreview } = await import('/modules/connection-tools.js');
            const checkbox = document.createElement('input'); checkbox.id = 'bind_preset_to_connection'; checkbox.type = 'checkbox'; document.body.append(checkbox);
            const settings = { bind_preset_to_connection: true, chat_completion_source: 'custom', custom_url: 'https://fixture.invalid/v1', custom_include_headers: '', custom_model: 'model-a' };
            checkbox.checked = true;
            checkbox.addEventListener('input', () => { settings.bind_preset_to_connection = checkbox.checked; });
            const separation = new PresetConnectionSeparation({ loadApi: async () => ({ oai_settings: settings }) });
            await separation.start(); check(settings.bind_preset_to_connection === false, 'native preference not separated');
            if (nativePreset) {
                const incoming = { chat_completion_source: 'openai', custom_url: 'https://preset.invalid', custom_model: 'preset-model', temperature: 0.8 };
                const stored = JSON.stringify(incoming);
                let reconnects = 0;
                const $ = selector => ({ find() { return this; }, text() { return 'Next'; }, val() { return this; }, prop() { return this; },
                    empty() { throw new Error('unbound native preset cleared the model list'); },
                    trigger(type) { if (selector === '#chat_completion_source' && type === 'change') reconnects++; return this; } });
                const nativeSwitch = new Function('oai_settings', 'openai_settings', 'openai_setting_names', '$', 'eventSource', 'event_types', 'migrateChatCompletionSettings', 'saveOpenAIPreset', 'saveSettingsDebounced',
                    nativePreset.mapping + '\nlet presetApplicationPromise;\n' + nativePreset.handler + '\nreturn async()=>{onSettingsPresetChange();await presetApplicationPromise;await Promise.resolve()};')(
                    settings, [incoming], { Next: 0 }, $, { emit: async () => {} }, {}, () => {}, () => {}, () => {});
                await nativeSwitch();
                check(settings.custom_url === 'https://fixture.invalid/v1' && settings.custom_model === 'model-a' && settings.chat_completion_source === 'custom', 'native preset changed the connection');
                check(settings.temp_openai === 0.8 && reconnects === 0 && JSON.stringify(incoming) === stored, 'native sampling/preset/reconnect regression');
                connection.nativePresetHandler = 'passed with official settingsToUpdate mapping';
            }
            separation.stop(); check(settings.bind_preset_to_connection === true, 'native preference not restored');
            const select = document.createElement('select'); select.id = 'model_custom_select'; select.append(new Option('model-a', 'model-a'));
            const button = document.createElement('button'); button.id = 'api_button_openai'; document.body.append(select, button);
            const secrets = { resolveSecretKey: () => 'custom', secret_state: { custom: [{ id: 'a', active: true }] } };
            const preview = new ModelListPreview({ loadApi: async () => [{ oai_settings: settings }, secrets] });
            await preview.start(); check(preview.cache.size === 1, 'initial native list was not cached');
            // Deterministic native response stages; prevent the fixture's own
            // mutations from racing the explicitly awaited observer callback.
            preview.observer.disconnect();
            select.replaceChildren(); button.disabled = true;
            const begin = performance.now(); await preview.update(true);
            connection.cachedDisplayMs = performance.now() - begin;
            check(select.options[0]?.value === 'model-a' && preview.note.textContent.includes('最近'), 'same-key preview missing/unlabelled');
            secrets.secret_state.custom = [{ id: 'b', active: true }];
            await preview.update(); check(select.options.length === 0, 'previous key model list leaked');
            select.append(new Option('model-b', 'model-b')); button.disabled = false; await preview.update(true);
            check(preview.cache.size === 2, 'second key did not get its own native snapshot');
            secrets.secret_state.custom = [{ id: 'a', active: true }]; select.replaceChildren(); button.disabled = true;
            await preview.update(true); check(select.options[0]?.value === 'model-a', 'returning key did not reuse its own list');
            settings.custom_url = 'https://other.invalid/v1'; await preview.update(); check(select.options.length === 0, 'another endpoint reused cached models');
            const releases = [];
            preview.digest = () => new Promise(resolve => releases.push(resolve));
            const late = preview.update(); preview.stop(); releases[0]('late'); await late;
            check(preview.cache.size === 0 && preview.select === null && preview.note === null, 'stop retained cache/DOM or allowed late repaint');
            preview.stop();
            connection.keyAndEndpointIsolation = connection.nativeBindingAndRestore = connection.lateResultIgnored = true;
        }
        if (optimized) {
            check(bodyCallbacks === 0 && backgroundTasksWhileHidden === 0 && unopenedImports === 0, 'idle work regression');
            check(historyImports === 1 && secretImports === 1, 'duplicate instance import');
            check(samples.every(sample => sample.chatListeners === 0 && sample.toolObservers === 0 && sample.toolTimers === 0 && !sample.historyRoot && !sample.secretRoot), 'closed tools retained resources');
        }
        return { userAgent: navigator.userAgent, bodyCallbacksFor500ListChanges: bodyCallbacks, backgroundTasksWhileHidden,
            unopenedImports, historyImports, secretImports, samples, stopped, connection };
    }, { optimized, nativePreset });
    async function staticGraph(entry) {
        const visited = new Set(); let bytes = 0;
        async function visit(file) {
            if (visited.has(file)) return;
            visited.add(file);
            const source = await readFile(file, 'utf8'); bytes += Buffer.byteLength(source);
            for (const match of source.matchAll(/\bfrom\s*['"](\.\/[^'"]+)['"]/g)) await visit(path.resolve(path.dirname(file), match[1]));
        }
        await visit(path.join(root, entry)); return { files: visited.size, bytes };
    }
    result.initialStaticGraph = await staticGraph('dist/index.js');
    const { readdir } = await import('node:fs/promises');
    const deferred = (await readdir(path.join(root, 'dist'))).find(file => file.startsWith('deferred-runtime-'));
    result.readyStaticGraph = await staticGraph('dist/' + deferred);
    if (optimized) assert.equal(result.stopped.chatListeners, 0);
    await writeFile(process.argv[3] || '/tmp/cla-global-lifecycle.json', JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify(result, null, 2));
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
