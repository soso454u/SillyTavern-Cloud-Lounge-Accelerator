import { findPresetSections, isPresetBoundary, removeCrossed } from './preset-section-boundaries.js';

export const PRESET_GROUPS_KEY = 'cloud_lounge_accelerator_preset_groups';
export const PRESET_GROUPS_SCHEMA = 5;

function hasBody(entry) {
    return typeof entry.content === 'string' && /\S/u.test(entry.content);
}

// One active preset only. Keep primitive layout inputs, never a prompts/order
// array or editor context. Names/order/metadata are compared by value so native
// in-place edits and replacement arrays both invalidate the layout.
export class PresetLayoutCache {
    get(entries, meta, scope) {
        // Only metadata needs a structural key. On hits compare primitive
        // fields in place, without building or serializing the entire list.
        const key = JSON.stringify([scope, meta.manual, meta.names, meta.hidden, meta.automaticSubgroups, meta.autoContinue === true]);
        if (key === this.key && entries.length === this.rows.length && entries.every((entry, i) => {
            const row = this.rows[i];
            return row.identifier === entry.identifier && row.name === entry.name
                && row.marker === (entry.marker === true) && row.hasContent === hasBody(entry);
        })) return this.layout;
        const rows = entries.map(entry => ({ identifier: entry.identifier, name: entry.name,
            hasContent: hasBody(entry), marker: entry.marker === true }));
        const layout = folderLayout(rows, meta.manual, meta.names, meta.hidden, meta);
        this.key = key;
        this.rows = rows;
        this.layout = layout;
        const index = nodes => {
            const ids = [], subs = [];
            for (const node of nodes) {
                if (node.entry) ids.push(node.entry.identifier);
                else {
                    const child = index(node.children);
                    node.ids = [...child.ids, ...node.attachedIds]; node.subs = child.subs;
                    ids.push(...child.ids); subs.push(node.id, ...child.subs);
                }
            }
            return { ids, subs };
        };
        index(this.layout);
        return this.layout;
    }
    clear() { this.key = this.rows = this.layout = null; }
}

// manual: [{ start: identifier, end: identifier, name }]. Manual groups are
// metadata only; they never reorder or edit native prompt rows.
export function resolveSections(entries, manual = []) {
    const index = new Map(entries.map((entry, i) => [entry.identifier, i]));
    const auto = findPresetSections(entries);
    for (const group of manual) {
        const a = index.get(group.start), b = index.get(group.end);
        if (a === undefined || b === undefined) continue;
        auto.push({ start: Math.min(a, b), end: Math.max(a, b), name: group.name || '新分组', manual: true, rank: 3 });
    }
    return removeCrossed(auto);
}

export function folderLayout(entries, manual = [], names = {}, hidden = [], { automaticSubgroups = false, autoContinue = false } = {}) {
    const skip = new Set(hidden);
    const roots = [];
    const open = [];
    const starts = new Map();
    const markers = new Set();
    const structural = [];
    for (const section of resolveSections(entries, manual)) {
        if (!section.manual && skip.has(JSON.stringify([entries[section.start].identifier, entries[section.end].identifier]))) continue;
        while (structural.length && structural.at(-1).end < section.start) structural.pop();
        if (!section.manual && structural.some(parent => parent.manual)) continue;
        // Promote the main sections one level below a container. Deeper
        // dividers and name series stay ordinary rows, without more headers.
        if (!automaticSubgroups && !section.manual && ((section.rank === 0 && structural.length) || structural.length >= 2)) continue;
        if (section.rank > 0) structural.push(section);
        if (!section.manual && section.rank > 0) {
            markers.add(section.start);
            if (section.rank === 2) markers.add(section.end);
        } else if (section.manual) {
            if (isPresetBoundary(entries[section.start].name)) markers.add(section.start);
            if (isPresetBoundary(entries[section.end].name)) markers.add(section.end);
        }
        if (!starts.has(section.start)) starts.set(section.start, []);
        starts.get(section.start).push(section);
    }
    for (const list of starts.values()) list.sort((a, b) => b.end - a.end);
    let run = null;
    const finish = () => {
        if (!run) return;
        const { section, children } = run;
        // A parent's closing divider alone needs no additional heading.
        if (children.every(node => node.marker)) roots.push(...children);
        else {
            const sourceId = JSON.stringify([entries[section.start].identifier, entries[section.end].identifier]);
            const id = JSON.stringify([children[0].entry.identifier, children.at(-1).entry.identifier]);
            const original = section.name;
            roots.push({ id, sourceId, name: section.manual ? original : (names[sourceId] || original), original,
                manual: !!section.manual && id === sourceId, rank: id === sourceId ? section.rank : 1,
                custom: !!section.manual, attachedIds: [], total: children.filter(node => !node.marker).length, children });
        }
        run = null;
    };
    for (const [index, entry] of entries.entries()) {
        for (const section of starts.get(index) || []) {
            open.push(section);
        }
        const section = open.at(-1);
        const node = { entry, ...(markers.has(index) ? { marker: true } : {}) };
        if (run?.section !== section) finish();
        if (section) {
            run ??= { section, children: [] };
            run.children.push(node);
        } else roots.push(node);
        while (open.at(-1)?.end === index) open.pop();
    }
    finish();
    // Derive display ownership only. Keep root rows in their native position,
    // and keep the formal range ID unchanged for explicit moveEntries calls.
    let previous = null;
    let standalone = null;
    for (const node of roots) {
        if (node.children) { previous = node; standalone = null; continue; }
        const entry = node.entry;
        const hasContent = entry.hasContent ?? hasBody(entry);
        const ordinary = hasContent && !entry.marker && !node.marker && !isPresetBoundary(entry.name);
        if (ordinary) {
            node.unassigned = true;
            if (previous && autoContinue) {
                node.attachedTo = previous.id;
                previous.attachedIds.push(entry.identifier);
                previous.total++;
            }
        }
        // Independent separators describe the whole ungrouped gap, including
        // empty/native marker rows. These rows still never auto-attach.
        if ((!autoContinue && !node.marker) || (ordinary && !previous)) node.unassignedSection = standalone ??= entry.identifier;
    }
    return roots;
}
