import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { button, element, number, pairs, size } from './resource-elements.js';

const UNAVAILABLE = '当前环境不支持';
const count = (value, capped) => value == null ? UNAVAILABLE : (capped ? '≥ ' : '') + number(value);

function samplePage(options, collectMemoryDiagnostics) {
    const snapshot = collectMemoryDiagnostics({ chat: options.chat });
    snapshot.chat.rendered = document.querySelectorAll('#chat .mes[mesid]').length;
    snapshot.lifecycle = options.getLifecycleDiagnostics?.() ?? null;
    return snapshot;
}

function showMemory(target, snapshot) {
    const { heap, dom, embedded, chat, regions } = snapshot;
    const frames = embedded.filter(frame => frame.access === 'same-origin');
    target.replaceChildren(element('h3', '浏览器页面快照'), pairs([
        ['JavaScript 堆估计 已用 / 已分配', heap.usedBytes == null ? UNAVAILABLE : `${size(heap.usedBytes)} / ${size(heap.allocatedBytes)}`],
        ['聊天消息 / 已渲染', `${number(chat.messages)} / ${number(chat.rendered)}`],
        ['页面 DOM 元素', count(dom?.elements, dom?.capped)],
        ['iframe / 可访问样本', `${count(dom?.iframes, dom?.capped)} / ${number(frames.length)}`],
        ['iframe 样本 DOM 元素', frames.length ? count(frames.reduce((sum, frame) => sum + frame.elements, 0), frames.some(frame => frame.capped)) : '—'],
        ['图片 / GIF', `${count(dom?.images, dom?.capped)} / ${count(dom?.gifImages, dom?.capped)}`],
        ['图片解码规模（像素 × 4 字节估计）', dom ? (dom.capped ? '≥ ' : '') + size(dom.decodedImagePixels * 4) : UNAVAILABLE],
        ['正在运行的动画', number(dom?.animations?.running)],
        ['正在播放的音视频', count(dom?.playingMedia, dom?.capped)],
        ['聊天数据样本', chat.data ? `最近 ${chat.sampledMessages} 条 · ${count(chat.data.stringChars, chat.data.capped)} 个字符串字符` : UNAVAILABLE],
    ]), element('h3', '界面区域 DOM 元素'), pairs(Object.entries({
        chat: '聊天', worldInfo: '世界书', presets: '预设', regex: '正则', extensions: '扩展设置', openDialogs: '打开的弹窗',
    }).map(([key, label]) => [label, regions?.[key] ? count(regions[key].elements, regions[key].capped) : '未加载'])));
    target.append(element('p', '浏览器堆、DOM 和解码规模分别统计。采样到达上限时显示下限。', 'cla-resource-note'));
}

function showTrend(target, report, samples) {
    if (!report) return;
    const scroll = report.interactions.filter(item => item.operation === 'chat-scroll');
    const stages = report.heapStages.filter(stage => Number.isFinite(stage.usedBytes));
    const peak = Math.max(1, ...stages.map(stage => stage.usedBytes));
    const chart = element('div', null, 'cla-resource-chart');
    chart.setAttribute('aria-label', 'JavaScript 堆估计变化趋势');
    for (const stage of stages) {
        const column = element('div');
        const fill = element('span');
        fill.style.height = `${Math.max(3, stage.usedBytes / peak * 100)}%`;
        const label = `${Math.round(stage.atMs / 1000)} 秒，${size(stage.usedBytes)}`;
        column.title = label;
        column.setAttribute('aria-label', label);
        column.append(fill);
        chart.append(column);
    }
    const supported = type => report.supported.includes(type);
    const blockingTimes = report.longAnimationFrames.map(frame => frame.blockingMs).filter(Number.isFinite);
    const lastGeneration = report.generations.at(-1);
    const history = report.interactions.filter(item => item.operation === 'history-loaded' && Number.isFinite(item.domUpdateMs));
    const swipes = report.interactions.filter(item => item.operation === 'message-swiped');
    const lastDocument = samples.at(-1);
    const stageText = lastGeneration?.stages.map(stage => `${({
        'generation-started': '生成开始', 'first-token': '首字', 'message-received': '收到消息', 'message-rendered': '渲染完成',
        'dom-committed': '正文插入', 'render-settled': '渲染稳定', 'generation-ended': '生成结束',
    })[stage.stage] ?? stage.stage} ${stage.atMs} ms`).join(' · ');
    target.replaceChildren(element('h3', `性能记录 · ${(report.sampledMs / 1000).toFixed(1)} 秒`),
        ...(stages.length ? [chart, element('p', `JS 堆估计 ${size(stages[0].usedBytes)} → ${size(stages.at(-1).usedBytes)} · 峰值 ${size(peak)}`, 'cla-resource-note')] : []),
        pairs([
            ['长任务 / 最长', supported('longtask') ? `${report.longTasks.length} 次 · ${Math.max(0, ...report.longTasks.map(task => task.durationMs))} ms` : UNAVAILABLE],
            ['长动画帧 / 最大阻塞', supported('long-animation-frame') ? `${report.longAnimationFrames.length} 次 · ${blockingTimes.length ? Math.max(...blockingTimes) + ' ms' : '—'}` : UNAVAILABLE],
            ['聊天滚动 / 最大事件间隔', scroll.length ? `${scroll.length} 段 · ${Math.max(0, ...scroll.map(item => item.maxEventGapMs ?? 0))} ms` : '未记录到滚动'],
            ['历史加载 / 点击至原生事件最长', history.length ? `${history.length} 次 · ${Math.max(...history.map(item => item.domUpdateMs))} ms` : '未记录到点击后的加载事件'],
            ['Swipe 原生事件 / 至后续帧最长', swipes.length ? `${swipes.length} 次 · ${Math.max(...swipes.map(item => item.nextFrameMs))} ms` : '未记录到 Swipe'],
            ['最近采样 DOM / 图片', lastDocument ? `${count(lastDocument.elements, lastDocument.capped)} / ${count(lastDocument.images, lastDocument.capped)}` : UNAVAILABLE],
            ['生成与渲染', stageText || '未记录到生成'],
        ]));
    const evidence = [];
    const recent = samples.slice(-3);
    const steady = recent.length === 3 && recent.every(item => item.epoch === recent[0].epoch && !item.capped);
    if (steady && recent[0].elements < recent[1].elements && recent[1].elements < recent[2].elements) {
        evidence.push(`同一聊天的 DOM 连续三次增加（${recent.map(item => item.elements).join(' → ')}）。可对照界面区域计数检查聊天节点及扩展面板。`);
    }
    if (steady && recent[0].frames < recent[1].frames && recent[1].frames < recent[2].frames) {
        evidence.push(`iframe 连续三次增加（${recent.map(item => item.frames).join(' → ')}）。可检查嵌入消息切换后的卸载情况。`);
    }
    const baselines = samples.filter((item, index) => index === 0 || item.epoch !== samples[index - 1].epoch).slice(-3);
    if (baselines.length === 3 && baselines.every(item => Number.isFinite(item.heap))
        && baselines[1].heap - baselines[0].heap > 1048576 && baselines[2].heap - baselines[1].heap > 1048576) {
        evidence.push(`聊天切换后的空闲堆采样为 ${baselines.map(item => size(item.heap)).join(' → ')}。可重复切换同样的聊天，比较下一次记录及缓存回落情况。`);
    }
    const recentTasks = report.longTasks.slice().sort((a, b) => a.atMs - b.atMs);
    if (recentTasks.some((task, index) => index >= 2 && task.atMs - recentTasks[index - 2].atMs <= 1000)) {
        evidence.push('记录中有 1 秒内至少 3 个长任务。可在复现时对照滚动和流式渲染阶段定位阻塞。');
    }
    if (evidence.length) {
        const list = element('ul');
        list.append(...evidence.map(item => element('li', item)));
        target.append(element('h3', '观测到的变化'), list);
    }
}

const RUN_KEY = 'cla-runtime-sample';

function previousRun() {
    try { return JSON.parse(sessionStorage.getItem(RUN_KEY)); } catch { return null; }
}

async function sampleRun(client, signal) {
    const previous = previousRun();
    const page = Math.round(performance.timeOrigin);
    const navigation = performance.getEntriesByType?.('navigation')?.[0]?.type ?? null;
    let server, network = 'reachable';
    try { server = await client.request('/runtime', { signal }); }
    catch (error) {
        signal.throwIfAborted();
        network = error.status ? 'endpoint-unavailable' : navigator.onLine === false ? 'offline' : 'no-response';
    }
    let settingsRetries = null;
    try {
        const value = Number(sessionStorage.getItem('reloads') || 0);
        if (Number.isInteger(value) && value >= 0 && value <= 5) settingsRetries = value;
    } catch { /* Session storage may be disabled. */ }
    const current = { page, navigation, settingsRetries, sampledAt: Date.now(), server: server?.boot ?? null, serverStartedAt: server?.startedAt ?? null };
    try { sessionStorage.setItem(RUN_KEY, JSON.stringify({ ...current, server: current.server ?? previous?.server ?? null })); } catch { /* Private storage may be disabled. */ }
    return {
        ...current, network,
        pageChanged: previous?.page == null ? null : previous.page !== page,
        serverChanged: previous?.server && current.server ? previous.server !== current.server : null,
    };
}

function showRun(target, run) {
    const changed = value => value == null ? '缺少可对照采样' : value ? '标识已变化' : '标识相同';
    target.replaceChildren(pairs([
        ['页面会话', changed(run.pageChanged)],
        ['浏览器导航类型', ({ reload: '重载', navigate: '导航', back_forward: '前进或后退' })[run.navigation] ?? UNAVAILABLE],
        ['原生设置加载重试计数', run.settingsRetries ?? UNAVAILABLE],
        ['服务端进程', changed(run.serverChanged)],
        ['服务端启动时间', run.serverStartedAt == null ? UNAVAILABLE : new Date(run.serverStartedAt).toLocaleString()],
        ['本次接口连通性', ({ reachable: '已响应', offline: '浏览器报告离线', 'no-response': '未收到响应', 'endpoint-unavailable': '接口不可用' })[run.network]],
    ]), element('p', '异常退出、OOM 或进程管理器重启需要核对浏览器、系统或服务端日志。', 'cla-resource-note'));
}

export function mountResourceDiagnostics(target, options, reportStatus, onRecord) {
    const { performanceDiagnostics, isBusy, getChatId, resourceClient } = options;
    const memory = element('div'), trend = element('div'), controls = element('div', null, 'cla-resource-toolbar');
    const runView = element('div');
    let run, runController;
    let snapshot, report, samples = [], owned = false, disposed = false, chatId, epoch = 0;
    const recordSample = collectDocumentCounts => ({ usedBytes }) => {
        if (disposed || isBusy()) return;
        const nextId = getChatId?.();
        if (nextId !== chatId) { epoch++; chatId = nextId; }
        const current = collectDocumentCounts();
        if (!current) return;
        samples.push({
            at: Date.now(), epoch, elements: current.elements, frames: current.iframes,
            images: current.images, capped: current.capped, heap: usedBytes,
            lifecycle: options.getLifecycleDiagnostics?.() ?? null,
        });
    };
    const detect = button('立即检测', async () => {
        if (isBusy()) { reportStatus('请在生成、更新聊天及滚动结束后检测。'); return; }
        detect.disabled = true;
        try {
            const { collectMemoryDiagnostics } = await import('../modules/memory-diagnostics.js');
            if (disposed) return;
            if (isBusy()) { reportStatus('请在生成、更新聊天及滚动结束后检测。'); return; }
            snapshot = samplePage(options, collectMemoryDiagnostics);
            showMemory(memory, snapshot);
            reportStatus('浏览器内存诊断已更新');
        } catch (error) {
            if (!disposed) reportStatus(error.message);
        } finally {
            detect.disabled = false;
        }
    });
    const end = button('结束记录', () => { if (owned) performanceDiagnostics.stop(); });
    end.disabled = true;
    const start = button('记录 30 秒', async () => {
        if (isBusy()) { reportStatus('请在生成、更新聊天及滚动结束后开始记录。'); return; }
        if (!performanceDiagnostics || performanceDiagnostics.active) {
            reportStatus('当前已有性能记录，或浏览器不支持记录。');
            return;
        }
        start.disabled = true;
        try {
            const { collectDocumentCounts } = await import('../modules/memory-diagnostics.js');
            if (disposed) return;
            samples = [];
            epoch = 0;
            const canStart = () => !disposed && !isBusy();
            const started = canStart() && await performanceDiagnostics.start(() => {
                owned = false;
                chatId = null;
                if (disposed) return;
                report = performanceDiagnostics.report;
                start.disabled = false;
                end.disabled = true;
                showTrend(trend, report, samples);
                reportStatus('性能记录已结束');
            }, { canStart, onSample: recordSample(collectDocumentCounts) });
            if (!started) {
                if (!disposed) reportStatus('当前无法开始性能记录，请稍后再试。');
                return;
            }
            owned = true;
            end.disabled = false;
            reportStatus('正在记录 30 秒性能数据…');
            onRecord();
        } catch (error) {
            if (!disposed) reportStatus(error.message);
        } finally {
            if (!disposed && !owned) start.disabled = false;
        }
    });
    const checkRun = button('核对页面与服务端会话', async () => {
        runController?.abort();
        const controller = runController = new AbortController();
        const timeout = setTimeout(() => controller.abort('timeout'), 5000);
        checkRun.disabled = true;
        try {
            run = await sampleRun(resourceClient, controller.signal);
            if (!disposed) showRun(runView, run);
        } catch (error) {
            if (!disposed && controller.signal.reason === 'timeout') reportStatus('服务端诊断在 5 秒内未响应。');
            else if (!controller.signal.aborted && !disposed) reportStatus(error.message);
        } finally {
            clearTimeout(timeout);
            if (!disposed && runController === controller) {
                runController = null;
                checkRun.disabled = false;
            }
        }
    });
    const copy = button('复制内存诊断', async () => {
        try {
            if (!snapshot && !report && !run) { reportStatus('请先检测或完成一次记录。'); return; }
            await copyDiagnosticText(JSON.stringify({ memory: snapshot ?? null, performance: report ?? null, runtime: run ?? null, documentSamples: samples }, null, 2));
            if (!disposed) reportStatus('诊断已复制');
        } catch (error) { if (!disposed) reportStatus(error.message); }
    });
    let presetDebug = options.getLifecycleDiagnostics?.()?.preset?.debug === true;
    const debugPreset = button(presetDebug ? '关闭预设生命周期调试' : '开启预设生命周期调试', () => {
        const report = options.setPresetDebug?.(!presetDebug);
        if (!report) { reportStatus('请先开启预设条目分类与操作。'); return; }
        presetDebug = !presetDebug;
        debugPreset.textContent = presetDebug ? '关闭预设生命周期调试' : '开启预设生命周期调试';
        reportStatus(presetDebug ? '预设调试已开启。切换页面后点击检测或复制内存诊断查看累计计数。' : '预设调试已关闭');
    });
    controls.append(detect, start, end, checkRun, copy, debugPreset);
    target.append(controls, memory, trend, runView);
    return () => {
        disposed = true;
        runController?.abort();
        runController = run = null;
        if (owned) performanceDiagnostics.stop();
        snapshot = report = chatId = null;
        samples = [];
    };
}
