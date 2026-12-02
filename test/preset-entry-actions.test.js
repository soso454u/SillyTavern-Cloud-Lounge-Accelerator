import test from 'node:test';
import assert from 'node:assert/strict';
import { PresetEntryActions } from '../modules/preset-entry-actions.js';

const gate = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function fixture() {
    let sequence = 0;
    const prompt = { identifier: 'custom', name: '条目 <b>', content: '正文', role: 'assistant', system_prompt: false, marker: false,
        injection_position: 1, injection_depth: 3, injection_order: 22, injection_trigger: ['normal'], extension_data: { nested: true } };
    const settings = { prompts: [prompt, { identifier: 'main', system_prompt: true }, { identifier: 'marker', system_prompt: false, marker: true }],
        prompt_order: [{ character_id: 1, order: [{ identifier: 'main', enabled: true }, { identifier: 'custom', enabled: true }, { identifier: 'marker', enabled: true }] },
            { character_id: 2, order: [{ identifier: 'custom', enabled: false }] }] };
    const saveButton = { dataset: {} };
    const listeners = new Map();
    const documentRef = { addEventListener: (type, handler) => listeners.set(type, handler), removeEventListener: type => listeners.delete(type), getElementById: () => saveButton };
    const manager = { configuration: { prefix: 'completion_' }, serviceSettings: settings, activeCharacter: { id: 1 },
        renderPromptManagerListItems: async () => {}, getUuidv4: () => `new-${++sequence}`,
        getPromptById: id => manager.serviceSettings.prompts.find(item => item.identifier === id),
        getPromptOrderForCharacter: character => manager.serviceSettings.prompt_order.find(item => item.character_id === character.id)?.order,
        loadPromptIntoEditForm: p => { manager.form = structuredClone(p); saveButton.dataset.pmPrompt = p.identifier; },
        updatePromptWithPromptEditForm: p => Object.assign(p, manager.form),
        clearEditForm: () => { manager.form = {}; }, clearInspectForm() {}, showPopup: () => manager.visible = true, hidePopup: () => manager.visible = false,
        saves: 0, saveServiceSettings: async () => { manager.saves++; }, render: after => { assert.equal(after, false); manager.renders = (manager.renders || 0) + 1; },
        isPromptDeletionAllowed: p => p.system_prompt === false,
    };
    const adapter = new PresetEntryActions({ documentRef, loadApi: async () => ({ manager, confirm: async () => true }) });
    adapter.decorate = () => {};
    return { adapter, manager, prompt, settings, saveButton, listeners };
}

test('new/copy stay drafts until Save, preserve fields and insert disabled at the requested position', async () => {
    for (const action of ['new', 'before', 'after', 'copy']) {
        const f = fixture(); await f.adapter.start();
        f.adapter.openDraft(f.adapter.context(), action === 'new' ? undefined : 'custom', action);
        assert.equal(f.settings.prompts.length, 3); assert.equal(f.manager.saves, 0);
        if (action === 'copy') {
            assert.equal(f.manager.form.content, '正文'); assert.equal(f.manager.form.injection_depth, 3);
            assert.deepEqual(f.manager.form.injection_trigger, ['normal']);
            f.manager.form.extension_data.nested = false;
            assert.equal(f.prompt.extension_data.nested, true, 'copy must not alias custom metadata');
        }
        f.manager.form.name = '我的新条目';
        await f.adapter.saveDraft();
        const order = f.settings.prompt_order[0].order;
        const index = action === 'new' ? 3 : action === 'before' ? 1 : 2;
        assert.deepEqual(order[index], { identifier: 'new-1', enabled: false });
        assert.equal(f.settings.prompts.at(-1).name, '我的新条目');
        assert.equal(f.settings.prompts.at(-1).system_prompt, false);
        assert.equal(f.manager.saves, 1); assert.equal(f.manager.visible, false);
    }
});

test('cancel/stop discards drafts, restores wrapper and removes listeners; no preset write', async () => {
    const f = fixture(); const original = f.manager.renderPromptManagerListItems;
    await f.adapter.start(); await f.adapter.start();
    f.adapter.openDraft(f.adapter.context(), undefined, 'new');
    f.adapter.stop();
    assert.equal(f.manager.saves, 0); assert.equal(f.settings.prompts.length, 3);
    assert.equal(f.manager.renderPromptManagerListItems, original); assert.equal(f.listeners.size, 0);
    assert.equal(f.manager.visible, false); assert.equal(f.adapter.pending, null);
});

test('an empty current list accepts its first entry', async () => {
    const f = fixture(); f.settings.prompt_order[0].order = []; await f.adapter.start();
    f.adapter.openDraft(f.adapter.context(), undefined, 'new'); await f.adapter.saveDraft();
    assert.deepEqual(f.settings.prompt_order[0].order, [{ identifier: 'new-1', enabled: false }]);
});

test('successful in-flight save after stop does not reopen or rerender plugin UI', async () => {
    const f = fixture(); await f.adapter.start(); const waiting = gate(); f.manager.saveServiceSettings = () => waiting.promise;
    f.adapter.openDraft(f.adapter.context(), undefined, 'new'); const saving = f.adapter.saveDraft();
    f.adapter.stop(); waiting.resolve(); await saving;
    assert.equal(f.manager.visible, false); assert.equal(f.manager.renders, undefined); assert.equal(f.adapter.pending, null);
});

test('remove retains the library and other lists; delete removes the prompt and all its references', async () => {
    for (const permanent of [false, true]) {
        const f = fixture(); await f.adapter.start();
        await f.adapter.deleteEntry(f.adapter.context(), 'custom', permanent);
        assert.equal(f.settings.prompt_order[0].order.some(item => item.identifier === 'custom'), false);
        assert.equal(f.settings.prompts.includes(f.prompt), !permanent);
        assert.equal(f.settings.prompt_order[1].order.length, permanent ? 0 : 1);
        assert.equal(f.manager.saves, 1);
    }
});

test('built-in prompts and markers are protected from remove/delete, and markers cannot be copied', async () => {
    const f = fixture(); await f.adapter.start();
    for (const id of ['main', 'marker']) for (const permanent of [false, true]) await f.adapter.deleteEntry(f.adapter.context(), id, permanent);
    f.adapter.openDraft(f.adapter.context(), 'marker', 'copy');
    assert.equal(f.manager.saves, 0); assert.equal(f.adapter.pending, null);
});

test('confirmation cancel and context changes while confirming never write', async () => {
    for (const mode of ['cancel', 'preset', 'character', 'stop']) {
        const f = fixture(); await f.adapter.start(); const waiting = gate();
        f.adapter.confirm = () => waiting.promise;
        const deleting = f.adapter.deleteEntry(f.adapter.context(), 'custom', true);
        if (mode === 'preset') f.settings.prompts = [...f.settings.prompts];
        if (mode === 'character') f.manager.activeCharacter = { id: 2 };
        if (mode === 'stop') f.adapter.stop();
        waiting.resolve(mode !== 'cancel'); await deleting;
        assert.equal(f.manager.saves, 0); assert.equal(f.settings.prompts.length, 3);
    }
});

test('draft save rejects changed preset, changed character, missing anchor, blank name and generation', async () => {
    for (const mode of ['preset', 'character', 'anchor', 'blank', 'generation']) {
        const f = fixture(); await f.adapter.start(); f.adapter.openDraft(f.adapter.context(), 'custom', 'after');
        if (mode === 'preset') f.settings.prompts = [...f.settings.prompts];
        if (mode === 'character') f.manager.activeCharacter = { id: 2 };
        if (mode === 'anchor') f.settings.prompt_order[0].order.splice(1, 1);
        if (mode === 'blank') f.manager.form.name = '  ';
        if (mode === 'generation') f.adapter.isGenerating = () => true;
        await f.adapter.saveDraft(); assert.equal(f.manager.saves, 0); assert.equal(f.settings.prompts.length, 3);
    }
});

test('failed draft/delete writes restore arrays and keep draft for retry', async t => {
    const originalError = console.error; console.error = () => {}; t.after(() => console.error = originalError);
    for (const mode of ['new', 'delete']) {
        const f = fixture(); await f.adapter.start(); const prompts = f.settings.prompts; const order = f.settings.prompt_order[0].order;
        f.manager.saveServiceSettings = async () => { throw new Error('offline'); };
        if (mode === 'new') { f.adapter.openDraft(f.adapter.context(), 'custom', 'before'); await f.adapter.saveDraft(); }
        else await f.adapter.deleteEntry(f.adapter.context(), 'custom', true);
        assert.equal(f.settings.prompts, prompts); assert.equal(f.settings.prompt_order[0].order, order);
        assert.equal(f.settings.prompt_order[1].order.length, 1);
        if (mode === 'new') {
            assert.ok(f.adapter.pending); assert.equal(f.manager.visible, true);
            f.manager.saveServiceSettings = async () => f.manager.saves++;
            await f.adapter.saveDraft(); assert.equal(f.settings.prompts.length, 4);
        }
    }
});

test('saving twice while in flight writes once; newer edits stay open after successful creation', async () => {
    const f = fixture(); await f.adapter.start(); const waiting = gate();
    f.manager.saveServiceSettings = () => { f.manager.saves++; return waiting.promise; };
    f.adapter.openDraft(f.adapter.context(), undefined, 'new');
    const saving = f.adapter.saveDraft(); await f.adapter.saveDraft();
    f.manager.form.content = '继续写的新内容';
    waiting.resolve(); await saving;
    assert.equal(f.manager.saves, 1); assert.equal(f.manager.visible, true); assert.equal(f.adapter.pending, null);
    assert.equal(f.settings.prompts.at(-1).content, ''); assert.equal(f.manager.form.content, '继续写的新内容');
});

test('failure never overwrites a later external array replacement or a new preset', async t => {
    const originalError = console.error; console.error = () => {}; t.after(() => console.error = originalError);
    const f = fixture(); await f.adapter.start(); const waiting = gate();
    f.manager.saveServiceSettings = () => waiting.promise;
    const deleting = f.adapter.deleteEntry(f.adapter.context(), 'custom', true);
    await Promise.resolve();
    const external = [{ identifier: 'external' }]; f.settings.prompts = external;
    waiting.reject(new Error('offline')); await deleting;
    assert.equal(f.settings.prompts, external);
});

test('stopping during API import cannot install a late wrapper, and cleanup respects another extension', async () => {
    const f = fixture(); const waiting = gate(); f.adapter.loadApi = () => waiting.promise;
    const starting = f.adapter.start(); f.adapter.stop();
    waiting.resolve({ manager: f.manager, confirm: async () => true }); assert.equal(await starting, false);
    assert.equal(f.listeners.size, 0);
    await f.adapter.start(); const external = () => {}; f.manager.renderPromptManagerListItems = external;
    f.adapter.stop(); assert.equal(f.manager.renderPromptManagerListItems, external);
});

test('native Sortable setup is followed by grouped capture reconciliation, with no whole-list decoration', async () => {
    const f = fixture();
    let configured = false, reconciled = 0, decorated = 0;
    const native = f.manager.makeDraggable = () => { configured = true; return 'native result'; };
    await f.adapter.start();
    f.adapter.decorate = () => decorated++;
    f.adapter.groups.list = { isConnected: true };
    f.adapter.groups.groupedDrag = { reconcile() { assert.equal(configured, true); reconciled++; }, destroy() {} };
    assert.equal(f.manager.makeDraggable(), 'native result');
    assert.equal(reconciled, 1);
    assert.equal(decorated, 0);
    f.adapter.stop();
    assert.equal(f.manager.makeDraggable, native);
    f.manager.makeDraggable();
    assert.equal(reconciled, 1);
});

test('concurrent starts share one import/initialization; stop invalidates an old import', async () => {
    const f = fixture(), pending = gate(); let imports = 0;
    f.adapter.loadApi = () => { imports++; return pending.promise; };
    f.adapter.setDebug(true);
    const first = f.adapter.start(), second = f.adapter.start();
    assert.equal(first, second); assert.equal(imports, 1);
    f.adapter.stop();
    pending.resolve({ manager: f.manager });
    assert.equal(await first, false);
    assert.equal(f.adapter.getLifecycleDiagnostics().initializations, 0);
    f.adapter.loadApi = async () => ({ manager: f.manager });
    await f.adapter.start(); await f.adapter.start();
    assert.equal(f.adapter.getLifecycleDiagnostics().initializations, 1);
    f.adapter.stop();
    const report = f.adapter.getLifecycleDiagnostics();
    assert.equal(report.domReferences, 0);
    assert.equal(report.pendingTimers, 0);
    assert.equal(report.pendingFrames, 0);
    f.adapter.setDebug(false);
    assert.deepEqual(f.adapter.getLifecycleDiagnostics(), { debug: false, started: false, active: false });
});

test('a rejected obsolete import cannot stop a newly enabled instance', async () => {
    const f = fixture(), old = gate();
    f.adapter.loadApi = () => old.promise;
    const starting = f.adapter.start();
    f.adapter.stop();
    f.adapter.loadApi = async () => ({ manager: f.manager });
    await f.adapter.start();
    old.reject(new Error('old import failed'));
    assert.equal(await starting, false);
    assert.equal(f.adapter.started, true);
    assert.equal(f.adapter.active, true);
    f.adapter.stop();
});

test('whole-folder enable/disable saves once, preserves outside rows and rolls back failures', async () => {
    const f = fixture(); await f.adapter.start();
    let renders = 0; f.manager.render = () => renders++;
    const record = { folder: { id: 'test-folder' }, ids: ['custom', 'marker'] };
    f.adapter.groups.getPresetName = () => 'A';
    const before = f.adapter.context().order;
    await f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, false);
    assert.equal(f.manager.saves, 1); assert.equal(renders, 0);
    assert.equal(f.adapter.context().order, before, 'state-only changes keep native order/context identity');
    assert.equal(f.adapter.context().order[0], before[0]);
    assert.deepEqual(f.adapter.context().order.map(item => item.enabled), [true, false, false]);
    assert.equal(f.settings.prompt_order[1].order[0].enabled, false);
    await f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, false);
    assert.equal(f.manager.saves, 1, 'unchanged group does not save again');
    const saved = f.adapter.context().order;
    f.manager.saveServiceSettings = async () => { throw new Error('offline'); };
    await assert.rejects(f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, true), /offline/);
    assert.equal(f.adapter.context().order, saved); assert.equal(f.adapter.busy, false);
    assert.equal(renders, 0);
    f.adapter.stop();
});

function stateRow(id, enabled = true) {
    const classes = new Set(enabled ? ['fa-toggle-on'] : ['completion_prompt_manager_prompt_disabled', 'fa-toggle-off']);
    const attrs = new Map([['data-pm-tokens', '42'], ['data-cla-preset-raw-tokens', '40']]);
    const classList = { contains: key => classes.has(key), toggle(key, on) { if (on) classes.add(key); else classes.delete(key); } };
    const cell = { isConnected: true, innerHTML: '42', dataset: { pmTokens: '42' },
        getAttribute: key => attrs.get(key) ?? null, setAttribute(key, value) { attrs.set(key, value); if (key === 'data-pm-tokens') this.dataset.pmTokens = value; },
        removeAttribute(key) { attrs.delete(key); } };
    const toggle = { classList, setAttribute(key, value) { attrs.set(key, value); } };
    return { isConnected: true, dataset: { pmIdentifier: id }, classList, cell, attrs, toggle,
        querySelector: key => key === '.prompt_manager_prompt_tokens' ? cell : toggle };
}

test('folder restore returns the mixed state before a bulk action; repeated disable keeps the snapshot', async () => {
    const f = fixture(); await f.adapter.start(); const groups = f.adapter.groups;
    groups.getPresetName = () => 'A';
    const context = groups.context(), order = context.order;
    order[2].enabled = false;
    const record = { folder: { id: 'mixed' }, ids: ['custom', 'marker'] };
    const prompts = JSON.stringify(f.settings.prompts), other = JSON.stringify(f.settings.prompt_order[1]);
    await groups.setFolderEnabled(context, record, false);
    const saved = groups.folderRestoreState(context, record);
    assert.deepEqual(saved, [['custom', true], ['marker', false]]);
    await groups.setFolderEnabled(context, record, false);
    assert.equal(groups.folderRestoreState(context, record), saved);
    assert.equal(f.manager.saves, 1);
    await groups.setFolderEnabled(context, record, null);
    assert.deepEqual(order.map(item => item.enabled), [true, true, false]);
    assert.equal(f.adapter.context().order, order);
    assert.equal(groups.folderRestoreState(context, record), undefined);
    await groups.setFolderEnabled(context, record, null);
    assert.equal(f.manager.saves, 2);
    assert.equal(f.manager.renders, undefined);
    assert.equal(JSON.stringify(f.settings.prompts), prompts);
    assert.equal(JSON.stringify(f.settings.prompt_order[1]), other);
    await groups.setFolderEnabled(context, record, true);
    await groups.setFolderEnabled(context, record, null);
    assert.deepEqual(order.map(item => item.enabled), [true, true, false], 'bulk enable also restores the original mix');
    await groups.setFolderEnabled(context, record, false);
    f.adapter.stop();
    assert.equal(groups.folderRestoreState(context, record), undefined, 'disabling the feature clears session undo');
});

test('failed folder restore rolls back rows and token caches, retaining the snapshot for retry', async () => {
    const f = fixture(); await f.adapter.start(); const groups = f.adapter.groups;
    groups.getPresetName = () => 'A'; const context = groups.context();
    context.order[2].enabled = false;
    const record = { folder: { id: 'mixed' }, ids: ['custom', 'marker'], more: { disabled: false } };
    await groups.setFolderEnabled(context, record, false);
    const saved = groups.folderRestoreState(context, record);
    const rows = new Map([['custom', stateRow('custom', false)], ['marker', stateRow('marker', false)]]);
    f.adapter.rows = () => rows;
    const counts = { custom: 12, marker: 8 }; f.manager.tokenHandler = { getCounts: () => counts };
    f.manager.saveServiceSettings = async () => { throw new Error('offline'); };
    await assert.rejects(groups.setFolderEnabled(context, record, null), /offline/);
    assert.deepEqual(context.order.map(item => item.enabled), [true, false, false]);
    assert.deepEqual(counts, { custom: 12, marker: 8 });
    assert.equal(rows.get('custom').classList.contains('completion_prompt_manager_prompt_disabled'), true);
    assert.equal(rows.get('custom').toggle.classList.contains('fa-toggle-off'), true);
    assert.equal(rows.get('custom').cell.innerHTML, '42');
    assert.equal(record.more.disabled, false); assert.equal(f.adapter.busy, false);
    assert.equal(groups.folderRestoreState(context, record), saved);
    await assert.rejects(groups.setFolderEnabled(context, record, true), /offline/);
    assert.equal(groups.folderRestoreState(context, record), saved, 'a failed bulk action cannot replace undo');
    f.manager.saveServiceSettings = async () => f.manager.saves++;
    await groups.setFolderEnabled(context, record, null);
    assert.deepEqual(context.order.map(item => item.enabled), [true, true, false]);
    assert.deepEqual(counts, { custom: null, marker: 8 }, 'restore only invalidates changed entries');
    assert.equal(rows.get('custom').toggle.classList.contains('fa-toggle-on'), true);
    assert.equal(rows.get('marker').cell.innerHTML, '42');
    f.adapter.stop();
});

test('folder restore stays within its preset, character and current membership', async () => {
    const f = fixture(); await f.adapter.start(); const groups = f.adapter.groups;
    let name = 'A'; groups.getPresetName = () => name;
    const context = groups.context(), record = { folder: { id: 'mixed' }, ids: ['custom', 'marker'] };
    context.order[2].enabled = false;
    await groups.setFolderEnabled(context, record, false);
    name = 'B';
    await groups.setFolderEnabled(groups.context(), record, null);
    assert.deepEqual(context.order.map(item => item.enabled), [true, false, false]);
    name = 'A'; f.manager.activeCharacter = { id: 2 };
    await groups.setFolderEnabled(groups.context(), record, null);
    await groups.setFolderEnabled(context, record, null);
    assert.equal(f.settings.prompt_order[1].order[0].enabled, false);
    f.manager.activeCharacter = { id: 1 };
    context.order[2].enabled = true; // This entry has since left the group.
    context.order.push({ identifier: 'added', enabled: false });
    record.ids = ['custom', 'added'];
    await groups.setFolderEnabled(groups.context(), record, null);
    assert.deepEqual(context.order.map(item => item.enabled), [true, true, true, false]);
    assert.equal(f.manager.saves, 2);
    assert.equal(groups.folderRestoreState(context, record), undefined);
    f.adapter.stop();
});

test('closing a drawer during folder save keeps undo; stopping the feature discards late undo', async () => {
    for (const stop of [false, true]) {
        const f = fixture(); await f.adapter.start(); const groups = f.adapter.groups;
        groups.getPresetName = () => 'A';
        const context = groups.context(), record = { folder: { id: 'group' }, ids: ['custom', 'marker'] };
        const waiting = gate(); f.manager.saveServiceSettings = () => waiting.promise;
        const saving = groups.setFolderEnabled(context, record, false);
        if (stop) f.adapter.stop(); else f.adapter.active = false;
        waiting.resolve(); await saving;
        assert.equal(!!groups.folderRestoreState(context, record), !stop);
        f.adapter.stop();
    }
});

test('folder state updates only changed native rows/icons/cache slots and restores them on save failure', async () => {
    const f = fixture(); await f.adapter.start(); f.adapter.groups.getPresetName = () => 'A';
    const rows = new Map(['main', 'custom', 'marker'].map(id => [id, stateRow(id)]));
    f.adapter.rows = () => rows;
    const counts = { main: 9, custom: 42, marker: 8 }; f.manager.tokenHandler = { getCounts: () => counts };
    const record = { folder: { id: 'test-folder' }, ids: ['custom', 'marker'], more: { disabled: false } }, waiting = gate();
    f.manager.saveServiceSettings = () => { f.manager.saves++; return waiting.promise; };
    const attrs = new Map([['aria-disabled','true']]);
    const busyButton = { isConnected: true, disabled: true, tabIndex: -1, getAttribute: key => attrs.get(key), setAttribute: (key,value) => attrs.set(key,value) };
    f.adapter.nodes.add(busyButton); f.adapter.decoratedBusy = true;
    const order = f.adapter.context().order;
    const saving = f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, false);
    await f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, false);
    assert.equal(f.manager.saves, 1); assert.equal(record.more.disabled, true);
    assert.equal(rows.get('custom').classList.contains('completion_prompt_manager_prompt_disabled'), true);
    assert.equal(rows.get('custom').toggle.classList.contains('fa-toggle-off'), true);
    assert.equal(rows.get('custom').attrs.get('aria-pressed'), 'false');
    assert.deepEqual(counts, { main: 9, custom: null, marker: null });
    assert.equal(rows.get('main').cell.dataset.pmTokens, '42');
    waiting.reject(new Error('offline')); await assert.rejects(saving, /offline/);
    assert.equal(f.adapter.context().order, order);
    assert.deepEqual(order.map(item => item.enabled), [true, true, true]);
    assert.deepEqual(counts, { main: 9, custom: 42, marker: 8 });
    assert.equal(rows.get('custom').classList.contains('completion_prompt_manager_prompt_disabled'), false);
    assert.equal(rows.get('custom').toggle.classList.contains('fa-toggle-on'), true);
    assert.equal(rows.get('custom').cell.innerHTML, '42');
    assert.equal(rows.get('custom').attrs.get('data-cla-preset-raw-tokens'), '40');
    assert.equal(record.more.disabled, false); assert.equal(f.adapter.busy, false);
    assert.equal(busyButton.disabled, false); assert.equal(busyButton.tabIndex, 0); assert.equal(attrs.get('aria-disabled'), 'false');
    f.adapter.isGenerating = () => true;
    await assert.rejects(f.adapter.groups.setFolderEnabled(f.adapter.groups.context(), record, false), /生成/);
    assert.equal(f.manager.saves, 1);
    f.adapter.stop();
});

test('native list refreshes coalesce decoration in one frame and cancel it on pause/stop', async () => {
    const f = fixture(), frames = new Map(); let serial = 0, calls = 0;
    f.adapter.document.defaultView = { addEventListener() {}, removeEventListener() {}, requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; }, cancelAnimationFrame(id) { frames.delete(id); } };
    await f.adapter.start(); f.adapter.decorate = () => { calls++; f.adapter.needsDecoration = false; };
    await f.manager.renderPromptManagerListItems(); await f.manager.renderPromptManagerListItems();
    assert.equal(frames.size, 1); assert.equal(calls, 0);
    const frame = [...frames.values()][0]; frames.clear(); frame(); assert.equal(calls, 1);
    await f.manager.renderPromptManagerListItems(); f.adapter.suspend(); assert.equal(frames.size, 0);
    f.adapter.groups.restoreView = () => true;
    f.adapter.resume(); assert.equal(calls, 2, 'paused pending decoration must update reused same-list view');
    await f.manager.renderPromptManagerListItems(); f.adapter.stop(); assert.equal(frames.size, 0);
});
