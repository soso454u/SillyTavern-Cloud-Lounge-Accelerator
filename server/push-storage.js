import { randomUUID, createECDH } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, lstat, link, unlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Windows mode bits do not describe NTFS access. Restrict only a directory
// we just created. Never rewrite permissions on existing user data.
async function privateAccess(file, stat, created = false) {
    if (process.platform !== 'win32') {
        if (stat.mode & 0o077) throw Error('Private storage required');
        return;
    }
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $path = $env:CLA_PRIVATE_PATH
        $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl = Get-Acl -LiteralPath $path
        if ($env:CLA_NEW_FOLDER -eq '1') {
            $acl.SetAccessRuleProtection($true, $false)
            $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
            $acl.AddAccessRule($rule)
            Set-Acl -LiteralPath $path -AclObject $acl
            $acl = Get-Acl -LiteralPath $path
        }
        $allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
        foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 1 }
        }
    `], { windowsHide: true, timeout: 10000, env: { ...process.env, CLA_PRIVATE_PATH: file, CLA_NEW_FOLDER: created ? '1' : '0' } });
}

async function folder(root, create) {
    const base = await realpath(root);
    if (base.toLowerCase().split(path.sep).includes('public')) throw Error('Private data root required');
    const dir = path.join(base, '_cloudmoon-push');
    const created = create && await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (!stat.isDirectory()) throw Error('Private directory required');
    await privateAccess(dir, stat, Boolean(created));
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
    if (!stat.isFile()) throw Error('Private file required');
    await privateAccess(file, stat);
    return JSON.parse(await readFile(file, 'utf8'));
}

export async function savedSubject(root) {
    try { return (await readPrivate(path.join(await folder(root, false), 'contact.json'))).subject; }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

export async function configurePush(root, subject) {
    try {
        const dir = await folder(root, true);
        const webPush = await import('web-push');
        const exists = name => lstat(path.join(dir, name)).then(() => true, error => {
            if (error.code === 'ENOENT') return false;
            throw error;
        });
        if (!await exists('vapid.json')) {
            if (await exists('subscriptions.json') || await exists('contact.json')) {
                throw Error('Missing existing key');
            }
            await initializeKeys(root);
        }
        // Validate the existing pair and storage before publishing a contact.
        await openStorage(root, subject, webPush);
        if (await savedSubject(root) !== subject) await atomic(path.join(dir, 'contact.json'), { subject });
    } catch {
        throw Error('推送初始化失败，请检查依赖、私有目录权限及 VAPID 备份。已有密钥或订阅不会被重置。');
    }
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
