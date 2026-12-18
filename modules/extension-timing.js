// Join browser timings to the host's entry tags on demand. Module imports,
// top-level work and CSS may overlap. An onload boundary precedes activate().
export function extensionTiming(diagnostics, { local = false, documentRef = globalThis.document,
    origin = globalThis.location?.origin } = {}) {
    const report = diagnostics?.report;
    const start = report?.transfers?.extensionManifests?.endMs;
    const end = report?.markers?.EXTENSION_SETTINGS_LOADED_DISPATCH_START ?? report?.markers?.SETTINGS_LOADED;
    if (!Number.isFinite(end) || !diagnostics.assets) return null;
    const groups = new Map();
    for (const tag of documentRef?.querySelectorAll?.('script[id$="-js"][src], link[id$="-css"][href]') || []) {
        let url;
        try { url = new URL(tag.src || tag.href, origin); } catch { continue; }
        if (url.origin !== origin) continue;
        const match = url.pathname.match(/^\/scripts\/extensions\/((?:third-party\/)?[^/]+)\//);
        if (!match) continue;
        const key = match[1];
        const timing = diagnostics.assets.get(url.pathname);
        const observed = diagnostics.loads?.get(tag);
        if (!timing && !observed) continue;
        if (timing && (timing[0] < (start ?? 0) || timing[0] >= end || timing[1] > end)) continue;
        if (observed && observed[0] > end) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ timing, observed });
    }
    const rows = [];
    for (const [key, tags] of groups) {
        const timed = tags.filter(tag => tag.timing);
        if (!timed.length) continue;
        const startMs = Math.min(...timed.map(tag => tag.timing[0]));
        const responseMs = Math.max(...timed.map(tag => tag.timing[1]));
        const finishMs = Math.max(responseMs, ...tags.map(tag => tag.observed?.[0] ?? 0));
        const row = {
            startMs, endMs: finishMs, spanMs: finishMs - startMs,
            entryTransferMs: responseMs - startMs,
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
        // For overlaps, the last completion borders the gap, not the last start.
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
    return { windowMs, beforeFirstMs, coveredMs, settingsSaves, uncoveredMs: windowMs === null ? null : windowMs - coveredMs, rows };
}
