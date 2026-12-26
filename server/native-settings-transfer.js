import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';

const MiB = 1024 * 1024;
const MAX_REUSE = 24 * MiB;
const WINDOW_MS = 60_000;
const options = { chunkSize: 64 * 1024 };

function encoder(encoding) {
    if (encoding === 'gzip') return createGzip({ ...options, level: 8, memLevel: 9 });
    return createBrotliCompress({ ...options, params: {
        [constants.BROTLI_PARAM_QUALITY]: 4,
        [constants.BROTLI_PARAM_LGWIN]: 24,
    } });
}

// Hash the exact bytes produced by Express, never a file list or a client
// validator. Yield between slices on accounts with large preset libraries.
async function fingerprint(body, response) {
    const hash = createHash('sha256');
    for (let offset = 0; offset < body.length; offset += 2 * MiB) {
        if (offset) await setImmediate();
        if (response.destroyed) return;
        hash.update(body.subarray(offset, offset + 2 * MiB));
    }
    return hash.digest('hex');
}

export function attachSettingsTransfer(router, Negotiator, { reuse = true } = {}) {
    const matches = router?.stack?.filter(layer => layer.route?.path === '/get' && layer.route.methods?.post);
    if (matches?.length !== 1) return null;
    const route = matches[0].route;
    if (!Array.isArray(route.stack) || !route.stack.length || typeof route.post !== 'function'
        || !Object.isExtensible(route.stack)) return null;
    let active = true, busy = false, recent, expiry;

    function clear() {
        clearTimeout(expiry);
        recent = expiry = undefined;
    }

    async function transfer(res, body, encoding, owner, allowReuse) {
        const digest = allowReuse ? await fingerprint(body, res) : null;
        if (res.destroyed) { busy = false; return; }
        if (!active) { busy = false; return res.end(body); }
        const hit = digest && recent?.digest === digest && recent.owner === owner && recent.encoding === encoding;
        const source = hit ? Readable.from(recent.chunks) : encoder(encoding);
        let chunks = digest && !hit ? [] : null, bytes = 0;
        const cancel = () => source.destroy();
        res.once('close', cancel);
        const release = () => {
            source.off('close', release);
            res.off('close', cancel);
            busy = false;
        };
        source.once('close', release);
        // Nothing changes on the wire until the encoder has produced data.
        source.once('data', () => {
            res.vary('Accept-Encoding');
            res.removeHeader('Content-Length');
            res.setHeader('Content-Encoding', encoding);
            res.append('Server-Timing', 'cloudmoon-' + encoding + (hit ? '-reuse' : ''));
            body = null;
        });
        source.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > MAX_REUSE) chunks = null;
            chunks?.push(chunk);
        });
        source.once('error', () => {
            source.unpipe(res);
            if (res.destroyed) return;
            if (body && !res.headersSent) res.end(body);
            else res.destroy();
        });
        source.once('end', () => {
            release();
            if (!active || !chunks || !bytes || res.destroyed) return;
            clear();
            recent = { owner, encoding, digest, chunks };
            expiry = setTimeout(clear, WINDOW_MS);
            expiry.unref();
        });
        source.pipe(res);
        if (!hit) source.end(body);
    }

    function prepare(req, res, next) {
        const owner = req.user?.profile?.handle;
        if (!active || busy || req.method !== 'POST' || req.baseUrl !== '/api/settings'
            || !owner || !req.user.directories?.root || !req.headers['accept-encoding']) return next();
        let encoding;
        try {
            encoding = new Negotiator(req).encoding(['br', 'gzip', 'deflate', 'identity'], ['br', 'gzip']);
        } catch {
            return next();
        }
        if (encoding !== 'br' && encoding !== 'gzip') return next();
        const originalEnd = res.end;
        res.end = function end(body, charset, callback) {
            res.end = originalEnd;
            const policy = [req.headers['cache-control'], res.getHeader('Cache-Control')].join(',');
            if (!active || busy || res.headersSent || res.statusCode !== 200 || res.hasHeader('Content-Encoding')
                || !/^application\/json\b/i.test(res.getHeader('Content-Type')) || /\bno-transform\b/i.test(policy)
                || !Buffer.isBuffer(body) || body.length < MiB || body.length > 128 * MiB
                || callback || typeof charset === 'function') return originalEnd.apply(res, arguments);
            busy = true;
            transfer(res, body, encoding, owner, reuse && !/\bno-store\b/i.test(policy)).catch(() => {
                busy = false;
                if (!res.destroyed && !res.headersSent) originalEnd.call(res, body);
                else res.destroy();
            });
            return res;
        };
        next();
    }

    // Insert only our own Express layer; leave all native handlers in place.
    route.post(prepare);
    const layer = route.stack.pop();
    route.stack.unshift(layer);
    return () => {
        active = false;
        clear();
        const index = route.stack.indexOf(layer);
        if (index >= 0) route.stack.splice(index, 1);
    };
}

export async function installSettingsTransfer(root = process.cwd()) {
    if (process.env.CLA_SETTINGS_COMPRESSION === '0') return null;
    try {
        const require = createRequire(join(root, 'package.json'));
        if (require('./package.json').name !== 'sillytavern') return null;
        const Negotiator = createRequire(require.resolve('compression'))('negotiator');
        const { router } = await import(pathToFileURL(join(root, 'src/endpoints/settings.js')).href);
        return attachSettingsTransfer(router, Negotiator, { reuse: process.env.CLA_SETTINGS_REUSE !== '0' });
    } catch {
        // An unfamiliar host must still start with its own compression.
        return null;
    }
}
