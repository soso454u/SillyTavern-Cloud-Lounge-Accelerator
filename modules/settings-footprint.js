// Read existing values only when requested. Names go to a local view callback,
// never to the diagnostic result. Do not invoke getters or stringify objects.
const managers = ['openai', 'textgenerationwebui', 'novel', 'kobold', 'context', 'instruct', 'sysprompt', 'reasoning'];
const EXTENSION_BUDGET_MS = 250;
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

// Count each occurrence, but reuse completed subtrees within this category.
// Explicit frames let deeply nested presets finish without recursion limits.
function* sizeOf(root, result, sizes, quickReply = false) {
    if (quickReply && root && typeof root === 'object') root = yield* quickReplyData(root);
    const ancestors = new WeakSet();
    const stack = [];
    let size = 0, steps = 0, backEdges = 0;
    function* enter(value) {
        if (typeof value === 'string') size += yield* stringBytes(value);
        else if (value && typeof value === 'object') {
            if (ancestors.has(value)) {
                result.cycles++;
                if (stack.at(-1).value !== value) backEdges++;
                return;
            }
            const cached = sizes.get(value);
            if (cached !== undefined) { size += cached; return; }
            ancestors.add(value);
            stack.push({ value, iterator: keys(value), first: true, start: size, backEdges });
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
            if (!Number.isSafeInteger(size)) throw new RangeError('Invalid byte estimate');
            // Multi-object cycles depend on which node was visited first.
            if (frame.backEdges === backEdges) sizes.set(frame.value, size - frame.start);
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

// Native QuickReplyConfig and QuickReplySetLink serialize only setList and
// { set: name, isVisible }. Never walk a live set, its DOM or its callbacks.
function* quickReplyData(root) {
    const config = data(root, 'config');
    if (!config || !Array.isArray(data(config, 'setList'))) return root;
    let steps = 0;
    function* links(list) {
        const setList = [];
        const length = list.length;
        for (let i = 0; i < length; i++) {
            if (++steps % 128 === 0) yield;
            const link = data(list, i);
            if (!link) continue;
            const set = data(link, 'set');
            const name = typeof set === 'string' ? set : set && data(set, 'name');
            if (typeof name === 'string') setList.push({ set: name, isVisible: data(link, 'isVisible') });
        }
        return { setList };
    }
    const value = { config: yield* links(data(config, 'setList')) };
    for (const key of ['isEnabled', 'isCombined', 'isPopout', 'showPopoutButton']) value[key] = data(root, key);
    const characters = data(root, 'characterConfigs');
    if (characters && typeof characters === 'object') {
        value.characterConfigs = Object.create(null);
        for (const key of keys(characters)) {
            if (++steps % 128 === 0) yield;
            if (privateField.test(key)) continue;
            const row = data(characters, key);
            const list = row && data(row, 'setList');
            if (Array.isArray(list) && list.length) value.characterConfigs[key] = yield* links(list);
        }
    }
    return value;
}

function* indexNames(names) {
    const map = new Map();
    let steps = 0;
    if (names && typeof names === 'object') {
        for (const key of keys(names)) {
            if (++steps % 256 === 0) yield;
            const value = data(names, key);
            if (Array.isArray(names)) map.set(key, value);
            else if (typeof value === 'number' || typeof value === 'string') map.set(String(value), key);
        }
    }
    return map;
}

function* extensionBytes(value, result, sizes, key) {
    const end = performance.now() + EXTENSION_BUDGET_MS;
    const work = sizeOf(value, result, sizes, key === 'quickReplyV2');
    while (performance.now() < end) {
        const step = work.next();
        if (performance.now() >= end) break;
        if (step.done) return step.value;
        yield key;
    }
    return null;
}

function* scan(id, root, names, local, result, skipped) {
    const sizes = new WeakMap();
    let labels;
    if (local) {
        try { labels = yield* indexNames(names); } catch { /* Fall back to entry names. */ }
    }
    let index = -1;
    for (const key of keys(root)) {
        index++;
        if (index % 64 === 0) yield;
        if (privateField.test(key) || (id === 'settings' && key === 'extension_settings')) continue;
        try {
            const value = data(root, key);
            if (value === undefined) continue;
            const estimatedBytes = id === 'extensions'
                ? yield* extensionBytes(value, result, sizes, key)
                : yield* sizeOf(value, result, sizes);
            if (estimatedBytes === null) {
                skipped.push(key);
                yield;
                continue;
            }
            if (!Number.isSafeInteger(result.estimatedBytes + estimatedBytes)) { result.unreadable++; continue; }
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

export async function settingsFootprint(script, extensions, host = globalThis.SillyTavern, {
    onCategory, onProgress, active = () => true, timeoutMs = 8000,
} = {}) {
    const result = { source: 'live-at-export', unit: 'estimated-utf8-bytes', presets: {} };
    const start = performance.now();
    const expires = start + timeoutMs;
    const context = safe(() => host?.getContext?.() ?? script?.getContext?.());
    let deadline = start + 5, position = 0;
    async function measure(id, root, names, selected) {
        if (!active() || result.timedOut) return null;
        onProgress?.(id, ++position, managers.length + 2);
        if (!root || typeof root !== 'object') return null;
        const stats = { count: 0, estimatedBytes: 0, largest: [], truncated: false, cycles: 0, unreadable: 0 };
        const rows = onCategory ? [] : null;
        const skipped = [];
        try {
            for (const key of scan(id, root, names, rows, stats, skipped)) {
                if (!active()) return null;
                let now = performance.now();
                if (now >= deadline && now < expires) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    if (!active()) return null;
                    now = performance.now();
                    deadline = now + 5;
                }
                if (now >= expires) {
                    if (key !== undefined) skipped.push(key);
                    result.timedOut = id;
                    stats.truncated = true;
                    break;
                }
            }
        } catch { stats.truncated = result.failed = true; }
        if (skipped.length) {
            stats.timedOutCount = skipped.length;
            stats.truncated = true;
        }
        if (rows && active()) onCategory(id, stats, rows, selected, skipped);
        return stats;
    }
    result.characterLoading = safe(() => ({
        unshallowApi: typeof script?.unshallowCharacter === 'function',
        shallowInSample: Array.isArray(script?.characters) ? script.characters.slice(0, 64).some(item => item?.shallow === true) : null,
    }));
    for (const id of managers) {
        if (result.timedOut || !active()) break;
        const manager = safe(() => context?.getPresetManager?.(id));
        const list = safe(() => manager?.getPresetList?.());
        result.presets[id] = await measure(id, safe(() => list?.presets), onCategory && safe(() => list?.preset_names),
            onCategory && safe(() => manager?.getSelectedPresetName?.()));
    }
    result.settingsWithoutExtensions = await measure('settings', safe(() => script?.settings));
    result.extensions = await measure('extensions', extensions);
    return result;
}

// One running scan per runtime. Only the anonymous result survives completion,
// and it is reusable only while the corresponding ranking is still open.
const jobs = new WeakMap();

export function sharedSettingsFootprint(runtime, script, extensions, view) {
    let job = jobs.get(runtime);
    if (job?.finished) {
        if (!view && job.target?.deref()?.isConnected) return job.promise;
        job = null;
    }
    if (!job) {
        job = { categories: [] };
        jobs.set(runtime, job);
        job.promise = Promise.resolve().then(() => settingsFootprint(script, extensions, globalThis.SillyTavern, {
            active: () => job.copy || job.view?.target.isConnected,
            onProgress(...args) {
                job.progress = args;
                if (job.view?.target.isConnected) job.view.onProgress(...args);
            },
            onCategory(...args) {
                job.categories.push(args);
                if (job.view?.target.isConnected) job.view.onCategory(...args);
            },
        })).catch(() => ({ failed: true, presets: {} })).finally(() => {
            job.finished = true;
            if (job.view?.target.isConnected && typeof WeakRef === 'function') job.target = new WeakRef(job.view.target);
            else jobs.delete(runtime);
            job.view = job.categories = null;
        });
    }
    if (view) {
        job.view = view;
        for (const args of job.categories) view.onCategory(...args);
        if (job.progress) view.onProgress(...job.progress);
    } else job.copy = true;
    return job.promise;
}
