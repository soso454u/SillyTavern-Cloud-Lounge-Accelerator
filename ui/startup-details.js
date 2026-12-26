import { sharedSettingsFootprint } from '../modules/settings-footprint.js';
import { accelerationStatus, extensionTiming, readyTiming, pageStats, settingsTiming, transferLabels } from '../modules/extension-timing.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';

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
const sectionText = new WeakMap();
function section(parent, title, items, label, open = false, hint = '') {
    const details = add(parent, 'details', '');
    sectionText.set(details, () => [title, hint, ...items.map(label)].filter(Boolean).join('\n'));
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

function decisionText(row) {
    const difference = row.referenceBytes - row.wireBytes;
    return [
        time(row.at), transferLabels[row.mode], row.status && 'HTTP ' + row.status, transferLabels[row.base],
        transferLabels[row.match], transferLabels[row.reason] || (row.mode === 'native' && '未收到协商标记'),
        row.write === row.base ? null : transferLabels[row.write] || (row.writeFailed && '跨次缓存写入失败'),
        row.hintBytes && '上传分块提示 ' + bytes(row.hintBytes),
        row.reusedBytes && '本机复用原文 ' + bytes(row.reusedBytes),
        row.wireBytes && '下载正文 ' + bytes(row.wireBytes),
        difference > 0 && '较上次整包少下载 ' + bytes(difference),
        difference < 0 && '较上次整包多下载 ' + bytes(-difference),
    ].filter(Boolean).join(' · ');
}

function showSettingsTiming(target, diagnostics, settings) {
    const timing = settingsTiming(diagnostics, { local: true });
    if (!timing) return;
    const { rows, unmatched, previous, extraBytes, unknownBytes } = timing;
    const { markers, durations, transfers } = diagnostics.report;
    const ready = markers?.APP_READY;
    const speed = value => bytes(value) + '/s';
    const phases = [];
    const early = globalThis[Symbol.for('cloudmoon.settings.v1')];
    if (Number.isFinite(early?.started)) phases.push('云月传输模块启动于 ' + time(early.started));
    if (rows[0]?.startTime != null) phases.push('首次设置请求前 ' + time(rows[0].startTime));
    if (markers?.PLUGIN_ACTIVATED != null) phases.push('云月激活于 ' + time(markers.PLUGIN_ACTIVATED));
    if (phases.length) add(target, 'small', phases.join(' · ') + '。各阶段可能重叠。');
    const batch = timing.manifests;
    if (batch) add(target, 'div', batch.batches
        ? `扩展清单随列表返回 ${batch.supplied} 项（${batch.batches} 批），实际复用 ${batch.used} 次`
        : '本次没有收到合并的扩展清单。');
    const separate = transfers?.extensionManifests;
    if (durations?.manifestWindowMs != null && separate) {
        const slow = separate.slowest?.totalMs;
        add(target, 'small', `独立清单请求 ${separate.count} 次，首尾跨度 ${time(durations.manifestWindowMs)}`
            + (slow != null ? '，最慢一次 ' + time(slow) : '') + '。跨度含并行请求和间隔，不能直接当作阻塞时间。');
    }
    if (timing.decisions.length) section(target, '设置增量诊断', timing.decisions, decisionText, true,
        '按调用记录。仅比较实测响应正文，不含请求头。上次整包的内容和编码可能不同。');
    else if (!early) add(target, 'small', '未检测到云月提前传输模块，无法确认增量未命中原因。');
    else if (rows.length) add(target, 'small', '有设置传输，但没有增量协商记录。请检查前后端是否同步更新。');
    if (previous && ready > 0) {
        const comparison = ['APP_READY ' + time(previous.readyMs) + ' → ' + time(ready)];
        if (previous.startTime != null && rows[0]?.startTime != null) {
            comparison.push('首次请求发起 ' + time(previous.startTime) + ' → ' + time(rows[0].startTime));
        }
        if (previous.bytes > 0 && settings?.encodedBodySize > 0) {
            comparison.push(`设置正文 ${bytes(previous.bytes)}（${previous.count} 次）→ ${bytes(settings.encodedBodySize)}（${settings.count} 次）`);
        }
        const first = rows[0];
        if (previous.bytesPerSecond && first?.bytesPerSecond) {
            comparison.push('首次下载 ' + time(previous.downloadMs) + ' → ' + time(first.downloadMs),
                '首次平均速度 ' + speed(previous.bytesPerSecond) + ' → ' + speed(first.bytesPerSecond));
        }
        add(target, 'div', '本标签页上次 → 本次 · ' + comparison.join(' · '));
    } else if (ready > 0) add(target, 'small', '暂无上次启动数据。下次在同一标签页刷新后可对比。');
    const labels = { early: '云月激活前', 'third-party': '第三方扩展', 'native-script': '酒馆脚本', unknown: '来源未识别' };
    const caller = row => row.name ? '第三方线索 ' + row.name : labels[row.source];
    const compression = {
        'cloudmoon-br': '云月 Brotli（16 MiB 窗口）', 'cloudmoon-br-reuse': '云月 Brotli · 复用压缩结果',
        'cloudmoon-gzip': '云月 gzip', 'cloudmoon-gzip-reuse': '云月 gzip · 复用压缩结果',
        'cloudmoon-same': '云月校验一致 · 复用本机设置', 'cloudmoon-delta': '云月增量下载',
    };
    if (rows.length) section(target, '设置读取明细 · 已记录 ' + rows.length + ' 次完整传输', rows, row => [
        time(row.startTime) + ' → ' + time(row.responseEnd), caller(row), compression[row.mode],
        row.encodedBodySize > 0 ? '正文 ' + bytes(row.encodedBodySize) : '体积未知',
        row.downloadMs && '下载 ' + time(row.downloadMs),
        row.bytesPerSecond ? '平均 ' + speed(row.bytesPerSecond) : '速度不可用',
        row.overlaps && '与其他读取重叠',
    ].filter(Boolean).join(' · '), true, '仅在开始时间相差不超过 5 毫秒且唯一匹配时显示调用线索。最多显示 12 条。');
    if (rows.length > 1) add(target, 'small', '首条之后已确认的网络正文 ' + bytes(extraBytes)
        + (unknownBytes ? `，另有 ${unknownBytes} 次无法确认` : '') + '。重复读取不代表内容相同或可以省略。');
    for (const row of unmatched) add(target, 'small', time(row.startTime) + ' · ' + caller(row)
        + ' · 调用未匹配到唯一传输记录，不另计流量。');
}

function showTiming(target, diagnostics) {
    const timing = extensionTiming(diagnostics, { local: true });
    const settings = diagnostics?.report?.transfers?.['/api/settings/get'];
    for (const line of settingsTransferLines(settings)) add(target, 'div', line);
    showSettingsTiming(target, diagnostics, settings);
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

function addTransferControl(view) {
    const transfer = globalThis[Symbol.for('cloudmoon.settings.v1')];
    if (!transfer) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button cla-startup-more';
    const notice = document.createElement('small');
    function refresh() {
        button.textContent = transfer.needsClear ? '重试清除跨次缓存' : transfer.enabled ? '关闭并清除跨次缓存' : '开启跨次增量下载';
        notice.textContent = transfer.failed ? '本机缓存读写失败，请检查浏览器存储权限和剩余空间。'
            : '跨次增量下载默认开启，浏览器会保存完整设置和预设，同源脚本可读取。共用设备请关闭并清除缓存。';
    }
    refresh();
    button.onclick = async () => {
        button.disabled = true;
        try {
            await transfer.persist(!transfer.enabled && !transfer.needsClear);
            if (button.isConnected) globalThis.toastr?.success?.(transfer.enabled ? '已开启跨次增量下载' : '已关闭并清除本账号的跨次缓存');
        } catch (error) {
            if (button.isConnected) globalThis.toastr?.error?.(error.message);
        } finally {
            button.disabled = false;
            refresh();
        }
    };
    view.append(button, notice);
}

export async function showStartupDetails(view, runtime, script, extensions) {
    const { cacheController, startupOptimizer } = runtime;
    view.replaceChildren();
    const copy = add(view, 'button', '复制本机排行');
    copy.type = 'button';
    copy.className = 'menu_button cla-startup-more';
    copy.disabled = true;
    add(view, 'small', '本机排行含预设名称、扩展目录和配置键，分享前请检查。「复制完整诊断」不含这些名称。');
    addTransferControl(view);
    const target = add(view, 'div', '');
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
                '以下配置未计入体积。');
            status.after(warning);
        }
        if (!stats.count && !stats.truncated) return;
        const current = rows.find(row => row.name === selected);
        let hint = current ? '当前选择 ' + selected + ' · ' + bytes(current.estimatedBytes)
            + '，其余合计 ' + bytes(stats.estimatedBytes - current.estimatedBytes) : '';
        if (id !== 'settings') {
            const large = rows.filter(row => row.estimatedBytes >= 1e6);
            if (large.length) hint += (hint ? ' · ' : '') + `≥1 MB 共 ${large.length} 项，合计 ${bytes(large.reduce((sum, row) => sum + row.estimatedBytes, 0))}`;
        }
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
    copy.disabled = false;
    copy.onclick = async () => {
        copy.disabled = true;
        try {
            const lines = Array.from(target.children, node => sectionText.get(node)?.() ?? node.textContent);
            await copyDiagnosticText(lines.join('\n'));
            if (copy.isConnected) globalThis.toastr?.success?.('已复制本机排行，含名称和配置键，分享前请检查。');
        } catch (error) {
            if (copy.isConnected) globalThis.toastr?.error?.(error.message || '复制本机排行失败');
        } finally {
            copy.disabled = false;
        }
    };
}
