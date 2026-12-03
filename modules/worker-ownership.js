export function isCloudMoonWorker(registration, base = globalThis.location?.href) {
    const workers = [registration?.active, registration?.waiting, registration?.installing].filter(Boolean);
    return workers.length > 0 && workers.every(worker => {
        try {
            const url = new URL(worker.scriptURL), page = new URL(base);
            return url.origin === page.origin && url.pathname === '/api/plugins/cloud-lounge-accelerator/service-worker.js';
        } catch { return false; }
    });
}
