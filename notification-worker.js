import { handleNotificationClick } from './modules/notification-click.js';

// Extension-local scope only. No fetch interception, cache or claim().
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('notificationclick', handleNotificationClick);
self.addEventListener('message', event => {
    if (event.data?.type === 'CLOUDMOON_NOTIFICATION_CAPABILITY') {
        event.ports[0]?.postMessage({ cloudmoonNotifications: true, cloudmoonPush: 1 });
    }
});

// One read/write transaction also serializes simultaneous retries across worker restarts.
function remember(id, expires) {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open('cloudmoon-notifications-v1', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('seen');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const transaction = db.transaction('seen', 'readwrite');
            const store = transaction.objectStore('seen');
            let fresh = true;
            const cursor = store.openCursor();
            cursor.onsuccess = () => {
                const item = cursor.result;
                if (item) {
                    if (item.value <= Date.now()) item.delete();
                    else if (item.key === id) fresh = false;
                    item.continue();
                } else if (fresh) store.put(expires, id);
            };
            transaction.oncomplete = () => { db.close(); resolve(fresh); };
            transaction.onabort = () => { db.close(); reject(transaction.error); };
        };
    });
}

self.addEventListener('push', event => {
    let data;
    try { data = event.data?.json(); } catch { return; }
    const now = Date.now();
    if (data?.type !== 'cloudmoon-v1' || typeof data.generationId !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.generationId)
        || !Number.isSafeInteger(data.expires) || data.expires <= now || data.expires > now + 180000) return;
    event.waitUntil((async () => {
        const tag = 'cloudmoon-push-' + data.generationId;
        if (!await remember(tag, data.expires).catch(async () => !(await self.registration.getNotifications({ tag })).length)) return;
        await self.registration.showNotification('CloudMoon · 云月', {
            body: data.test === true ? '后台推送测试成功。' : '当前回复已生成，点击返回酒馆。',
            tag, data: { cloudmoon: true, push: true, url: self.location.origin + '/', expires: data.expires },
        });
    })());
});
