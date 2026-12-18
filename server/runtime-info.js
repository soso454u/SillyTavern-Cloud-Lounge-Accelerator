import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const SIGNATURE_FILES = Object.freeze([
    'public/script.js',
    'public/style.css',
    'public/lib.js',
    'public/scripts/extensions.js',
    'public/scripts/templates/welcomePanel.html',
    'public/scripts/extensions/tts/index.js',
    'public/scripts/extensions/stable-diffusion/index.js',
    'public/scripts/openai.js',
    'public/scripts/preset-manager.js',
]);

function parseBoolean(value) {
    if (value === true || String(value).toLowerCase() === 'true') return true;
    if (value === false || String(value).toLowerCase() === 'false') return false;
    return null;
}

export function resolveBasicAuthMode(content, { argv = process.argv, env = process.env } = {}) {
    const match = String(content || '').match(/^basicAuthMode\s*:\s*(true|false)\b/m);
    let value = match ? match[1] === 'true' : null;

    const environmentValue = parseBoolean(env.SILLYTAVERN_BASICAUTHMODE);
    if (environmentValue !== null) value = environmentValue;

    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === '--no-basicAuthMode') value = false;
        else if (argument === '--basicAuthMode') {
            const explicitValue = parseBoolean(argv[index + 1]);
            value = explicitValue ?? true;
        } else if (argument?.startsWith('--basicAuthMode=')) {
            const explicitValue = parseBoolean(argument.slice(argument.indexOf('=') + 1));
            if (explicitValue !== null) value = explicitValue;
        }
    }
    return value;
}

// Share only concurrent public metadata reads. Do not cache a user's request,
// credentials, config text or a completed signature across deployments.
export function createRuntimeReader(options, load = readRuntimeInfo) {
    let pending;
    return () => pending ??= load(options).finally(() => { pending = null; });
}

export async function readRuntimeInfo({ configPath, version, rootPath = process.cwd() }) {
    const auth = readFile(configPath, 'utf8').then(content => resolveBasicAuthMode(content), () => null);

    const fileSignatures = await Promise.all(SIGNATURE_FILES.map(async file => {
        try {
            const metadata = await stat(join(rootPath, file), { bigint: true });
            return `${file}:${metadata.size}:${metadata.mtimeNs}:${metadata.ctimeNs}`;
        } catch {
            return `${file}:missing`;
        }
    }));

    return {
        basicAuthMode: await auth,
        appSignature: `${version}:${fileSignatures.join('|')}`,
    };
}
