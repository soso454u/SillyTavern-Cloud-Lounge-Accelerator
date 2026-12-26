import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gear, settingsScope, splitBytes } from './settings-delta.js';
import { earlySettings } from './settings-client.js';
import { attachManifestBatch } from './manifest-batch.js';
import { manifestClient } from './manifest-client.js';

const anchor = '<script type="module" src="script.js"></script>';

async function entryHint(directory) {
    for (const folder of ['cloud-lounge-accelerator', 'SillyTavern-Cloud-Lounge-Accelerator']) {
        const path = 'scripts/extensions/third-party/' + folder;
        try {
            const manifest = JSON.parse(await readFile(join(directory, path, 'manifest.json'), 'utf8'));
            if (manifest.js === 'dist/index.js' && manifest.display_name?.includes('CloudMoon')) {
                return '<link rel="modulepreload" href="/' + path + '/dist/index.js" fetchpriority="low">';
            }
        } catch { /* The UI may be installed elsewhere or absent. */ }
    }
    return '';
}

// Respect the native login redirect, cache-buster, static assets and other routes.
// Only decorate the recognized index.html sendFile call on the logged-in homepage.
export function attachHomepage(app, directory, hint, batch, deltas) {
    const matches = app?._router?.stack?.filter(layer => layer.route?.path === '/' && layer.route.methods?.get);
    if (matches?.length !== 1) return;
    const route = matches[0].route;
    if (!Array.isArray(route.stack) || !route.stack.length || !Object.isExtensible(route.stack)) return;
    let active = true;
    function prepare(req, res, next) {
        const scope = settingsScope(req.user);
        if (!active || !scope || req.method !== 'GET' || req.headers.range) return next();
        const sendFile = res.sendFile;
        res.sendFile = function send(path, options, callback) {
            if (res.sendFile === send) res.sendFile = sendFile;
            const original = () => sendFile.apply(res, arguments);
            if (path !== 'index.html' || options?.root !== directory || callback || Object.keys(options).length !== 1) return original();
            readFile(join(directory, path), 'utf8').then(html => {
                if (res.destroyed || res.headersSent) return;
                if (!active || !html.includes(anchor)) return original();
                const script = '<script type="module">import * as libs from "./lib.js";('
                    + earlySettings.toString() + ')("' + scope + '",libs.sha256,' + (batch ? manifestClient.toString() : 'null')
                    + ',' + JSON.stringify(deltas?.known(scope) ?? []) + ',' + splitBytes.toString() + ',' + JSON.stringify(gear) + ');</script>';
                res.setHeader('Cache-Control', 'private, no-store');
                res.send(html.replace('</head>', hint + '</head>').replace(anchor, () => script + anchor));
            }, original).catch(next);
            return res;
        };
        next();
    }
    route.get(prepare);
    const layer = route.stack.pop();
    route.stack.unshift(layer);
    return () => {
        active = false;
        const i = route.stack.indexOf(layer);
        if (i >= 0) route.stack.splice(i, 1);
    };
}

export async function installEarlySettings(root, deltas) {
    try {
        const directory = join(root, 'public');
        const { ServerStartup } = await import(pathToFileURL(join(root, 'src/server-startup.js')).href);
        const hint = await entryHint(directory);
        let extensions;
        if (process.env.CLA_MANIFEST_BATCH !== '0') {
            try {
                const module = await import(pathToFileURL(join(root, 'src/endpoints/extensions.js')).href);
                extensions = module.router;
            } catch { /* Discovery batching is optional. */ }
        }
        // The plugin router has no app reference. Capture it once, before listen,
        // then immediately restore the host's startup method.
        const proto = ServerStartup.prototype;
        const original = proto.start;
        if (typeof original !== 'function') return;
        let detach, detachBatch, active = true;
        function restore() {
            if (proto.start === start) proto.start = original;
        }
        function start(...args) {
            restore();
            if (active) {
                try {
                    try { detachBatch = attachManifestBatch(extensions, join(directory, 'scripts/extensions')); }
                    catch { /* Preserve early settings on unsupported routers. */ }
                    detach = attachHomepage(this.app, directory, hint, !!detachBatch, deltas);
                } catch { /* Unrecognized Express versions retain the native page. */ }
            }
            return original.apply(this, args);
        }
        proto.start = start;
        return () => { active = false; restore(); detach?.(); detachBatch?.(); };
    } catch { /* Unsupported hosts keep native startup. */ }
}
