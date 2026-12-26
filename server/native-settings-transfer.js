import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { constants, createBrotliCompress, createGzip } from 'node:zlib';
import { createDeltaIndex, inspectSettings, settingsScope } from './settings-delta.js';
import { installEarlySettings } from './early-settings.js';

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

export function attachSettingsTransfer(router, Negotiator, { reuse = true, delta = true, deltas = createDeltaIndex() } = {}) {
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

    async function transfer(res, body, encoding, owner, allowReuse, base, hints) {
        const info = allowReuse || base ? await inspectSettings(body, res, !!base) : null;
        if (res.destroyed) { busy = false; return; }
        if (!active) { busy = false; return res.end(body); }
        const plan = base && deltas.encode(owner, base, info, body, hints);
        const patch = plan?.data ? plan : null;
        const digest = allowReuse && !patch ? info.digest : null;
        function mark() {
            if (!base) return;
            res.vary('X-CloudMoon-Base');
            if (hints) res.vary('X-CloudMoon-Chunks');
            res.setHeader('X-CloudMoon-Settings', (patch?.mode || 'full') + '.' + info.digest);
            if (plan.miss) res.setHeader('X-CloudMoon-Miss', plan.miss);
            if (plan.match) res.setHeader('X-CloudMoon-Match', plan.match);
            res.setHeader('Cache-Control', 'private, no-store');
            if (patch) {
                res.removeHeader('ETag');
                res.setHeader('Content-Type', 'application/vnd.cloudmoon.settings-delta');
                res.append('Server-Timing', 'cloudmoon-' + patch.mode);
            }
        }
        if (patch && patch.data.length < 1024) {
            mark();
            res.setHeader('Content-Length', patch.data.length);
            busy = false;
            return res.end(patch.data);
        }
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
            mark();
            res.vary('Accept-Encoding');
            res.removeHeader('Content-Length');
            res.setHeader('Content-Encoding', encoding);
            if (!patch) res.append('Server-Timing', 'cloudmoon-' + encoding + (hit ? '-reuse' : ''));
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
        if (!hit) source.end(patch ? patch.data : body);
    }

    function prepare(req, res, next) {
        const owner = settingsScope(req.user);
        if (!active || req.method !== 'POST' || req.baseUrl !== '/api/settings' || !owner) return next();
        const offer = req.headers['x-cloudmoon-base'];
        const parts = typeof offer === 'string' && /^v1\.[a-f0-9]{64}\.(new|[a-f0-9]{64})$/.test(offer) ? offer.split('.') : null;
        const miss = reason => {
            if (parts && !res.headersSent) res.setHeader('X-CloudMoon-Miss', reason);
        };
        if (busy || !req.headers['accept-encoding']) {
            miss(busy ? 'busy' : 'encoding');
            return next();
        }
        let encoding;
        try {
            encoding = new Negotiator(req).encoding(['br', 'gzip', 'deflate', 'identity'], ['br', 'gzip']);
        } catch {
            return next();
        }
        if (encoding !== 'br' && encoding !== 'gzip') { miss('encoding'); return next(); }
        const originalEnd = res.end;
        res.end = function end(body, charset, callback) {
            res.end = originalEnd;
            const policy = [req.headers['cache-control'], res.getHeader('Cache-Control')].join(',');
            if (!active || res.headersSent || res.statusCode !== 200 || callback || typeof charset === 'function')
                return originalEnd.apply(res, arguments);
            const bypass = busy ? 'busy' : res.hasHeader('Content-Encoding') ? 'encoding'
                : /\bno-transform\b/i.test(policy) ? 'policy'
                : !Buffer.isBuffer(body) || !/^application\/json\b/i.test(res.getHeader('Content-Type')) ? 'format'
                : body.length < MiB || body.length > 128 * MiB ? 'size' : null;
            if (bypass) {
                miss(bypass);
                return originalEnd.apply(res, arguments);
            }
            busy = true;
            const canCache = !/\bno-store\b/i.test(policy);
            const base = canCache && delta && parts?.[1] === owner ? parts[2] : null;
            if (parts && !base) miss(!canCache ? 'policy' : !delta ? 'server-off' : 'scope');
            transfer(res, body, encoding, owner, reuse && canCache, base, req.headers['x-cloudmoon-chunks']).catch(() => {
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
        deltas.clear();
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
        const delta = process.env.CLA_SETTINGS_DELTA !== '0';
        const deltas = createDeltaIndex();
        const stop = attachSettingsTransfer(router, Negotiator, { reuse: process.env.CLA_SETTINGS_REUSE !== '0', delta, deltas });
        if (!stop || !delta) return stop;
        const removeEarly = await installEarlySettings(root, deltas);
        return () => { removeEarly?.(); stop(); };
    } catch {
        // An unfamiliar host must still start with its own compression.
        return null;
    }
}
