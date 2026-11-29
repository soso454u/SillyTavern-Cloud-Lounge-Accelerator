import { collectMemoryDiagnostics } from '../modules/memory-diagnostics.js';
import { copyDiagnosticText } from '../modules/interaction-diagnostics.js';
import { button, element, number, pairs, size } from './resource-elements.js';

const UNAVAILABLE = '当前环境不支持';
const count = (value, capped) => value == null ? UNAVAILABLE : (capped ? '≥ ' : '') + number(value);

function samplePage(options) {
    const snapshot = collectMemoryDiagnostics({ chat: options.chat });
    snapshot.chat.rendered = document.querySelectorAll('#chat .mes[mesid]').length;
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

export function mountResourceDiagnostics(target, options, reportStatus, onRecord) {
    const { performanceDiagnostics, isBusy, getChatId } = options;
    const memory = element('div'), trend = element('div'), controls = element('div', null, 'cla-resource-toolbar');
    let snapshot, report, samples = [], timer, owned = false, disposed = false, chatId, epoch = 0;
    const recordSample = () => {
        if (isBusy()) return;
        const nextId = getChatId?.();
        if (nextId !== chatId) { epoch++; chatId = nextId; }
        const current = samplePage(options);
        if (!current.dom) return;
        samples.push({ at: Date.now(), epoch, elements: current.dom.elements, frames: current.dom.iframes, capped: current.dom.capped, heap: current.heap.usedBytes });
        if (samples.length > 8) samples.shift();
    };
    const detect = button('立即检测', () => {
        if (isBusy()) { reportStatus('请在生成、更新聊天及滚动结束后检测。'); return; }
        snapshot = samplePage(options);
        showMemory(memory, snapshot);
        reportStatus('浏览器内存诊断已更新');
    });
    const end = button('结束记录', () => { if (owned) performanceDiagnostics.stop(); });
    end.disabled = true;
    const start = button('记录 30 秒', () => {
        if (isBusy()) { reportStatus('请在生成、更新聊天及滚动结束后开始记录。'); return; }
        if (!performanceDiagnostics?.start(() => {
            clearInterval(timer);
            owned = false;
            chatId = null;
            if (disposed) return;
            report = performanceDiagnostics.report;
            start.disabled = false;
            end.disabled = true;
            showTrend(trend, report, samples);
            reportStatus('性能记录已结束');
        })) { reportStatus('当前已有性能记录，或浏览器不支持记录。'); return; }
        owned = true;
        samples = [];
        epoch = 0;
        recordSample();
        timer = setInterval(recordSample, 5000);
        start.disabled = true;
        end.disabled = false;
        reportStatus('正在记录 30 秒性能数据…');
        onRecord();
    });
    const copy = button('复制诊断', async () => {
        try {
            if (!snapshot && !report) { reportStatus('请先检测或完成一次记录。'); return; }
            await copyDiagnosticText(JSON.stringify({ memory: snapshot ?? null, performance: report ?? null, documentSamples: samples }, null, 2));
            if (!disposed) reportStatus('诊断已复制');
        } catch (error) { if (!disposed) reportStatus(error.message); }
    });
    controls.append(detect, start, end, copy);
    target.append(controls, memory, trend);
    return () => {
        disposed = true;
        clearInterval(timer);
        if (owned) performanceDiagnostics.stop();
        snapshot = report = chatId = null;
        samples = [];
    };
}
