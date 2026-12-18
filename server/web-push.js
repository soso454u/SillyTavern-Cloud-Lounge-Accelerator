import { createHash, ECDH, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeKey, observeCompletion } from './push-completion.js';
import { openStorage } from './push-storage.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const providers = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']);
const lifetime = 120000;

function account(request, bridge) {
    const profile = request.user?.profile;
    // Only the host bridge can select single-user mode. DEFAULT_USER.created changes on restart.
    if (bridge?.accounts === false) {
        return profile?.enabled === true && profile.handle === 'default-user' ? hash('cloudmoon:single-user:v1') : null;
    }
    if (profile?.enabled !== true || !profile.handle || profile.handle !== request.session?.handle
        || !Number.isFinite(profile.created)) return null;
    return hash(JSON.stringify([profile.handle, profile.created]));
}

function validCsrf(request) {
    return Boolean(request.session?.csrfToken && request.session.csrfToken === request.headers?.['x-csrf-token']);
}

function subscriptionFor(input) {
    try {
        const { endpoint, keys: { p256dh, auth } } = input;
        if (typeof endpoint !== 'string' || endpoint.length > 2048) return;
        const url = new URL(endpoint);
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
            || url.pathname.length < 2 || !providers.has(url.hostname)) return;
        if (typeof auth !== 'string' || !/^[\w-]{22}$/.test(auth) || typeof p256dh !== 'string'
            || !/^[\w-]{87}$/.test(p256dh) || ECDH.convertKey(Buffer.from(p256dh, 'base64url'), 'prime256v1').toString('base64url') !== p256dh) return;
        return { endpoint: url.href, keys: { auth, p256dh } };
    } catch { return undefined; }
}

async function deliver(store, device, payload, sleep) {
    const current = item => item.owner === device.owner && item.revision === device.revision;
    let failure;
    for (let attempt = 0; attempt < 3; attempt++) {
        const ttl = Math.floor((payload.expires - Date.now()) / 1000);
        if (ttl <= 0 || !store.devices.some(current)) return false;
        try {
            await store.send(device, payload, ttl);
            failure = null;
            break;
        } catch (error) {
            const code = error.statusCode;
            failure = code || 'network';
            if (![429, 408].includes(code) && code && code < 500) break;
            const retry = error.headers?.['retry-after'];
            const wait = retry && !Number.isFinite(Number(retry)) ? Date.parse(retry) - Date.now() : Number(retry) * 1000;
            const ms = Math.max(1000 * 2 ** attempt, wait || 0);
            if (attempt === 2 || ms > 10000) break;
            await sleep(ms);
        }
    }
    await store.update(state => {
        const entry = state.devices.find(current);
        if (!entry) return false;
        if ([404, 410].includes(failure)) state.devices = state.devices.filter(item => !current(item));
        else if (entry.failure === failure) return false;
        else entry.failure = failure;
    });
    return !failure;
}

export async function startPush(router, { root = globalThis.DATA_ROOT,
    bridge = globalThis[bridgeKey], transport, sleep = delay } = {}) {
    let store, reason = '请用完整安装命令更新插件，查看后台推送配置结果后重启酒馆。';
    try {
        if (root) store = await openStorage(root, transport);
    } catch (error) {
        if (error.code !== 'ENOENT') reason = '请检查 web-push 依赖、VAPID 密钥及私有目录权限。';
    }
    const devices = owner => store?.devices.filter(device => device.owner === owner && device.key === store.publicKey) ?? [];
    function capability(request) {
        const error = !account(request, bridge) ? '当前酒馆会话不可用或缺少推送补丁。'
            : !request.session?.csrfToken ? '需要启用酒馆 CSRF 保护。' : !store ? reason
            : !bridge ? '缺少酒馆 1.19.1 生成确认补丁。' : '';
        return { protocol: 1, available: !error, shared: bridge?.accounts === false, error };
    }
    const tests = new Map();
    const payload = (generationId, test = false) => ({ type: 'cloudmoon-v1', generationId, test, expires: Date.now() + lifetime });
    const observe = (request, response, signal, upstream, json) => {
        const owner = account(request, bridge);
        const { id, at } = request.body.cloudmoonGeneration ?? {};
        const now = Date.now();
        if (!owner || !validCsrf(request) || !devices(owner).length || typeof id !== 'string' || !UUID.test(id)
            || !Number.isSafeInteger(at) || at < now - 3600000 || at > now + 60000) return;
        const targets = devices(owner);
        observeCompletion(request, response, signal, upstream, json, async () => {
            if (Date.now() > at + 3600000) return;
            const token = hash(owner + id);
            const first = await store.update(state => {
                state.seen = state.seen.filter(item => item.until >= Date.now());
                if (state.seen.length >= 4096 || state.seen.some(item => item.token === token)) return false;
                state.seen.push({ token, until: at + 3600000 });
                return true;
            });
            if (!first) return;
            const message = payload(id);
            await Promise.all(targets.map(device => deliver(store, device, message, sleep)));
        });
    };
    if (bridge && store) bridge.observe = observe;

    for (const action of ['status', 'subscribe', 'remove', 'test']) {
        router.post('/push/' + action, async (request, response) => {
            response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            const reject = (status, error) => response.status(status).json({ ok: false, error });
            const owner = account(request, bridge);
            if (action === 'status' && (!owner || !store)) {
                return response.json({ ok: true, ...capability(request), devices: [], now: Date.now() });
            }
            if (!owner) return reject(403, '当前酒馆会话不能管理推送。');
            if (!validCsrf(request)) return reject(403, '请刷新酒馆以更新 CSRF 令牌。');
            const status = capability(request);
            const body = request.body ?? {};
            if (!store || (!status.available && !['status', 'remove'].includes(action))) return reject(503, status.error);
            try {
                if (action === 'subscribe') {
                    const subscription = subscriptionFor(body.subscription);
                    if (!subscription || body.publicKey !== store.publicKey) return reject(400, '订阅无效、服务商不支持或密钥已轮换，请重新订阅。');
                    const id = hash(subscription.endpoint);
                    const saved = await store.update(state => {
                        const previous = state.devices.find(item => item.id === id);
                        if (previous && previous.owner !== owner) return false;
                        if (previous?.key === store.publicKey && previous.subscription.keys.p256dh === subscription.keys.p256dh
                            && previous.subscription.keys.auth === subscription.keys.auth) return true;
                        state.devices = state.devices.filter(item => item.owner !== owner || (item.id !== id && item.key === store.publicKey));
                        if (state.devices.filter(item => item.owner === owner).length >= 16) return false;
                        state.devices.push({ owner, id, key: store.publicKey, subscription, revision: randomUUID(),
                            created: previous?.created ?? Date.now(), failure: null });
                        return true;
                    });
                    if (!saved) return reject(409, '设备已绑定其他账户或已达 16 台上限，请先注销旧订阅。');
                } else if (action === 'remove') {
                    if (body.all !== true && !/^[a-f0-9]{64}$/.test(body.id)) return reject(400, '设备编号无效。');
                    await store.update(state => {
                        state.devices = state.devices.filter(item => item.owner !== owner || (body.all !== true && item.id !== body.id));
                    });
                } else if (action === 'test') {
                    const device = devices(owner).find(item => item.id === body.id);
                    if (!device) return reject(404, '本机尚未订阅。');
                    const now = Date.now();
                    if (tests.get(owner) > now) return reject(429, '请稍后再测试。');
                    for (const [key, until] of tests) if (until <= now) tests.delete(key);
                    tests.set(owner, now + 10000);
                    if (!await deliver(store, device, payload(randomUUID(), true), sleep)) return reject(502, '推送失败，请检查配置或重新订阅。');
                }
                response.json({ ok: true, ...status, publicKey: store.publicKey, now: Date.now(),
                    devices: devices(owner).map(({ id, created, failure }) => ({ id, created, failure })) });
            } catch { reject(503, '推送服务或私有存储异常。'); }
        });
    }
    return { capability, dispose() { if (bridge?.observe === observe) delete bridge.observe; } };
}
