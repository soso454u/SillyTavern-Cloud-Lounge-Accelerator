import { settingsFootprint } from '../modules/settings-footprint.js';
import { extensionTiming } from '../modules/extension-timing.js';

const titles = { settings: '酒馆设置', extensions: '扩展配置', openai: 'OpenAI', textgenerationwebui: '文本补全',
    novel: 'NovelAI', kobold: 'Kobold', context: '上下文', instruct: '指令', sysprompt: '系统提示词', reasoning: '推理' };
const bytes = n => n >= 1e6 ? (n / 1e6).toFixed(2) + ' MB' : n >= 1000 ? (n / 1000).toFixed(1) + ' KB' : n + ' B';
const time = n => (n / 1000).toFixed(2) + ' 秒';

function add(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
}

// Keep large libraries out of the DOM until the user expands a category.
function section(parent, title, items, label, open = false, hint = '') {
    const details = add(parent, 'details', '');
    add(details, 'summary', title);
    if (hint) add(details, 'small', hint);
    let cursor = 0;
    function more() {
        const end = Math.min(cursor + 10, items.length);
        while (cursor < end) add(details, 'div', label(items[cursor++]));
        if (cursor < items.length) {
            const button = add(details, 'button', '显示更多');
            button.type = 'button';
            button.className = 'menu_button';
            button.onclick = () => { button.remove(); more(); };
        }
    }
    details.addEventListener('toggle', () => { if (details.open && !cursor) more(); });
    details.open = open;
}

function showTiming(target, diagnostics) {
    const timing = extensionTiming(diagnostics, { local: true });
    const settings = diagnostics?.report?.transfers?.['/api/settings/get'];
    if (settings?.decodedBodySize) add(target, 'div', '设置响应解压后合计 ' + bytes(settings.decodedBodySize));
    if (timing?.rows.length) {
        const { rows, windowMs, uncoveredMs } = timing;
        const summary = windowMs == null ? '' : ' · ' + time(windowMs) + '，未覆盖 ' + time(uncoveredMs);
        section(target, '扩展入口耗时' + summary, rows.sort((a, b) => b.spanMs - a.spanMs), row =>
            '#' + row.index + ' ' + row.name + ' · ' + time(row.spanMs) + (row.failed ? '（失败）' : row.loadObserved
                ? '（入口传输区间 ' + time(row.entryTransferMs) + '）' : '（仅部分计时）'), true,
        '按入口请求到加载事件的时间排列，包含依赖等待。编号按开始顺序排列。');
        if (timing.beforeFirstMs > 0) add(target, 'small', '清单结束到首个可见入口 · ' + time(timing.beforeFirstMs));
        const gaps = rows.filter(row => row.gapAfterMs > 0).sort((a, b) => b.gapAfterMs - a.gapAfterMs);
        if (gaps.length) section(target, '入口之间的等待', gaps, row =>
            '#' + row.index + ' ' + row.name + ' 之后 · ' + time(row.gapAfterMs), false,
        '可能包含激活函数、语言文件或其他工作，不能据此认定责任插件。');
    } else add(target, 'small', '本次没有可用的扩展入口计时，浏览器或宿主可能未提供。');
    const saves = diagnostics?.saves || [];
    if (saves.length) section(target, '启动时保存设置 · ' + saves.length + ' 次', saves, ([start, end]) => {
        const matches = diagnostics.saveCallers.filter(([at]) => Math.abs(at - start) <= 5);
        let caller = matches.length === 1 && matches[0][1];
        if (caller) {
            try { caller = decodeURIComponent(caller); } catch { /* Keep the literal directory. */ }
        }
        return time(start) + ' → ' + time(end) + ' · ' + (caller || '来源未识别');
    }, false, '仅展示时间匹配的第三方调用栈线索。异步保存和其他请求可能重叠。');
}

export async function showStartupDetails(target, diagnostics, script, extensions) {
    target.replaceChildren();
    add(target, 'small', '名称只在本页显示，复制诊断时不包含名称。');
    showTiming(target, diagnostics);
    const status = add(target, 'div', '正在分批统计设置和预设…');
    const categories = [];
    await settingsFootprint(script, extensions, globalThis.SillyTavern, {
        active: () => target.isConnected,
        onCategory: (id, stats, rows, selected) => categories.push({ id, stats, rows, selected }),
    });
    if (!target.isConnected) return;
    status.textContent = '当前内存体积估算 · 与原始响应大小可能不同。扩展配置显示实际设置键。';
    for (const { id, stats, rows, selected } of categories.sort((a, b) => b.stats.estimatedBytes - a.stats.estimatedBytes)) {
        if (!stats.count) continue;
        const current = rows.find(row => row.name === selected);
        const hint = current ? '当前选择 ' + selected + ' · ' + bytes(current.estimatedBytes)
            + '，其余合计 ' + bytes(stats.estimatedBytes - current.estimatedBytes) : '';
        const partial = stats.unreadable || stats.cycles || stats.truncated ? '（存在无法统计的字段）' : '';
        section(target, titles[id] + ' · ' + stats.count + ' 项 · ' + bytes(stats.estimatedBytes) + partial,
            rows.sort((a, b) => b.estimatedBytes - a.estimatedBytes),
            row => '#' + row.index + ' ' + row.name + ' · ' + bytes(row.estimatedBytes), id === 'openai' || id === 'extensions', hint);
    }
}
