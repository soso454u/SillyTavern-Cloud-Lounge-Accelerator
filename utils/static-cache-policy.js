// Shared static path allowlist; never send private resources to the warmup queue.
export const MAX_STATIC_CACHE_ENTRIES = 700;

export const STATIC_EXACT_PATHS = Object.freeze([
    '/script.js',
    '/style.css',
    '/lib.js',
    '/favicon.ico',
    '/manifest.json',
]);

export const STATIC_PATH_PREFIXES = Object.freeze([
    '/css/',
    '/img/',
    '/lib/',
    '/locales/',
    '/scripts/',
    '/sounds/',
    '/webfonts/',
]);

export const PRIVATE_PATH_PREFIXES = Object.freeze([
    '/api/',
    '/backgrounds/',
    '/characters/',
    '/thumbnail',
    '/user/',
]);

export function isSafeStaticPath(pathname) {
    if (typeof pathname !== 'string' || !pathname.startsWith('/')) return false;
    if (pathname === '/css/user.css') return false;
    if (pathname.startsWith('/scripts/extensions/third-party/')) return false;
    if (PRIVATE_PATH_PREFIXES.some(prefix => pathname.startsWith(prefix))) return false;
    return STATIC_EXACT_PATHS.includes(pathname)
        || STATIC_PATH_PREFIXES.some(prefix => pathname.startsWith(prefix));
}
