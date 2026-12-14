// Shared verbatim by the cache worker and the isolated notification worker.
export function handleNotificationClick(event) {
    if (event.notification?.data?.cloudmoon !== true) return;
    event.notification.close();
    event.waitUntil((async () => {
        let target;
        try { target = new URL(event.notification.data.url); } catch { return; }
        if (target.origin !== self.location.origin || target.username || target.password || target.search || target.hash
            || (event.notification.data.push && target.pathname !== '/')) return;
        const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const page = pages.find(client => {
            const url = new URL(client.url);
            return url.origin === target.origin && url.pathname === target.pathname;
        });
        if (page) { await page.focus(); return; }
        await self.clients.openWindow(target.href);
    })());
}
