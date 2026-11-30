import path from 'node:path';

const PRESETS = {
    koboldAI_Settings: 'kobold', novelAI_Settings: 'novel', textGen_Settings: 'textgenerationwebui',
    openAI_Settings: 'openai', instruct: 'instruct', context: 'context', sysprompt: 'sysprompt', reasoning: 'reasoning',
};

// SillyTavern's vector endpoints namespace Vectra by source, collection and optional model.
const VECTOR_SOURCES = new Set([
    'transformers', 'mistral', 'openai', 'extras', 'palm', 'togetherai', 'nomicai', 'cohere', 'ollama',
    'llamacpp', 'vllm', 'webllm', 'koboldcpp', 'vertexai', 'electronhub', 'openrouter', 'chutes',
    'nanogpt', 'siliconflow', 'workers_ai',
]);
const NATIVE_FILENAME = /^[^<>:"/\\|?*\x00-\x1f]+$/u;
const CORE_NAME = /^(?:settings\.json|secrets?\.json|config\.ya?ml|package(?:-lock)?\.json|server\.js|script\.js)$/i;

function inDirectory(root, target, key) {
    const directory = root.directories[key];
    if (!directory || directory === root.path) return [];
    const relative = path.relative(directory, target);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return [];
    return relative.split(path.sep);
}

export function stableFile(root, stat) {
    return stat.isFile() && stat.nlink === 1n && Boolean(stat.ino) && stat.dev === root.device
        && Date.now() - Number(stat.ctimeMs > stat.mtimeMs ? stat.ctimeMs : stat.mtimeMs) >= 60_000;
}

export function archivedChat(root, relative, stat) {
    if (root.kind !== 'user' || !stableFile(root, stat)) return false;
    const full = path.join(root.path, relative);
    const name = path.basename(full);
    const chat = inDirectory(root, full, 'chats');
    return !CORE_NAME.test(name) && NATIVE_FILENAME.test(name) && name.endsWith('.jsonl.gz')
        && (chat.length === 2 && NATIVE_FILENAME.test(chat[0]) && !chat[0].includes('.png') || inDirectory(root, full, 'groupChats').length === 1);
}

export function nativeIdentity(root, relative) {
    if (root.kind !== 'user') return null;
    const target = path.join(root.path, relative);
    const name = path.basename(target);
    if (CORE_NAME.test(name) || !NATIVE_FILENAME.test(name)) return null;
    const chat = inDirectory(root, target, 'chats');
    if (chat.length === 2 && NATIVE_FILENAME.test(chat[0]) && !chat[0].includes('.png') && name.endsWith('.jsonl')) {
        return { kind: 'chat', name: name.slice(0, -6), avatar: chat[0] + '.png' };
    }
    if (inDirectory(root, target, 'groupChats').length === 1 && name.endsWith('.jsonl')) return { kind: 'group-chat', name: name.slice(0, -6) };
    if (inDirectory(root, target, 'characters').length === 1 && name.endsWith('.png') && !name.slice(0, -4).includes('.png')) return { kind: 'character', name };
    if (inDirectory(root, target, 'worlds').length === 1 && name.endsWith('.json')) return { kind: 'world', name: name.slice(0, -5) };
    if (name.endsWith('.json')) {
        for (const [key, apiId] of Object.entries(PRESETS)) {
            if (inDirectory(root, target, key).length === 1) return { kind: 'preset', apiId, name: name.slice(0, -5) };
        }
    }
    return null;
}

export function nativeAction(root, relative, stat) {
    return stableFile(root, stat) ? nativeIdentity(root, relative) : null;
}

export function isVectorIndex(root, relative, stat) {
    if (root.kind !== 'user' || !stableFile(root, stat)) return false;
    const names = inDirectory(root, path.join(root.path, relative), 'vectors');
    return (names.length === 3 || names.length === 4) && VECTOR_SOURCES.has(names[0]) && names.at(-1) === 'index.json';
}

export function hasVectorHeader(buffer) {
    // The index may be hundreds of MB. Verify Vectra's header without parsing the embedding array.
    return /^\s*\{\s*"version"\s*:\s*1\s*,\s*"metadata_config"\s*:\s*\{[^}]*\}\s*,\s*"items"\s*:\s*\[/u.test(buffer.toString('utf8'));
}

export function allowUserConfirmation(item) {
    return Boolean(item.native) || ['backup', 'user-image', 'archived-chat'].includes(item.risk);
}
