import { CLIENT_VERSION } from '../client-core.js';

export const transferLabels = {
    full: '完整下载', same: '校验一致，复用本机设置', delta: '增量下载', native: '原生读取',
    pending: '读取中', cancelled: '已取消', network: '网络读取失败', http: '未收到正常设置响应',
    bypass: '请求形式或选项不适用增量协商',
    empty: '本机暂无基准', off: '跨次缓存已关闭', blocked: '无法读取缓存偏好',
    timeout: '读取本机基准超时', 'read-error': '读取本机基准失败', invalid: '本机基准无效',
    memory: '使用本页基准', disk: '使用跨次基准',
    latest: '命中最新索引', history: '命中历史索引', recovered: '已用本机分块恢复',
    attempted: '分块恢复未成功', unavailable: '无法生成分块提示',
    writing: '跨次缓存写入中', written: '跨次缓存已写入', unchanged: '内容一致，无需重写',
    skipped: '跳过过期写入', failed: '跨次缓存写入失败',
    'no-index': '服务端没有对应分块索引', 'index-changed': '服务端索引与本机基准版本不同',
    'large-change': '需传输的分块超过 80%', busy: '服务端正在处理其他压缩任务',
    encoding: '响应编码不适用', policy: '缓存或转换策略限制', format: '响应格式不适用',
    size: '响应不在 1 至 128 MiB 范围内', 'server-off': '服务端未开启增量', scope: '账号范围不匹配',
    'missing-header': '缺少增量响应标记，回退完整读取', verify: '重组或校验失败，回退完整读取',
};

// Keep the application-level decision separate from completed wire transfers.
function decisions(early, end) {
    if (!Array.isArray(early?.reads)) return [];
    const known = value => typeof value === 'string' && Object.hasOwn(transferLabels, value) ? value : undefined;
    const size = value => Number.isSafeInteger(value) && value > 0 && value <= 129 * 1024 * 1024 ? value : undefined;
    return early.reads.slice(0, 12).filter(row => Number.isFinite(row?.at) && row.at >= 0 && (!end || row.at <= end) && known(row.mode))
        .map(row => ({ at: row.at, mode: row.mode, reason: known(row.reason), base: known(row.base),
            match: known(row.match), write: known(row.write), hintBytes: size(row.hintBytes),
            reusedBytes: size(row.reusedBytes), wireBytes: size(row.wireBytes), referenceBytes: size(row.referenceBytes),
            status: Number.isInteger(row.status) ? row.status : undefined, writeFailed: row.writeFailed === true }));
}

function manifestStats(end) {
    const stats = globalThis[Symbol.for('cloudmoon.settings.v1')]?.manifests;
    if (stats && ['batches', 'supplied', 'used', 'lastUsed'].every(k => Number.isSafeInteger(stats[k]) && stats[k] >= 0)
        && (!end || stats.lastUsed <= end)) {
        const { batches, supplied, used, lastUsed } = stats;
        return { batches, supplied, used, lastUsed };
    }
}

// PerformanceResourceTiming is the only evidence of a completed body. A fetch
// caller can be recorded even when only its headers arrived before APP_READY.
function download(entry) {
    const ms = entry?.responseStart > 0 && entry.responseEnd > entry.responseStart
        ? entry.responseEnd - entry.responseStart : null;
    const wire = entry?.transferSize > 0 && entry.encodedBodySize > 0 ? entry.encodedBodySize : null;
    return { downloadMs: ms, bytesPerSecond: wire && ms ? Math.round(wire * 1000 / ms) : null };
}

export function settingsTiming(diagnostics, { local = false } = {}) {
    const report = diagnostics?.report;
    if (!report) return null;
    const entries = report.settingsResources || [];
    const calls = diagnostics.readCallers || [];
    const matches = entry => calls.filter(([at]) => Math.abs(entry.startTime - at) <= 5);
    const matched = new Set();
    function source(call) {
        if (!call) return { source: 'unknown' };
        const [, name, native] = call;
        const hint = { source: name ? 'third-party' : native ? 'native-script' : 'unknown' };
        if (local && name) {
            try { hint.name = decodeURIComponent(name); } catch { hint.name = name; }
        }
        return hint;
    }
    let extraBytes = 0, unknownBytes = 0;
    const rows = entries.map((entry, i) => {
        const { startTime, responseEnd, encodedBodySize, transferSize } = entry;
        const candidates = matches(entry);
        const call = candidates.length === 1 && entries.filter(other => Math.abs(other.startTime - candidates[0][0]) <= 5).length === 1
            ? candidates[0] : null;
        if (call) matched.add(call);
        if (i) {
            if (transferSize > 0 && encodedBodySize > 0) extraBytes += encodedBodySize;
            else unknownBytes++;
        }
        return {
            startTime, responseEnd, encodedBodySize, mode: entry.mode, ...download(entry),
            overlaps: entries.some(other => other !== entry && other.startTime < responseEnd && other.responseEnd > startTime),
            ...(!call && startTime < report.markers?.PLUGIN_ACTIVATED ? { source: 'early' } : source(call)),
        };
    });
    const unmatched = calls.filter(call => !matched.has(call)).map(call => ({ startTime: call[0], ...source(call) }));
    let previous = null;
    try {
        const [readyMs, count, bytes, first] = JSON.parse(diagnostics.previous || '[]');
        if (Number.isFinite(readyMs) && readyMs > 0) {
            previous = { readyMs, startTime: Number.isFinite(first?.startTime) ? first.startTime : null,
                count: Number.isSafeInteger(count) ? count : null,
                bytes: Number.isSafeInteger(bytes) ? bytes : null, ...download(first) };
        }
    } catch { /* Ignore old or inaccessible tab data. */ }
    const end = report.markers?.APP_READY;
    const early = globalThis[Symbol.for('cloudmoon.settings.v1')];
    return { rows, unmatched, extraBytes, unknownBytes, previous,
        decisions: decisions(early, end), manifests: manifestStats(end) };
}

export async function accelerationStatus(controller) {
    await controller?.refreshStats?.();
    return { cache: controller?.getStatus?.().cache || '未启用', settings: '酒馆原生读取' };
}

export function pageStats(controller) {
    const page = controller?.stats?.page;
    if (!page || controller.state !== 'available' || controller.stats.version !== CLIENT_VERSION
        || ![page.hits, page.misses].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    return { hits: page.hits, misses: page.misses };
}

// Only join local paths when the user requests diagnostics. Durations of
// overlapping requests are combined as intervals, never added together.
function covered(intervals, from, to) {
    let total = 0, cursor = from;
    for (const { start, end } of intervals.sort((a, b) => a.start - b.start)) {
        total += Math.max(0, Math.min(to, end) - Math.max(cursor, start));
        cursor = Math.max(cursor, end);
    }
    return total;
}

function manifestDetails(context, name, origin) {
    try {
        const manifest = context?.getExtensionManifest?.(decodeURIComponent(name));
        if (manifest) {
            const base = origin + '/scripts/extensions/' + name + '/';
            const locales = Object.values(manifest.i18n || {}).filter(file => typeof file === 'string');
            return { activate: Boolean(manifest.hooks?.activate), locales: locales.map(file => new URL(file, base).pathname) };
        }
    } catch { /* No public manifest API on older hosts. */ }
    return { activate: null, locales: [] };
}

export function extensionTiming(diagnostics, { local = false, documentRef = globalThis.document,
    origin = globalThis.location?.origin, host = globalThis.SillyTavern } = {}) {
    const report = diagnostics?.report;
    const end = report?.markers?.EXTENSION_SETTINGS_LOADED_DISPATCH_START ?? report?.markers?.SETTINGS_LOADED;
    if (!Number.isFinite(end) || !diagnostics.assets) return null;
    const start = Math.max(report.transfers?.extensionManifests?.endMs || 0, manifestStats(end)?.lastUsed || 0) || undefined;
    let context;
    try { context = host?.getContext?.(); } catch { /* Optional. */ }
    const groups = new Map();
    for (const tag of documentRef?.querySelectorAll?.('script[id$="-js"][src], link[id$="-css"][href]') || []) {
        let url;
        try { url = new URL(tag.src || tag.href, origin); } catch { continue; }
        if (url.origin !== origin) continue;
        const match = url.pathname.match(/^\/scripts\/extensions\/((?:third-party\/)?[^/]+)\//);
        if (!match) continue;
        const key = match[1];
        const asset = diagnostics.assets.get(url.pathname);
        const timing = asset?.type === 'fetch' ? null : asset;
        const observed = diagnostics.loads?.get(tag);
        if (!timing && !observed) continue;
        if (timing && (timing.start < (start ?? 0) || timing.start >= end || timing.end > end)) continue;
        if (observed && observed[0] > end) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ timing, observed, script: Boolean(tag.src) });
    }
    const rows = [], locales = [];
    for (const [key, tags] of groups) {
        const timed = tags.filter(tag => tag.timing);
        if (!timed.length) continue;
        const startMs = Math.min(...timed.map(tag => tag.timing.start));
        const responseMs = Math.max(...timed.map(tag => tag.timing.end));
        const finishMs = Math.max(responseMs, ...tags.map(tag => tag.observed?.[0] ?? 0));
        const { activate, locales: paths } = manifestDetails(context, key, origin);
        const language = paths.map(path => diagnostics.assets.get(path))
            .filter(asset => asset?.type === 'fetch' && asset.start >= (start ?? 0) && asset.end <= startMs);
        locales.push(...language);
        const dependencies = [];
        for (const [path, asset] of diagnostics.assets) {
            if (asset.type === 'script' && path.startsWith('/scripts/extensions/' + key + '/')
                && asset.start >= startMs && asset.end <= finishMs && !timed.some(tag => tag.timing === asset)) {
                dependencies.push(asset);
            }
        }
        const transfer = script => covered(timed.filter(tag => tag.script === script).map(tag => tag.timing), startMs, finishMs);
        const row = {
            startMs, endMs: finishMs, spanMs: finishMs - startMs,
            entryTransferMs: responseMs - startMs,
            scriptMs: transfer(true), styleMs: transfer(false),
            dependencyMs: covered(dependencies, startMs, finishMs),
            localeMs: covered(language, start ?? 0, startMs),
            repeatedPaths: timed.filter(tag => tag.timing.count > 1).length,
            activationDeclared: activate,
            loadObserved: tags.every(tag => tag.observed && tag.timing),
            failed: tags.some(tag => tag.observed?.[1]),
        };
        if (local) {
            try { row.name = decodeURIComponent(key); } catch { row.name = key; }
        }
        rows.push(row);
    }
    rows.sort((a, b) => a.startMs - b.startMs);
    let last = start ?? rows[0]?.startMs ?? end;
    let coveredMs = 0, latest;
    const beforeFirstMs = start == null || !rows.length ? null : rows[0].startMs - start;
    for (const [index, row] of rows.entries()) {
        row.index = index;
        row.gapAfterMs = 0;
        if (latest && row.startMs > last) latest.gapAfterMs = row.startMs - last;
        coveredMs += Math.max(0, row.endMs - Math.max(last, row.startMs));
        if (row.endMs >= last) {
            last = row.endMs;
            latest = row;
        }
    }
    if (latest) latest.gapAfterMs = end - last;
    const windowMs = Number.isFinite(start) && end >= start ? end - start : null;
    const settingsSaves = diagnostics.saves?.map(([startMs, endMs]) => ({ startMs, endMs }));
    const uncoveredMs = windowMs === null ? null : windowMs - coveredMs;
    let localeOutsideEntriesMs = beforeFirstMs ? covered(locales, start, start + beforeFirstMs) : 0;
    for (const row of rows) {
        row.gapLocaleMs = covered(locales, row.endMs, row.endMs + row.gapAfterMs);
        localeOutsideEntriesMs += row.gapLocaleMs;
    }
    return { windowMs, beforeFirstMs, coveredMs, settingsSaves, uncoveredMs, localeOutsideEntriesMs, rows };
}

export function readyTiming(report) {
    const start = report?.markers?.APP_READY_DISPATCH_START;
    const end = report?.markers?.APP_READY_DISPATCH_END;
    if (!(end >= start)) return null;
    const rows = [];
    for (const path of ['/api/chats/recent', '/scripts/templates/welcomePanel.html', '/api/characters/get',
        '/api/chats/get', '/api/chats/group/get', '/api/settings/save']) {
        const t = report.transfers?.[path];
        // A multi-request envelope would count idle time as transfer time.
        if (t?.count !== 1 || t.startMs < start || t.endMs > end) continue;
        rows.push({ path, start: t.startMs, end: t.endMs, waitMs: t.slowest?.waitMs, downloadMs: t.slowest?.downloadMs,
            sources: report.requestStats?.[path]?.sources });
    }
    const durationMs = end - start;
    return { durationMs, uncoveredMs: durationMs - covered(rows, start, end), rows };
}
