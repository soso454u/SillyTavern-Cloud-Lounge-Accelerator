import { randomUUID, createECDH } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, lstat, link, unlink, realpath } from 'node:fs/promises';
import path from 'node:path';

async function folder(root, create) {
    const base = await realpath(root);
    if (base.split(path.sep).includes('public')) throw Error('Private data root required');
    const dir = path.join(base, '_cloudmoon-push');
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (!stat.isDirectory() || (stat.mode & 0o077)) throw Error('Private directory required');
    return dir;
}

async function atomic(file, value, exclusive = false) {
    const tmp = file + '.' + randomUUID();
    try {
        await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
        if (exclusive) await link(tmp, file);
        else await rename(tmp, file);
    } finally { await unlink(tmp).catch(() => {}); }
}

export async function initializeKeys(root) {
    const { generateVAPIDKeys } = await import('web-push');
    const dir = await folder(root, true);
    await atomic(path.join(dir, 'vapid.json'), generateVAPIDKeys(), true);
}

async function readPrivate(file) {
    const stat = await lstat(file);
    if (!stat.isFile() || (stat.mode & 0o077)) throw Error('Private file required');
    return JSON.parse(await readFile(file, 'utf8'));
}

export async function openStorage(root, subject, webPush) {
    const dir = await folder(root);
    const { publicKey, privateKey } = await readPrivate(path.join(dir, 'vapid.json'));
    const ec = createECDH('prime256v1');
    ec.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (ec.getPublicKey().toString('base64url') !== publicKey) throw Error('Invalid VAPID pair');
    webPush.getVapidHeaders('https://fcm.googleapis.com', subject, publicKey, privateKey, 'aes128gcm');
    const file = path.join(dir, 'subscriptions.json');
    let state;
    try { state = await readPrivate(file); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        state = { devices: [], seen: [] };
    }
    if (!Array.isArray(state.devices) || !Array.isArray(state.seen)) throw Error('Invalid push storage');
    let pending = Promise.resolve();
    return {
        publicKey,
        get devices() { return state.devices; },
        send(device, payload, ttl) {
            return webPush.sendNotification(device.subscription, JSON.stringify(payload), {
                TTL: ttl, timeout: 8000, vapidDetails: { publicKey, privateKey, subject },
            });
        },
        update(change) {
            const operation = pending.then(async () => {
                const next = structuredClone(state);
                const result = change(next);
                if (result === false) return false;
                await atomic(file, next);
                state = next;
                return result;
            });
            pending = operation.catch(() => {});
            return operation;
        },
    };
}
