import { sharedSettingsFootprint } from '../modules/settings-footprint.js';
import { accelerationStatus, extensionTiming, readyTiming, pageStats } from '../modules/extension-timing.js';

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
            button.className = 'menu_button cla-startup-more';
            button.onclick = () => { button.remove(); more(); };
        }
    }
    details.addEventListener('toggle', () => { if (details.open && !cursor) more(); });
    details.open = open;
    return details;
}

export function settingsTransferLines(settings) {
    if (!settings?.count) return [];
    const { count, encodedBodySize: wire, decodedBodySize: full, slowest } = settings;
    const size = [];
    if (wire > 0) size.push('传输正文 ' + bytes(wire));
    if (full > 0) size.push('解压后 ' + bytes(full));
    if (wire > 0 && full > 0) size.push('传输占比 ' + (100 * wire / full).toFixed(1) + '%');
    const span = [];
    if (slowest?.contentEncoding) span.push('响应编码 ' + slowest.contentEncoding);
    if (slowest?.waitMs != null) span.push('等待首字节 ' + time(slowest.waitMs));
    if (slowest?.downloadMs != null) span.push('下载 ' + time(slowest.downloadMs));
    if (slowest?.serverReportedMs != null) span.push('服务端报告 ' + time(slowest.serverReportedMs));
    const lines = [];
    if (size.length) lines.push('设置响应' + (count > 1 ? '合计 ' + count + ' 次' : '') + ' · ' + size.join(' · '));
    if (span.length) lines.push((count > 1 ? '最慢一次' : '设置请求') + ' · ' + span.join(' · '));
    return lines;
}

function showTiming(target, diagnostics) {
    const timing = extensionTiming(diagnostics, { local: true });
    const settings = diagnostics?.report?.transfers?.['/api/settings/get'];
    for (const line of settingsTransferLines(settings)) add(target, 'div', line);
    const ready = readyTiming(diagnostics?.report);
    if (ready) {
        const sources = { assistant: '常驻助手补全', welcome: '欢迎页', restore: '自动恢复',
            'third-party': '第三方调用', 'native-script': '酒馆脚本' };
        section(target, 'APP_READY 事件 · ' + time(ready.durationMs) + '，未覆盖 ' + time(ready.uncoveredMs),
            ready.rows, row => {
                const hints = Object.keys(row.sources || {}).map(key => sources[key]).filter(Boolean);
                return time(row.start) + ' → ' + time(row.end) + ' · ' + row.path.split('/').slice(-2).join('/')
                    + (hints.length ? '（' + hints.join('、') + '）' : '')
                    + (row.waitMs == null ? '' : ' · 等待首字节 ' + time(row.waitMs))
                    + (row.downloadMs == null ? '' : ' · 下载 ' + time(row.downloadMs));
            }, true, '仅列出事件内可单独定位的请求。时间从页面启动算起，调用栈只提供线索。重叠请求未必阻塞事件。');
    }
    if (timing?.rows.length) {
        const { rows, windowMs, uncoveredMs, localeOutsideEntriesMs } = timing;
        const summary = windowMs == null ? '' : ' · ' + time(windowMs) + '，入口外 ' + time(uncoveredMs)
            + '，扣除已识别语言文件后 ' + time(uncoveredMs - localeOutsideEntriesMs);
        section(target, '扩展入口耗时' + summary, rows.sort((a, b) => b.spanMs - a.spanMs), row =>
            '#' + row.index + ' ' + row.name + ' · ' + time(row.spanMs)
            + (row.failed ? '（失败）' : row.loadObserved ? '' : '（仅部分计时）')
            + ' · 脚本 ' + time(row.scriptMs) + ' · 样式 ' + time(row.styleMs)
            + (row.dependencyMs ? ' · 同目录子脚本 ' + time(row.dependencyMs) : '')
            + (row.localeMs ? ' · 入口前语言文件 ' + time(row.localeMs) : '')
            + (row.repeatedPaths ? ' · 重复路径 ' + row.repeatedPaths + ' 个' : ''), true,
        '按入口请求到加载事件排序。脚本和样式可并行，子脚本是依赖线索。重复路径可能含不同版本参数。');
        if (timing.beforeFirstMs > 0) add(target, 'small', '清单结束到首个可见入口 · ' + time(timing.beforeFirstMs));
        const gaps = rows.filter(row => row.gapAfterMs > 0).sort((a, b) => b.gapAfterMs - a.gapAfterMs);
        if (gaps.length) section(target, '入口之间的等待', gaps, row =>
            '#' + row.index + ' ' + row.name + ' 之后 · ' + time(row.gapAfterMs)
            + (row.gapLocaleMs ? ' · 语言文件 ' + time(row.gapLocaleMs) : '')
            + ' · 其余 ' + time(row.gapAfterMs - row.gapLocaleMs)
            + (row.activationDeclared == null ? '（清单不可用）' : row.activationDeclared ? '（声明了激活函数）' : '（未声明激活函数）'), false,
        '激活函数没有独立计时。部分版本等待激活最多约 5 秒，间隔还可能包含其他工作。');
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

export async function showStartupDetails(target, runtime, script, extensions) {
    const { cacheController, startupOptimizer } = runtime;
    target.replaceChildren();
    add(target, 'small', '名称只在本页显示，复制完整诊断时不包含名称。');
    const statusInfo = await accelerationStatus(cacheController);
    if (!target.isConnected) return;
    add(target, 'small', '启动设置 · ' + statusInfo.settings);
    const { hits, misses } = pageStats(cacheController) || {};
    const total = hits + misses;
    add(target, 'small', total > 0
        ? `本页云月静态缓存命中 ${hits}/${total}（${(100 * hits / total).toFixed(1)}%），仅统计当前 Worker 为本页处理的请求。`
        : '静态缓存 · ' + statusInfo.cache + '。暂无本页云月缓存样本。浏览器原生缓存不计入命中率。');
    showTiming(target, startupOptimizer?.diagnostics);
    const status = add(target, 'div', '正在分批统计设置和预设…');
    const sections = [];
    function onCategory(id, stats, rows, selected, skipped) {
        if (skipped.length) {
            const warning = section(target, `超时跳过的扩展配置 · ${skipped.length} 项`, skipped, name => name, true,
                '以下配置未计入体积。配置键仅在本机显示。');
            status.after(warning);
        }
        if (!stats.count && !stats.truncated) return;
        const current = rows.find(row => row.name === selected);
        const hint = current ? '当前选择 ' + selected + ' · ' + bytes(current.estimatedBytes)
            + '，其余合计 ' + bytes(stats.estimatedBytes - current.estimatedBytes) : '';
        const partial = stats.unreadable || stats.cycles || stats.truncated ? '（存在无法统计的字段）' : '';
        const node = section(target, titles[id] + ' · ' + stats.count + ' 项 · ' + bytes(stats.estimatedBytes) + partial,
            rows.sort((a, b) => b.estimatedBytes - a.estimatedBytes),
            row => '#' + row.index + ' ' + row.name + ' · ' + bytes(row.estimatedBytes), id === 'openai' || id === 'extensions', hint);
        const index = sections.findIndex(item => item.size < stats.estimatedBytes);
        if (index >= 0) target.insertBefore(node, sections[index].node);
        sections.splice(index < 0 ? sections.length : index, 0, { node, size: stats.estimatedBytes });
    }
    const result = await sharedSettingsFootprint(runtime, script, extensions, {
        target, onCategory,
        onProgress(id, position, total) {
            status.textContent = `正在统计 ${position}/${total} · ${titles[id]}…`;
        },
    });
    if (!target.isConnected) return;
    const warning = result.timedOut ? `统计超时，停在「${titles[result.timedOut]}」。`
        : result.failed ? '体积统计失败。' : result.extensions?.timedOutCount ? '部分扩展配置统计超时。' : '';
    status.textContent = warning ? warning + '仅显示已统计的数据，仍可复制完整诊断。'
        : '当前内存体积估算 · 与原始响应大小可能不同。扩展配置显示实际设置键。';
}
