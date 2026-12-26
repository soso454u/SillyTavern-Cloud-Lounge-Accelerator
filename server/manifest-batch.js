import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { settingsScope } from './settings-delta.js';

// Accept only names returned by the authenticated native discovery handler.
// Symlinks, ambiguous local/global precedence and unusual names stay native.
async function manifest(entry, directory, user) {
    const third = entry.type === 'local' || entry.type === 'global';
    if (!third && entry.type !== 'system') return;
    const name = third ? entry.name?.match(/^third-party\/([^/]+)$/)?.[1] : entry.name;
    if (typeof name !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(name)) return;
    const global = join(directory, 'third-party', name);
    let folder = third ? global : join(directory, name);
    if (entry.type === 'local') {
        if (!user.extensions || resolve(user.extensions) !== resolve(user.root, 'extensions')) return;
        // express.static may resolve the public path before the user's route.
        try { await lstat(global); return; } catch (error) { if (error.code !== 'ENOENT') return; }
        folder = resolve(user.extensions, name);
    }
    const path = join(folder, 'manifest.json');
    if (await realpath(path) !== path || !(await lstat(path)).isFile()) return;
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
        const stat = await file.stat();
        if (!stat.isFile() || !stat.size || stat.size > 16384) return;
        const bytes = Buffer.alloc(stat.size);
        if ((await file.read(bytes)).bytesRead !== stat.size) return;
        const text = bytes.toString('utf8');
        const data = JSON.parse(text);
        if (data && typeof data === 'object' && !Array.isArray(data)) return text;
    } finally { await file.close(); }
}

async function collect(rows, directory, user, cancelled) {
    let cursor = 0, remaining = 256 * 1024;
    const result = rows.slice();
    async function worker() {
        while (!cancelled() && cursor < rows.length && remaining > 0) {
            const i = cursor++;
            try {
                const text = await manifest(rows[i], directory, user);
                if (!text || Buffer.byteLength(text) > remaining) continue;
                remaining -= Buffer.byteLength(text);
                result[i] = { ...rows[i], __cloudmoonManifest: text };
            } catch { /* The original URL remains authoritative for skipped entries. */ }
        }
    }
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    return remaining < 256 * 1024 ? result : rows;
}

export function attachManifestBatch(router, directory) {
    const matches = router?.stack?.filter(l => l.route?.path === '/discover' && l.route.methods?.get);
    if (matches?.length !== 1) return;
    const route = matches[0].route;
    if (!Array.isArray(route.stack) || !route.stack.length || !Object.isExtensible(route.stack)) return;
    let active = true;
    function prepare(req, res, next) {
        const offer = req.headers['x-cloudmoon-manifests'];
        if (!active || !offer || req.method !== 'GET' || req.originalUrl !== '/api/extensions/discover'
            || !req.user?.profile?.handle || !req.user.directories?.root || offer !== 'v1.' + settingsScope(req.user)) return next();
        const original = res.send;
        res.send = function send(rows) {
            if (res.send === send) res.send = original;
            if (!active || res.statusCode !== 200 || res.headersSent || !Array.isArray(rows) || !rows.length || rows.length > 256
                || rows.some(row => typeof row?.name !== 'string' || '__cloudmoonManifest' in row)) return original.call(res, rows);
            let finished = false;
            const cancelled = () => finished || !active || res.destroyed || res.headersSent;
            const finish = result => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                if (res.destroyed || res.headersSent) return;
                if (active && result !== rows) {
                    res.vary('X-CloudMoon-Manifests');
                    res.setHeader('Cache-Control', 'private, no-store');
                }
                original.call(res, active ? result : rows);
            };
            const timer = setTimeout(() => finish(rows), 200);
            collect(rows, directory, req.user.directories, cancelled).then(finish, () => finish(rows)).catch(next);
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
