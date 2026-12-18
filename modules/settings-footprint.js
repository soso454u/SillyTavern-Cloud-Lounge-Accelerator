// Export-time only. Read data properties of live objects, never invoke getters,
// serialize a preset, or expose a name, value, path or identifier.
const managers = ['openai', 'textgenerationwebui', 'novel', 'kobold', 'context', 'instruct', 'sysprompt', 'reasoning'];
const privateField = /password|secret|token|api[_-]?key|cookie|authorization|^chat$|^messages$/i;
const data = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;

function stringBytes(value) {
    const stride = Math.max(1, Math.ceil(value.length / 192));
    let size = 0, samples = 0;
    for (let i = 0; i < value.length; i += stride) {
        const n = value.charCodeAt(i);
        size += n < 32 || n === 34 || n === 92 ? 2 : n < 128 ? 1 : n < 2048 || (n >= 0xd800 && n <= 0xdfff) ? 2 : 3;
        samples++;
    }
    return 2 + Math.round(size * value.length / (samples || 1));
}

function measure(root, skipExtensions = false) {
    if (!root || typeof root !== 'object') return null;
    const seen = new WeakSet();
    let budget = 40000, truncated = false;
    function bytes(value, depth) {
        if (typeof value === 'string') return stringBytes(value);
        if (!value || typeof value !== 'object') return typeof value === 'number' ? String(value).length : 4;
        if (seen.has(value) || depth > 16) { truncated = true; return 0; }
        seen.add(value);
        let sum = 2;
        for (const key in value) {
            if (--budget < 0) { truncated = true; break; }
            if (!Object.hasOwn(value, key) || privateField.test(key)) continue;
            sum += (Array.isArray(value) ? 1 : stringBytes(key) + 2) + bytes(data(value, key), depth + 1);
        }
        return sum;
    }
    let count = 0, estimatedBytes = 0, index = -1;
    const largest = [];
    for (const key in root) {
        if (!Object.hasOwn(root, key)) continue;
        index++;
        if (--budget < 0) { truncated = true; break; }
        if (privateField.test(key) || (skipExtensions && key === 'extension_settings')) continue;
        const size = bytes(data(root, key), 0);
        estimatedBytes += size;
        count++;
        if (largest.length < 3 || size > largest[2].estimatedBytes) {
            largest.push({ index, estimatedBytes: size });
            largest.sort((a, b) => b.estimatedBytes - a.estimatedBytes);
            largest.length = Math.min(largest.length, 3);
        }
    }
    return { count, estimatedBytes, largest, truncated };
}

export async function settingsFootprint(script, extensions, host = globalThis.SillyTavern) {
    const result = { source: 'live-at-export', unit: 'estimated-utf8-bytes', presets: {} };
    const safe = read => { try { return read(); } catch { return null; } };
    const context = safe(() => host?.getContext?.());
    result.settingsWithoutExtensions = safe(() => measure(script?.settings, true));
    result.extensions = safe(() => measure(extensions));
    result.characterLoading = safe(() => ({
        unshallowApi: typeof script?.unshallowCharacter === 'function',
        shallowInSample: Array.isArray(script?.characters) ? script.characters.slice(0, 64).some(item => item?.shallow === true) : null,
    }));
    for (const id of managers) {
        const list = safe(() => context?.getPresetManager?.(id)?.getPresetList?.()?.presets);
        if (Array.isArray(list) && list.length) await new Promise(resolve => setTimeout(resolve, 0));
        result.presets[id] = safe(() => measure(list));
    }
    return result;
}
