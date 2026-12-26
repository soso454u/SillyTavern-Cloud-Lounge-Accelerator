import { button, check, element, note, select, selectField, size, toolbar } from './resource-elements.js';

const total = entries => size(entries.reduce((sum, item) => sum + item.size, 0));
const normalize = name => name.normalize('NFC').toLowerCase();
const large = item => item.size >= 1_000_000;

export function archiveEstimate(items, transfer) {
    const input = items.reduce((sum, item) => sum + item.size, 0);
    const ratio = transfer?.encodedBodySize / transfer?.decodedBodySize;
    const wire = ratio > 0 && ratio <= 1 && input <= transfer.decodedBodySize
        ? `，按本页设置压缩比例粗估可少传 ${size(input * ratio)}，以刷新实测为准` : '';
    return `下次启动少读取约 ${size(input)} 预设文件` + wire + '。';
}

// Re-read the live selection and native name bindings at both confirmation
// boundaries. Do not send character names, profile lists or preset bodies.
export function presetGuards(host = globalThis.SillyTavern) {
    const context = host?.getContext?.();
    const manager = context?.getPresetManager?.('openai');
    const current = manager?.getSelectedPresetName?.();
    const profiles = context?.extensionSettings?.connectionManager?.profiles ?? [];
    if (!current || context?.chatCompletionSettings?.preset_settings_openai !== current
        || !Array.isArray(context.characters) || !Array.isArray(context.groups) || !Array.isArray(profiles)) {
        throw new Error('无法核实当前预设和关联信息。请等待切换及保存完成，或刷新酒馆后再试。');
    }
    const names = new Map();
    for (const item of context.characters) if (item?.name) names.set(normalize(item.name), '角色同名');
    for (const item of context.groups) if (item?.name) names.set(normalize(item.name), '群组同名');
    for (const item of profiles) if (item?.preset) names.set(normalize(item.preset), '连接配置关联');
    names.set(normalize(current), '当前预设');
    return { current, reason: name => names.get(normalize(name)) };
}

export function mountPresetArchive(panel) {
    const title = element('h3', 'OpenAI 预设管理');
    const output = element('div');
    const back = button('返回存储概览', () => panel.choose('overview'));
    const mode = select('预设操作', [['archive', '归档预设'], ['restore', '恢复已归档预设']]);
    const sort = select('预设排序', [['large', '大文件优先'], ['small', '小文件优先'], ['name', '按名称']]);
    const refresh = button('刷新列表', () => load());
    const duplicates = button('检测重复预设', () => load('', true));
    const onlyDuplicates = check('仅显示重复项', false);
    const filter = element('label');
    filter.append(onlyDuplicates, '仅显示重复项');
    onlyDuplicates.onchange = () => render();
    const search = element('input', null, 'cla-resource-input');
    search.type = 'search';
    search.placeholder = '按预设名称筛选';
    search.setAttribute('aria-label', search.placeholder);
    const controls = toolbar(selectField(mode), selectField(sort), search, refresh, duplicates, filter);
    const hint = note('');
    panel.main.append(toolbar(title, back), controls, hint, output);
    let entries = [], action;
    const selected = new Set();
    const label = () => ({ archive: '归档', restore: '恢复', delete: '永久删除' })[action];
    const chosen = () => entries.filter(item => selected.has(item.name));
    const request = (path, options) => panel.client.request('/presets' + path, options);

    function load(message = '', compare = false) {
        const next = mode.value;
        panel.run(async (signal, current) => {
            panel.removeConfirmation();
            panel.report(compare ? '正在比对同大小的预设文件…' : message || '正在读取预设列表…');
            duplicates.hidden = next !== 'archive';
            filter.hidden = true;
            onlyDuplicates.checked = false;
            const keep = new Map(compare ? chosen().map(item => [item.name, item.stamp]) : []);
            controls.inert = false;
            hint.textContent = '';
            output.replaceChildren();
            selected.clear();
            entries = [];
            panel.client.checkIdle();
            const access = await panel.getAccess(signal);
            if (!current()) return;
            if (access.presetArchive !== true) throw new Error('预设归档需要支持此功能的云月服务端。原生预设仍可正常使用。');
            if (access.presetDelete === true && !mode.querySelector('[value="delete"]')) {
                mode.append(new Option('批量删除预设', 'delete'));
            }
            if (next === 'delete' && access.presetDelete !== true) throw new Error('批量删除需要更新云月服务端。');
            hint.textContent = next === 'delete'
                ? '仅列出未归档预设。删除后无法撤销，请先备份需要保留的文件。'
                : '归档保留原名和完整内容，可恢复，不释放磁盘空间。';
            const result = await request('', { query: { action: next, ...(compare ? { duplicates: '1' } : {}) }, signal });
            if (!current()) return;
            action = next;
            const guards = action === 'restore' ? null : presetGuards();
            entries = result.entries.map(item => ({ ...item, reason: item.reason || guards?.reason(item.name) }));
            for (const item of entries) if (!item.reason && item.stamp && keep.get(item.name) === item.stamp) selected.add(item.name);
            if (action === 'archive') {
                const big = entries.filter(large);
                hint.textContent += ` 大预设（≥1 MB）${big.length} 项，共 ${total(big)}。`;
                if (compare) {
                    const info = result.duplicates;
                    filter.hidden = !info?.groups;
                    hint.textContent += info ? ` 文件内容相同 ${info.groups} 组。` + (info.skipped ? `另有 ${info.skipped} 项未比对。` : '')
                        : ' 检测重复需要更新云月服务端。';
                }
            }
            panel.report(message);
            render();
        }, { replace: true });
    }

    function render() {
        const list = element('div', null, 'cla-archive-list');
        const preview = button('预览' + label(), () => submit());
        const counter = note('');
        function update() {
            const items = chosen();
            counter.textContent = `已选 ${selected.size} 项 · ${total(items)}`;
            if (action === 'archive' && items.length) counter.textContent += ' · ' + archiveEstimate(items, panel.options?.settingsTransfer);
            preview.disabled = !selected.size;
        }
        update();
        entries.sort((a, b) => (sort.value === 'name' ? 0 : sort.value === 'large' ? b.size - a.size : a.size - b.size)
            || a.name.localeCompare(b.name));
        const query = normalize(search.value.trim());
        const shown = entries.filter(item => (!onlyDuplicates.checked || item.duplicateGroup)
            && (!query || normalize(item.name).includes(query)));
        for (const item of shown) {
            const row = element('label');
            const input = check(item.name, selected.has(item.name));
            input.disabled = Boolean(item.reason);
            input.onchange = () => {
                if (input.checked) selected.add(item.name);
                else selected.delete(item.name);
                update();
            };
            const detail = [item.reason || (item.interrupted ? '上次中断，可确认完成' : ''),
                action === 'archive' && large(item) && '大预设',
                item.duplicateGroup && '重复组 ' + item.duplicateGroup].filter(Boolean).join(' · ');
            row.append(input, element('span', item.name), element('small', size(item.size) + (detail ? ' · ' + detail : '')));
            list.append(row);
        }
        const clear = button('清空选择', () => { selected.clear(); render(); });
        output.replaceChildren(toolbar(preview, clear, counter), note(`显示 ${shown.length}/${entries.length} 项 · ${total(shown)}`), list);
    }

    function submit(plan = null, items = chosen()) {
        if (!items.length) return;
        panel.run(async (signal, current) => {
            panel.client.checkIdle();
            const guards = action === 'restore' ? null : presetGuards();
            if (items.some(item => item.reason || guards?.reason(item.name))) throw new Error('关联已变化，请刷新列表。');
            controls.inert = output.inert = true;
            signal.addEventListener('abort', () => { controls.inert = output.inert = false; }, { once: true });
            const body = { action, current: guards?.current };
            if (plan) {
                panel.pendingPlan = null;
                panel.main.querySelector('.cla-resource-confirm')?.remove();
                panel.report('正在' + label() + '，请勿切换或保存预设…');
                const result = await request('/confirm', { body: { ...body, plan, confirm: true }, signal });
                if (!current()) return;
                if (panel.overview) panel.overview.stale = true;
                panel.finishWork(signal);
                output.inert = false;
                load(`已${label()} ${result.deleted ?? result.moved} 项。` + (result.stopped ? `在「${result.stopped}」停止，${result.reason}。` : '')
                    + '请刷新酒馆后再切换或保存预设。');
                return;
            }
            const entries = items.map(({ name, stamp }) => ({ name, stamp }));
            const result = await request('/preview', { body: { ...body, entries }, signal });
            if (!current()) { panel.cancelPlan(result.plan); return; }
            panel.pendingPlan = result.plan;
            const confirmation = element('section', null, 'cla-resource-confirm');
            const cancel = button('取消', () => {
                panel.removeConfirmation();
                controls.inert = output.inert = false;
            });
            const confirm = button('确认' + label(), () => submit(result.plan, items));
            const destination = action === 'archive' ? 'OpenAI Settings/CloudMoon Archive' : 'OpenAI Settings';
            confirmation.append(element('h3', `确认${label()} ${entries.length} 项 · ${total(items)}`),
                note(action === 'delete' ? '将永久删除以下原始文件，无法撤销。已归档文件不受影响。'
                    : '目标目录 ' + destination + '。不会覆盖重名文件。'),
                note('请先保存编辑并关闭其他酒馆页面。第三方脚本中的引用可能无法识别。完成后请刷新酒馆，当前页面仍保留旧列表。'));
            if (action === 'archive') confirmation.append(note(archiveEstimate(items, panel.options?.settingsTransfer)));
            for (const item of items) confirmation.append(element('div', item.name + ' · ' + size(item.size), 'cla-resource-confirm-row'));
            confirmation.append(toolbar(cancel, confirm));
            output.before(confirmation);
            panel.main.scrollTop = 0;
            cancel.focus();
        }, { writing: Boolean(plan), onError: error => {
            panel.removeConfirmation();
            controls.inert = output.inert = false;
            panel.report(error.message + (plan ? ' 操作可能部分完成，请刷新列表核对。' : ''));
        } });
    }

    mode.onchange = () => { search.value = ''; load(); };
    search.oninput = sort.onchange = () => { if (entries.length) render(); };
    load();
}
