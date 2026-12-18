// Read existing values only when requested. Names go to a local view callback,
// never to the diagnostic result. Do not invoke getters or stringify objects.
const managers = ['openai', 'textgenerationwebui', 'novel', 'kobold', 'context', 'instruct', 'sysprompt', 'reasoning'];
const privateField = /password|secret|access[_-]?token|api[_-]?key|cookie|authorization|^token$|^chat$|^messages$/i;
const data = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;
const safe = read => { try { return read(); } catch { return null; } };

// Count compact JSON string bytes without allocating an encoded copy.
// Yield even inside a single very large prompt.
function* stringBytes(value) {
    let size = 2, next = 16384;
    for (let i = 0; i < value.length; i++) {
        if (i >= next) { next += 16384; yield; }
        const c = value.charCodeAt(i);
        if (c < 32) size += [8, 9, 10, 12, 13].includes(c) ? 2 : 6;
        else if (c === 34 || c === 92) size += 2;
        else if (c < 128) size++;
        else if (c < 2048) size += 2;
        else if (c < 0xd800 || c > 0xdfff) size += 3;
        else if (value.codePointAt(i) > 0xffff) { size += 4; i++; }
        else size += 6;
    }
    return size;
}

function* keys(object) {
    if (Array.isArray(object)) {
        const length = object.length;
        for (let i = 0; i < length; i++) yield String(i);
    } else {
        for (const key in object) if (Object.hasOwn(object, key)) yield key;
    }
}

// Track ancestors only. A shared object serialized twice counts twice.
// Explicit frames let deeply nested presets finish without recursion limits.
function* sizeOf(root, result) {
    const ancestors = new WeakSet();
    const stack = [];
    let size = 0, steps = 0;
    function* enter(value) {
        if (typeof value === 'string') size += yield* stringBytes(value);
        else if (value && typeof value === 'object') {
            if (ancestors.has(value)) { result.cycles++; return; }
            ancestors.add(value);
            stack.push({ value, iterator: keys(value), first: true });
            size += 2;
        } else if (typeof value === 'number') size += Number.isFinite(value) ? String(value).length : 4;
        else size += value === false ? 5 : 4;
    }
    yield* enter(root);
    while (stack.length) {
        if (++steps % 256 === 0) yield;
        const frame = stack.at(-1);
        const next = frame.iterator.next();
        if (next.done) {
            ancestors.delete(frame.value);
            stack.pop();
            continue;
        }
        const key = next.value;
        if (privateField.test(key)) continue;
        const value = data(frame.value, key);
        const array = Array.isArray(frame.value);
        if (!array && (value === undefined || typeof value === 'function')) continue;
        if (!frame.first) size++;
        frame.first = false;
        if (!array) size += 1 + (yield* stringBytes(key));
        yield* enter(value);
    }
    return size;
}

function indexNames(names) {
    const map = new Map();
    if (names && typeof names === 'object') {
        for (const key of keys(names)) {
            const value = data(names, key);
            if (Array.isArray(names)) map.set(key, value);
            else if (typeof value === 'number' || typeof value === 'string') map.set(String(value), key);
        }
    }
    return map;
}

function* scan(id, root, names, local, result) {
    const labels = local && safe(() => indexNames(names));
    let index = -1;
    for (const key of keys(root)) {
        index++;
        if (index % 64 === 0) yield;
        if (privateField.test(key) || (id === 'settings' && key === 'extension_settings')) continue;
        try {
            const value = data(root, key);
            if (value === undefined) continue;
            const estimatedBytes = yield* sizeOf(value, result);
            result.estimatedBytes += estimatedBytes;
            result.count++;
            const item = { index, estimatedBytes };
            const largest = result.largest;
            if (largest.length < 3 || estimatedBytes > largest[2].estimatedBytes) {
                largest.push(item);
                largest.sort((a, b) => b.estimatedBytes - a.estimatedBytes);
                largest.length = Math.min(largest.length, 3);
            }
            if (local) {
                const label = labels?.get(key) ?? (Array.isArray(root) ? safe(() => data(value, 'name')) : key);
                local.push({ ...item, name: typeof label === 'string' && label ? label : '#' + index });
            }
        } catch { result.unreadable++; }
    }
}

export async function settingsFootprint(script, extensions, host = globalThis.SillyTavern, { onCategory, active = () => true } = {}) {
    const result = { source: 'live-at-export', unit: 'estimated-utf8-bytes', presets: {} };
    const context = safe(() => host?.getContext?.() ?? script?.getContext?.());
    let deadline = performance.now() + 5;
    async function measure(id, root, names, selected) {
        if (!root || typeof root !== 'object') return null;
        const stats = { count: 0, estimatedBytes: 0, largest: [], truncated: false, cycles: 0, unreadable: 0 };
        const rows = onCategory ? [] : null;
        try {
            for (const _ of scan(id, root, names, rows, stats)) {
                if (!active()) return null;
                if (performance.now() < deadline) continue;
                await new Promise(resolve => setTimeout(resolve, 0));
                if (!active()) return null;
                deadline = performance.now() + 5;
            }
        } catch { stats.truncated = true; }
        if (rows && active()) onCategory(id, stats, rows, selected);
        return stats;
    }
    result.settingsWithoutExtensions = await measure('settings', safe(() => script?.settings));
    result.extensions = await measure('extensions', extensions);
    result.characterLoading = safe(() => ({
        unshallowApi: typeof script?.unshallowCharacter === 'function',
        shallowInSample: Array.isArray(script?.characters) ? script.characters.slice(0, 64).some(item => item?.shallow === true) : null,
    }));
    for (const id of managers) {
        if (!active()) break;
        const manager = safe(() => context?.getPresetManager?.(id));
        const list = safe(() => manager?.getPresetList?.());
        result.presets[id] = await measure(id, safe(() => list?.presets), onCategory && safe(() => list?.preset_names),
            onCategory && safe(() => manager?.getSelectedPresetName?.()));
    }
    return result;
}
