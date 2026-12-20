import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { constants } from 'node:zlib';

// Reuse the host's already loaded router and compression dependency. A missing
// export or an unfamiliar route layout leaves the original endpoint in use.
export async function installSettingsCompression(router, version, root = process.cwd()) {
    if (typeof router.use !== 'function') return false;
    try {
        const require = createRequire(join(root, 'package.json'));
        const compression = require('compression');
        const { router: settings } = await import(pathToFileURL(join(root, 'src/endpoints/settings.js')).href);
        if (typeof settings !== 'function' || !settings.stack?.some(layer =>
            layer.route?.path === '/get' && layer.route.methods?.post)) return false;
        const compress = compression({ brotli: { params: {
            [constants.BROTLI_PARAM_QUALITY]: 4,
            [constants.BROTLI_PARAM_LGWIN]: 24,
        } } });

        // The plugin router is mounted after the native session, login and
        // CSRF middleware. Never expose the other routes of the settings router.
        router.use('/settings', (req, res, next) => {
            if (req.method !== 'POST' || req.url !== '/get' || req.get('X-CloudMoon-Settings') !== version) return next();
            res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
            if (!req.user?.directories?.root) return res.sendStatus(403);
            if (!req.is('application/json') || !req.body || Object.keys(req.body).length) return res.sendStatus(400);
            res.set('X-CloudMoon-Settings', version);
            // The outer compressor skips responses with an existing encoding.
            // Let it handle clients and proxies which do not negotiate Brotli.
            const read = () => settings(req, res, next);
            if (!req.acceptsEncodings('br')) return read();
            res.set('X-CloudMoon-Brotli', '24');
            return compress(req, res, read);
        });
        return true;
    } catch {
        return false;
    }
}
