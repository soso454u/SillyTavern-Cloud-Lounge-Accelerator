import { button, date, element, icon, note, number, pairs, size, toolbar } from './resource-elements.js';
import { CATEGORIES, heading } from './resource-catalog.js';

const CATEGORY_COLORS = ['var(--SmartThemeQuoteColor)', 'var(--SmartThemeEmColor)', 'var(--SmartThemeBodyColor)'];

const UNAVAILABLE = '当前环境不支持';

function scanStorage(panel, render) {
    return panel.run(async (signal, current) => {
        panel.client.checkIdle();
        await panel.getAccess(signal);
        panel.report('正在扫描文件元数据…');
        await panel.client.scan({ mode: 'overview' }, signal, progress => {
            if (!current()) return;
            panel.overview = progress;
            panel.lastScanAt = progress.at;
            panel.report(`${progress.done ? '扫描结束' : '扫描中'} · 已检查 ${number(progress.visited)} 项`);
            if (progress.done) render();
        });
    });
}

export function mountOverview(panel) {
    const output = element('div');
    const scan = button('扫描存储', () => scanStorage(panel, () => renderOverview(panel, output)));
    const stop = button('停止扫描', () => {
        if (!panel.work) return;
        panel.cancelWork();
        if (panel.overview && !panel.overview.done) panel.overview = { ...panel.overview, partial: true };
        renderOverview(panel, output);
        panel.report('已停止，已返回的扫描结果已保留。');
    });
    const system = button('查看服务器资源', () => panel.run(async (signal, current) => {
        const access = await panel.getAccess(signal);
        if (!access.admin) throw new Error('服务器资源限管理员查看。');
        const result = await panel.client.request('/system', { signal });
        if (!current()) return;
        panel.system = result;
        renderOverview(panel, output);
        panel.report('服务器资源已更新');
    }));
    const presets = button('OpenAI 预设管理', () => panel.choose('presets'));
    panel.main.append(toolbar(scan, stop, system, presets), output);
    renderOverview(panel, output);
}

function renderOverview(panel, output) {
    const previousRankings = [...output.querySelectorAll('.cla-resource-ranking')];
    const openRankings = previousRankings.length
        ? new Set(previousRankings.filter(details => details.open).map(details => details.dataset.kind)) : panel.openRankings;
    output.replaceChildren();
    const strip = element('div', null, 'cla-resource-storage-strip');
    renderStorageSummary(panel, strip, () => scanStorage(panel, () => renderOverview(panel, output)));
    output.append(strip);
    const result = panel.overview;
    if (result) {
        const summary = element('div', null, 'cla-resource-overview-grid');
        const storage = element('section'), breakdown = element('section');
        storage.append(heading('目录占用'),
            note(`扫描时间 ${date(result.at)}${result.partial || !result.done ? ' · 部分结果' : ''} · 跳过 ${number(result.skipped)} 项。容量按普通文件统计。`),
            pairs(Object.entries(result.totals).map(([id, value]) => [panel.rootName(id), `${size(value.size)} 逻辑大小 · ${size(value.allocated)} 分配块`])),
            pairs([['可安全清理估计', `${number(result.safe.files)} 项 · ${size(result.safe.size)} 逻辑大小`]]));
        if (result.stale) storage.append(note('文件可能已变更，容量仍为上次扫描的数据。'));
        const categories = Object.entries(result.categories).sort(([, a], [, b]) => b.size - a.size);
        const total = categories.reduce((sum, [, value]) => sum + value.size, 0);
        const distribution = element('div', null, 'cla-resource-distribution');
        distribution.setAttribute('aria-label', '文件逻辑大小分布');
        categories.forEach(([key, value], index) => {
            if (!value.size) return;
            const part = element('span');
            part.style.flexGrow = String(value.size / total);
            part.style.background = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
            part.title = `${CATEGORIES[key]} · ${size(value.size)}`;
            distribution.append(part);
        });
        breakdown.append(heading('分类占用'), distribution,
            pairs(categories.map(([key, value]) => [CATEGORIES[key], `${size(value.size)} · 分配块 ${size(value.allocated)}`])));
        summary.append(storage, breakdown);
        output.append(summary);
        const rankings = element('div', null, 'cla-resource-overview-grid cla-resource-rankings');
        for (const [title, entries, directories] of [['大文件', result.files, false], ['大目录', result.directories, true]]) {
            const details = element('details', null, 'cla-resource-ranking');
            details.dataset.kind = directories ? 'folders' : 'files';
            details.open = openRankings?.has(details.dataset.kind) ?? false;
            const toggle = element('summary');
            toggle.append(icon(directories ? 'folder' : 'file'), element('strong', title), icon('chevronDown'));
            details.append(toggle);
            const list = element('div', null, 'cla-resource-rank');
            if (!entries.length) list.append(note(directories ? '暂无目录' : '暂无文件'));
            for (const item of entries) {
                const name = item.displayName || item.path.split('/').at(-1) || panel.rootName(item.root);
                const location = item.path ? `${panel.rootName(item.root)}/${item.path}` : panel.rootName(item.root);
                const control = button('', () => {
                    panel.fileState = { ...panel.fileState, root: item.root,
                        path: directories ? item.path : item.path.split('/').slice(0, -1).join('/'),
                        q: directories ? '' : item.path.split('/').at(-1), min: '', category: '', page: 0 };
                    panel.choose('files');
                });
                const description = element('span', null, 'cla-resource-rank-name');
                description.append(element('strong', name), element('small', location));
                control.append(description, element('span', size(item.size), 'cla-resource-rank-size'));
                list.append(control);
            }
            details.append(list);
            rankings.append(details);
        }
        output.append(rankings);
    }
    if (!result && panel.lastScanAt) output.append(note(`上次扫描 ${date(panel.lastScanAt)}。点击「扫描存储」更新统计。`));
    if (panel.system) {
        const { disks, system } = panel.system;
        output.append(heading('服务器可见文件系统'));
        if (system.container) output.append(note('检测到容器环境。磁盘数据来自容器可见文件系统，系统内存视图与容器限制分别显示。'));
        for (const disk of disks) {
            const progress = element('progress');
            progress.max = disk.total || 1;
            progress.value = disk.used ?? 0;
            progress.hidden = disk.total == null;
            progress.setAttribute('aria-label', disk.label);
            output.append(pairs([[disk.label, `总计 ${size(disk.total)} · 已用 ${size(disk.used)} · 可用 ${size(disk.available)}${disk.total ? ' · ' + Math.round(disk.used / disk.total * 100) + '%' : ''}`]]), progress);
        }
        output.append(heading('服务器与 Node.js 进程'), pairs([
            ['CPU 核心 / 进程可用并行度', `${number(system.cores)} / ${number(system.availableCores)}`],
            ['系统负载 1 / 5 / 15 分钟', system.load?.map(value => value.toFixed(2)).join(' / ') ?? UNAVAILABLE],
            ['物理内存 总计 / 已用 / 可用', [system.memory.total, system.memory.used, system.memory.available].map(size).join(' / ')],
            ['Swap 已用 / 总计', [system.swap.used, system.swap.total].map(size).join(' / ')],
            ...(system.container ? [['容器内存 已用 / 限制', [system.cgroup.used, system.cgroup.limit].map(size).join(' / ')]] : []),
            ['Node.js RSS', size(system.process.rss)],
            ['Node.js Heap Used / Total', `${size(system.process.heapUsed)} / ${size(system.process.heapTotal)}`],
            ['Node.js External / ArrayBuffers', `${size(system.process.external)} / ${size(system.process.arrayBuffers)}`],
            ['服务运行时间', `${number(Math.floor(system.process.uptime / 60))} 分钟`],
        ]));
    }
}

function renderStorageSummary(panel, target, scanStorage) {
    target.replaceChildren();
    const result = panel.overview;
    const categories = Object.entries(result?.categories ?? {}).sort(([, a], [, b]) => b.size - a.size);
    const total = categories.reduce((sum, [, value]) => sum + value.size, 0);
    const usage = element('section', null, 'cla-resource-usage');
    const title = toolbar(element('strong', '存储使用情况'), element('span', result ? `${size(total)}${result.done ? '' : ' · 部分'}` : '尚未扫描'));
    const distribution = element('div', null, 'cla-resource-distribution');
    distribution.setAttribute('aria-label', '扫描文件容量分布');
    for (const [index, [key, value]] of categories.entries()) {
        if (!value.size) continue;
        const part = element('span');
        part.style.flexGrow = String(value.size / (total || 1));
        part.style.background = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
        part.title = `${CATEGORIES[key]} · ${size(value.size)}`;
        distribution.append(part);
    }
    const legend = element('div', null, 'cla-resource-legend');
    if (result) {
        for (const [key, value] of categories.slice(0, 4)) legend.append(element('small', `${CATEGORIES[key]} ${size(value.size)}`));
        legend.title = `扫描时间 ${date(result.at)}${result.done ? '' : ' · 部分结果'}`;
    } else legend.append(element('small', '按需扫描，查看真实容量分布'));
    const scan = button(result ? '更新统计' : '扫描存储', scanStorage);
    title.append(scan);
    usage.append(title, distribution, legend);
    target.append(usage);
    for (const key of ['images', 'chats', 'characters', 'worlds']) {
        const metric = element('section', null, 'cla-resource-metric');
        const label = element('span');
        label.append(icon(key), document.createTextNode(CATEGORIES[key]));
        metric.append(label, element('strong', result ? size(result.categories?.[key]?.size ?? 0) : '—'));
        target.append(metric);
    }
}
