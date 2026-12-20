import { CLIENT_VERSION } from '../client-core.js';

export async function accelerationStatus(controller) {
    const latest = await controller?.refreshStats?.();
    const stats = latest?.version === CLIENT_VERSION ? latest : null;
    const path = { br: '云月大窗口 Brotli（16 MiB）', route: '云月接口，未确认大窗口编码',
        native: '原生读取', refused: '接口拒绝请求，未重试', fallback: '已回退原生读取' }[stats?.settings];
    const cache = controller?.getStatus?.().cache || '未启用';
    const settings = path || (stats?.compression ? '已就绪，本页无分流记录。下次正常打开首页时自动尝试'
        : controller?.health?.settingsCompression === false ? '服务端未提供压缩接口'
            : stats ? '当前 Worker 未启用压缩' : '未确认启用');
    return { cache, settings };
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
    const start = report?.transfers?.extensionManifests?.endMs;
    const end = report?.markers?.EXTENSION_SETTINGS_LOADED_DISPATCH_START ?? report?.markers?.SETTINGS_LOADED;
    if (!Number.isFinite(end) || !diagnostics.assets) return null;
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
