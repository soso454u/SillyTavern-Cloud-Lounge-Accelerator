const ACCELERATOR_PATH = new URL('../', import.meta.url).pathname;
const KNOWN_SCRIPTS = new Map([
    ['/script.js', 'native-core'],
    ['/lib.js', 'native-libraries'],
    ['/scripts/world-info.js', 'native-world-info'],
    ['/scripts/utils.js', 'native-utilities'],
    ['/scripts/RossAscends-mods.js', 'native-interface'],
    ['/scripts/openai.js', 'native-presets'],
    ['/scripts/PromptManager.js', 'native-prompt-manager'],
    ['/scripts/events.js', 'native-events'],
    ['/scripts/group-chats.js', 'native-group-chats'],
    ['/scripts/tokenizers.js', 'native-tokenizers'],
    ['/scripts/itemized-prompts.js', 'native-itemized-prompts'],
    ['/scripts/extensions/regex/engine.js', 'native-regex'],
    ['/lib/select2.min.js', 'select2'],
    ['/lib/pagination.js', 'pagination'],
]);

export function scriptCategory(source, origin) {
    try {
        // Parse only for classification. Never export URLs or arbitrary names.
        const url = new URL(source);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'inline-or-embedded';
        if (url.origin !== origin) return 'external';
        if (ACCELERATOR_PATH !== '/' && url.pathname.startsWith(ACCELERATOR_PATH)) return 'accelerator';
        if (/\/third-party\//.test(url.pathname)) return 'third-party-extension';
        return KNOWN_SCRIPTS.get(url.pathname) || 'same-origin-other';
    } catch {
        return 'inline-or-embedded';
    }
}

export function isKnownScript(category) {
    return category.startsWith('native-') || ['accelerator', 'select2', 'pagination'].includes(category);
}

const REJECTION_NAMES = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'AbortError', 'TimeoutError']);

export function summarizeRejection(reason, origin) {
    const frames = [];
    let name = 'other';
    try {
        const candidate = reason?.name;
        if (REJECTION_NAMES.has(candidate)) name = candidate;
        const stack = reason?.stack;
        if (typeof stack === 'string') {
            for (const line of stack.slice(0, 8192).split('\n', 16)) {
                // Chromium and Firefox/WebKit serialize stack locations differently.
                const location = /^\s*(?:at\s+(?:.*?\()?|[^@]*@)(https?:\/\/[^\s()]+):(\d{1,8}):(\d{1,8})\)?\s*$/u.exec(line);
                if (!location) continue;
                const [, address, lineNumber, column] = location;
                const category = scriptCategory(address, origin);
                const frame = { category };
                if (isKnownScript(category)) {
                    frame.line = Number(lineNumber);
                    frame.column = Number(column);
                    if (category === 'accelerator') {
                        const bundle = /\/dist\/((?:index|(?:chunk|deferred-runtime|transfer-tools|resource-panel)-[A-Z0-9]{8})\.js)$/.exec(new URL(address).pathname);
                        if (bundle) frame.bundle = bundle[1];
                    }
                }
                frames.push(frame);
                if (frames.length === 4) break;
            }
        }
    } catch { /* A rejection reason may be an arbitrary object. */ }
    return { name, frames };
}
