import path from 'node:path';
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, unlinkSync } from 'node:fs';
import { mkdir, opendir } from 'node:fs/promises';
import { directoryPath, openContent } from './resource-content.js';
import { identity, MAX_DIRECTORY_ITEMS, MAX_SELECTION, ResourceError, resolveEntry, stamp, visibleName } from './resource-files.js';

const ARCHIVE = 'CloudMoon Archive';
const key = name => name.normalize('NFC').toLowerCase();
const conflict = () => new ResourceError(409, '预设、目录或关联设置已变化，请刷新后重新确认');

async function protections(root) {
    const { file, stat } = await openContent(root, 'settings.json');
    try {
        if (stat.size > 64n * 1024n * 1024n) throw new ResourceError(413, '设置过大，无法核实预设关联');
        const settings = JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/, ''));
        if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) throw conflict();
        const current = settings?.oai_settings?.preset_settings_openai ?? settings?.preset_settings_openai;
        if (typeof current !== 'string' || !current) throw conflict();
        const names = new Map([['default', '默认预设']]);
        const profiles = settings.extension_settings?.connectionManager?.profiles ?? [];
        if (!Array.isArray(profiles)) throw conflict();
        for (const profile of profiles) {
            if (typeof profile?.preset === 'string') names.set(key(profile.preset), '连接配置关联');
        }
        names.set(key(current), '当前预设');
        return { current, names, version: stamp(stat) };
    } finally { await file.close(); }
}

async function folder(root, relative) {
    const { full, stat } = await resolveEntry(root, relative);
    if (!stat.isDirectory() || stat.dev !== root.device || !stat.ino) throw conflict();
    return { full, relative, id: identity(stat) };
}

async function contents(root, dir, signal) {
    const files = new Map();
    if (!dir) return files;
    let visited = 0;
    for await (const entry of await opendir(dir.full)) {
        signal.throwIfAborted();
        if (++visited > MAX_DIRECTORY_ITEMS) throw new ResourceError(413, '预设目录项目过多');
        if (!entry.name.endsWith('.json') || !visibleName(entry.name) || entry.name.length <= 5) continue;
        const name = entry.name.slice(0, -5);
        const { stat } = await resolveEntry(root, dir.relative + '/' + entry.name);
        if (!stat.isFile() || !stat.ino || stat.dev !== root.device || files.has(key(name))) throw conflict();
        files.set(key(name), { name, stat });
    }
    return files;
}

// Only the host's own OpenAI directory and its dedicated child are eligible.
// A missing archive stays missing until a confirmed move.
export async function presetList(root, action, signal, compare = false) {
    const relative = directoryPath(root, 'openAI_Settings');
    if (!relative || !visibleName(relative) || !['archive', 'restore', 'delete'].includes(action)) {
        throw new ResourceError(400, '当前环境不支持此预设操作');
    }
    const active = await folder(root, relative);
    const archive = action === 'delete' ? null : await folder(root, relative + '/' + ARCHIVE).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
    });
    const restoring = action === 'restore';
    const from = restoring ? archive : active, to = restoring ? active : archive;
    const source = await contents(root, from, signal);
    const target = await contents(root, to, signal);
    const protection = restoring ? null : await protections(root);
    if (protection && !source.has(key(protection.current))) throw conflict();
    const entries = [];
    for (const [id, { name, stat }] of source) {
        const other = target.get(id);
        // A crash between link and unlink leaves the same inode at both paths.
        // Only this exact pair can be completed, in either direction, on confirmation.
        const interrupted = other?.name === name && stat.nlink === 2n && stamp(other.stat) === stamp(stat);
        const reason = protection?.names.get(id) || (interrupted ? '' : other ? '目标已重名' : stat.nlink !== 1n ? '存在其他硬链接' : '');
        entries.push({ name, size: Number(stat.size), stamp: stamp(stat), interrupted, reason });
    }
    const duplicates = compare && action === 'archive'
        ? await duplicatePresets(root, entries, from, source, signal) : undefined;
    return { action, entries, from, to, protection, duplicates };
}

export function selectPresets(list, entries, current) {
    if (!Array.isArray(entries) || !entries.length || entries.length > MAX_SELECTION
        || new Set(entries.map(item => item?.name)).size !== entries.length) {
        throw new ResourceError(400, `请选择 1 至 ${MAX_SELECTION} 个不同的预设`);
    }
    if (list.protection && current !== list.protection.current) throw conflict();
    const files = new Map(list.entries.map(item => [item.name, item]));
    return entries.map(item => {
        const match = files.get(item?.name);
        if (!match || match.reason || match.stamp !== item.stamp) throw conflict();
        return match;
    });
}

// Only the explicit archive analysis reads content. Same-size candidates are
// streamed one at a time; neither hashes nor file contents leave the server.
async function duplicatePresets(root, entries, from, source, signal) {
    const counts = new Map(), groups = new Map();
    for (const { size } of entries) counts.set(size, (counts.get(size) || 0) + 1);
    let remaining = 128 * 1024 * 1024, files = 1000, skipped = 0, duplicates = 0;
    for (const item of entries) {
        signal.throwIfAborted();
        if (counts.get(item.size) < 2) continue;
        if (!item.size || item.size > remaining || files <= 0 || source.get(key(item.name)).stat.nlink !== 1n) {
            skipped++;
            continue;
        }
        remaining -= item.size;
        files--;
        const { file } = await openContent(root, from.relative + '/' + item.name + '.json', item.stamp);
        try {
            const hash = createHash('sha256');
            const stream = file.createReadStream({ autoClose: false, end: item.size - 1, signal });
            for await (const chunk of stream) hash.update(chunk);
            if (stream.bytesRead !== item.size || stamp(await file.stat({ bigint: true })) !== item.stamp) throw conflict();
            const digest = hash.digest('hex');
            const first = groups.get(digest);
            if (!first) groups.set(digest, item);
            else {
                first.duplicateGroup ??= ++duplicates;
                item.duplicateGroup = first.duplicateGroup;
            }
        } finally { await file.close(); }
    }
    return { groups: duplicates, skipped };
}

const inspect = file => lstatSync(file, { bigint: true });
function verifyDirectory(dir) {
    const stat = inspect(dir.full);
    if (!stat.isDirectory() || identity(stat) !== dir.id || realpathSync(dir.full) !== dir.full) throw conflict();
}

// Keep this metadata-only critical section synchronous with native preset saves.
// link is exclusive (unlike rename on POSIX). Never fall back to copy/delete.
function applyEntry(root, { action, from, to, protection }, entry) {
    verifyDirectory({ full: root.path, id: root.identity });
    verifyDirectory(from);
    if (action !== 'delete') verifyDirectory(to);
    if (protection && stamp(inspect(path.join(root.path, 'settings.json'))) !== protection.version) throw conflict();
    const file = entry.name + '.json';
    const source = path.join(from.full, file);
    const before = inspect(source);
    if (!before.isFile() || stamp(before) !== entry.stamp) throw conflict();
    if (action === 'delete') {
        if (!protection || before.nlink !== 1n || protection.names.has(key(entry.name))) throw conflict();
        unlinkSync(source);
        return;
    }
    const target = path.join(to.full, file);
    if (!entry.interrupted) linkSync(source, target);
    if (process.platform !== 'win32') {
        const fd = openSync(to.full, 'r');
        try { fsyncSync(fd); } finally { closeSync(fd); }
    }
    const linked = inspect(target);
    if (!linked.isFile() || linked.nlink !== 2n || identity(linked) !== identity(before)
        || stamp(inspect(source)) !== stamp(linked)) throw conflict();
    unlinkSync(source);
}

export async function applyPresets(root, list, entries, signal) {
    signal.throwIfAborted();
    if (list.action === 'archive' && !list.to) {
        verifyDirectory(list.from);
        await mkdir(path.join(list.from.full, ARCHIVE), { mode: 0o700 });
        list.to = await folder(root, list.from.relative + '/' + ARCHIVE);
    }
    let count = 0;
    const result = () => list.action === 'delete' ? { deleted: count } : { moved: count };
    for (const entry of entries) {
        signal.throwIfAborted();
        try { applyEntry(root, list, entry); }
        catch (error) {
            const reason = error instanceof ResourceError ? error.message : list.action === 'delete'
                ? '文件删除失败，请检查权限和文件状态' : error.code === 'EEXIST'
                ? '目标已存在，未覆盖' : '文件系统无法安全移动，请检查权限和硬链接支持';
            return { ...result(), stopped: entry.name, reason };
        }
        count++;
        if (count % 8 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return result();
}
