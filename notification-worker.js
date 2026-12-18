import { handleNotificationClick } from './modules/notification-click.js';

// Extension-local scope only. No fetch interception, cache, push or claim().
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('notificationclick', handleNotificationClick);
