import path from 'node:path';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from 'node:fs';
import { lstat, open, opendir, realpath, statfs } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { archivedChat, hasVectorHeader, isVectorIndex, nativeAction, nativeIdentity, stableFile } from './resource-rules.js';

export const PAGE_SIZE = 50;
export const MAX_SELECTION = 200;
export const MAX_DIRECTORY_ITEMS = 4000;
export const SCAN_LIMIT = 40_000;
const MAX_DEPTH = 24;
const BIG_SCAN_TIME = 90_000;
const THUMBNAILS = Object.freeze({
    bg: ['thumbnailsBg', 'backgrounds'], avatar: ['thumbnailsAvatar', 'characters'], persona: ['thumbnailsPersona', 'avatars'],
});
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const IMAGE = /\.(?:png|jpe?g|webp|bmp|tiff?)$/i;
const SENSITIVE = /^(?:\..*|secrets?\.json|config\.ya?ml|credentials?\.json|id_(?:rsa|ed25519)|.*\.(?:key|pem|pfx|p12))$/i;
const DAY = 86_400_000;
const CATEGORIES = {
    chats: ['chats', 'groupChats', 'groups'], characters: ['characters'],
    images: ['backgrounds', 'avatars', 'userImages'], worlds: ['worlds'],
    presets: ['novelAI_Settings', 'koboldAI_Settings', 'openAI_Settings', 'textGen_Settings', 'instruct', 'context', 'sysprompt', 'reasoning'],
    config: ['themes', 'movingUI', 'quickreplies', 'comfyWorkflows'],
    regex: ['regex', 'regexScripts'], vectors: ['vectors'], backups: ['backups'], plugins: ['extensions'],
    cache: ['thumbnails'],
};

export class ResourceError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

export function isWithin(root, target) {
    const relative = path.relative(root, target);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

export function parts(relative) {
    if (typeof relative !== 'string' || relative.length > 4096) throw new ResourceError(400, '路径无效');
    if (!relative) return [];
    const segments = relative.split('/');
    if (segments.length > MAX_DEPTH || segments.some(name => !/^[^\\:\x00-\x1f\x7f]+$/u.test(name) || /^\.+$/.test(name) || /[. ]$/.test(name))) {
        throw new ResourceError(400, '路径无效');
    }
    return segments;
}

export function visibleName(name) {
    try { return parts(name).length === 1 && !SENSITIVE.test(name) && (process.platform !== 'win32' || !WINDOWS_DEVICE.test(name)); } catch { return false; }
}

export async function openRoot(target) {
    const actual = await realpath(target);
    const stat = await lstat(actual, { bigint: true });
    if (!stat.isDirectory() || actual === path.parse(actual).root) throw new ResourceError(403, '目录不可用');
    return { path: actual, identity: identity(stat, actual), device: stat.dev };
}

export function identity(stat, filename = '') { return `${stat.dev}:${stat.ino || filename}`; }
export function stamp(stat) { return `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.nlink}`; }
function alloc(stat) { return process.platform !== 'win32' && typeof stat.blocks === 'bigint' ? Number(stat.blocks) * 512 : null; }
function isRemoved(error) { return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'; }

export async function resolveEntry(root, relative) {
    const segments = parts(relative);
    let full = root.path;
    let stat = await lstat(full, { bigint: true });
    if (!stat.isDirectory() || identity(stat, full) !== root.identity || await realpath(full) !== full) throw new ResourceError(403, '目录已变化');
    for (const [index, name] of segments.entries()) {
        if (!visibleName(name)) throw new ResourceError(403, '路径受保护');
        full = path.join(full, name);
        if (root.excludes?.some(excluded => isWithin(excluded, full))) throw new ResourceError(403, '路径不在此范围');
        stat = await lstat(full, { bigint: true });
        if (stat.isSymbolicLink() || (!stat.isDirectory() && (index < segments.length - 1 || !stat.isFile()))) throw new ResourceError(403, '文件类型受保护');
    }
    if (segments.length && await realpath(full) !== full) throw new ResourceError(403, '路径已变化');
    return { full, stat };
}

async function resolveChild(full) {
    const stat = await lstat(full, { bigint: true });
    if ((!stat.isFile() && !stat.isDirectory()) || await realpath(full) !== full) {
        throw new ResourceError(403, '文件类型或路径受保护');
    }
    return { full, stat };
}

export function categoryFor(root, relative, directory) {
    if (root.kind === 'character-cache') return 'cache';
    if (root.kind === 'user') {
        const full = path.join(root.path, relative);
        for (const [category, keys] of Object.entries(CATEGORIES)) {
            if (keys.some(key => root.directories[key] && isWithin(root.directories[key], full))) return category;
        }
    }
    if (root.kind === 'install' && /^(?:plugins|public\/scripts\/extensions)(?:\/|$)/.test(relative)) return 'plugins';
    if (directory) return 'other';
    if (IMAGE.test(relative) || /\.(?:gif|avif|svg|apng)$/i.test(relative)) return 'images';
    if (/\.jsonl$/i.test(relative)) return 'chats';
    if (/\.(?:ya?ml|toml|ini)$/i.test(relative) || relative === 'settings.json') return 'config';
    return 'other';
}

function cleanupDirectories(root, start) {
    if (root.kind === 'character-cache') return start ? [] : [''];
    return Object.keys(THUMBNAILS).map(type => 'thumbnails/' + type)
        .filter(relative => !start || relative === start || relative.startsWith(start + '/'));
}

function cleanupRule(root, relative, stat) {
    if (!stableFile(root, stat)) return null;
    if (root.kind === 'character-cache' && /^[0-9a-f]{32}$|^[0-9a-f]{64}$/.test(relative)) return { risk: 'rebuild' };
    if (root.kind !== 'user') return null;
    const target = path.join(root.path, relative);
    if (root.directories.backups === path.dirname(target) && /^chat_[a-z0-9_]+_\d{8}-\d{6}\.jsonl$/i.test(path.basename(target))) {
        return { risk: 'backup' };
    }
    if (root.directories.userImages && isWithin(root.directories.userImages, path.dirname(target))
        && /\.(?:png|jpe?g|webp|bmp|tiff?|gif|avif|apng)$/i.test(target)) return { risk: 'user-image' };
    const [parent, type, name, extra] = relative.split('/');
    if (parent !== 'thumbnails' || !Object.hasOwn(THUMBNAILS, type) || !name || extra || !IMAGE.test(name)) return null;
    const [thumbKey, sourceKey] = THUMBNAILS[type];
    const source = root.directories[sourceKey];
    if (!source || root.directories[thumbKey] !== path.join(root.path, parent, type)) return null;
    return { risk: 'rebuild', source, name, old: Date.now() - Number(stat.mtimeMs) >= DAY };
}

async function riskFor(root, relative, stat, category) {
    const rule = cleanupRule(root, relative, stat);
    if (rule?.old) {
        const source = path.relative(root.path, rule.source).split(path.sep).join('/');
        const origin = await resolveEntry(root, source).catch(() => null);
        if (origin?.stat.isDirectory()) {
            const missing = await lstat(path.join(origin.full, rule.name)).then(() => false, error => error?.code === 'ENOENT');
            if (missing) return 'safe';
        }
    }
    if (rule) return rule.risk;
    if (root.kind === 'install' || category === 'chats' || category === 'characters' || category === 'worlds'
        || category === 'presets' || category === 'config' || category === 'vectors' || category === 'plugins') return 'protected';
    return root.kind === 'user' && ['images', 'backups'].includes(category) ? 'user' : 'unknown';
}

async function verifiedVector(root, relative, stat) {
    if (!isVectorIndex(root, relative, stat)) return false;
    try {
        const { full } = await resolveEntry(root, relative);
        const file = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
            if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) return false;
            const buffer = Buffer.alloc(4096);
            const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
            return hasVectorHeader(buffer.subarray(0, bytesRead));
        } finally { await file.close(); }
    } catch { return false; }
}

export async function describe(root, relative, stat) {
    const directory = stat.isDirectory();
    const category = categoryFor(root, relative, directory);
    const edit = !directory && stat.nlink === 1n && stat.dev === root.device && stat.ino ? nativeIdentity(root, relative) : null;
    const native = edit && stableFile(root, stat) ? edit : null;
    const vector = category === 'vectors' && await verifiedVector(root, relative, stat);
    const archive = archivedChat(root, relative, stat);
    const risk = native ? 'native' : vector ? 'vector' : archive ? 'archived-chat' : await riskFor(root, relative, stat, category);
    let protection = null;
    if (directory) protection = '请展开文件夹并选择其中的文件';
    else if (!native && edit) protection = '最近一分钟内有变更，请稍后刷新再删除';
    else if (stat.nlink !== 1n || stat.dev !== root.device || !stat.ino) protection = '文件与其他位置共享或文件系统标识无法核实';
    else if (risk === 'protected' || root.kind !== 'user' && root.kind !== 'character-cache') protection = '系统、配置或来源无法核实的数据';
    else if (['unknown', 'user'].includes(risk)) protection = '酒馆未提供已核实的管理方式';
    return {
        root: root.id, path: relative, name: relative.split('/').at(-1),
        directory, category, native, edit, risk, protection,
        size: directory ? null : Number(stat.size), allocated: directory ? null : alloc(stat),
        modified: Number(stat.mtimeMs), stamp: stamp(stat),
    };
}

async function directoryBytes(root, full, depth, budget, signal, seen = new Set()) {
    let total = 0;
    const dir = await opendir(full).catch(() => null);
    if (!dir) return null;
    for await (const entry of dir) {
        signal.throwIfAborted();
        if (--budget.remaining < 0 || Date.now() >= budget.deadline) return null;
        if (!visibleName(entry.name) || entry.isSymbolicLink()) continue;
        const target = path.join(full, entry.name);
        if (root.excludes?.some(excluded => isWithin(excluded, target))) continue;
        const child = await resolveChild(target).catch(() => null);
        if (!child) return null;
        const key = identity(child.stat, child.full);
        if (seen.has(key)) continue;
        if (child.stat.isDirectory() || child.stat.nlink > 1n) seen.add(key);
        if (child.stat.isDirectory()) {
            if (depth >= MAX_DEPTH) return null;
            const bytes = await directoryBytes(root, child.full, depth + 1, budget, signal, seen);
            if (bytes === null) return null;
            total += bytes;
        } else total += Number(child.stat.size);
    }
    return total;
}

export async function listFiles(root, options, signal) {
    const relative = options.path ?? '';
    const wholeFolder = options.wholeFolder === '1';
    const depth = parts(relative).length;
    const { full, stat } = await resolveEntry(root, relative);
    if (!stat.isDirectory()) throw new ResourceError(400, '请选择文件夹');
    if (depth >= MAX_DEPTH) return { rows: [], page: 0, pageSize: PAGE_SIZE, total: 0, files: 0, folders: 0, skipped: 0, partial: true, wholeFolder };
    const dir = await opendir(full);
    let visited = 0, files = 0, folders = 0, skipped = 0;
    const rows = [];
    const query = String(options.q || '').slice(0, 150).toLocaleLowerCase().trim();
    const decimalSizes = { '10MB': 10_000_000, '100MB': 100_000_000, '1GB': 1_000_000_000 };
    const minSize = Object.hasOwn(decimalSizes, options.min) ? decimalSizes[options.min]
        : [10, 100, 1024].includes(Number(options.min)) ? Number(options.min) * 1048576 : 0;
    const sort = options.sort;
    const measureDirectories = !wholeFolder && (sort === 'size' || minSize > 0);
    const deadline = Date.now() + 4000;
    for await (const entry of dir) {
        signal.throwIfAborted();
        if (++visited > MAX_DIRECTORY_ITEMS || Date.now() >= deadline) break;
        if (!visibleName(entry.name)) continue;
        const child = relative ? relative + '/' + entry.name : entry.name;
        if (root.excludes?.some(excluded => isWithin(excluded, path.join(full, entry.name)))) continue;
        const result = await resolveChild(path.join(full, entry.name)).catch(() => null);
        if (!result) { skipped++; continue; }
        const directory = result.stat.isDirectory();
        if (directory) folders++; else files++;
        if (wholeFolder) {
            if (directory) continue;
        } else {
            if (query && !entry.name.toLocaleLowerCase().includes(query)) continue;
            if (minSize && !directory && Number(result.stat.size) <= minSize) continue;
            if (options.category && options.category !== categoryFor(root, child, directory)) continue;
        }
        rows.push({ child, full: result.full, stat: result.stat, name: entry.name, directory, bytes: directory ? null : Number(result.stat.size) });
    }
    let incompleteSizes = false;
    if (measureDirectories) {
        const budget = { remaining: SCAN_LIMIT, deadline };
        for (const row of rows) {
            if (!row.directory) continue;
            if (budget.remaining > 0 && Date.now() < deadline) {
                row.bytes = await directoryBytes(root, row.full, depth + 1, budget, signal).catch(() => {
                    signal.throwIfAborted();
                    return null;
                });
            }
            if (row.bytes === null) incompleteSizes = true;
        }
    }
    const matches = minSize && !wholeFolder ? rows.filter(row => row.bytes !== null && row.bytes > minSize) : rows;
    const order = options.direction === 'desc' ? -1 : 1;
    const collator = new Intl.Collator('zh', { numeric: true });
    matches.sort((a, b) => Number(b.directory) - Number(a.directory)
        || (sort === 'size' ? Number(a.bytes === null) - Number(b.bytes === null) : 0) || order * (
        (sort === 'size' ? (a.bytes ?? 0) - (b.bytes ?? 0) : sort === 'time' ? Number(a.stat.mtimeMs - b.stat.mtimeMs) : 0)
        || collator.compare(a.name, b.name)
    ));
    const page = wholeFolder ? 0 : Math.min(Math.max(0, Math.trunc(Number(options.page)) || 0), Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));
    const pageRows = [];
    const partial = () => visited > MAX_DIRECTORY_ITEMS || Date.now() >= deadline;
    for (const { child, stat, directory, bytes } of wholeFolder ? matches : matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
        signal.throwIfAborted();
        if (wholeFolder && partial()) break;
        const item = await describe(root, child, stat);
        if (directory && measureDirectories) item.folderBytes = bytes;
        pageRows.push(item);
    }
    return { rows: pageRows, page, pageSize: PAGE_SIZE, total: matches.length, files, folders, skipped, partial: partial(), incompleteSizes, wholeFolder };
}

function confirmOrphan(root, rule, allowRecent = false) {
    if ((!rule?.old && !allowRecent) || !rule?.source) return false;
    return sourceFileMissing(root, rule.source, rule.name);
}

function sourceFileMissing(root, source, name) {
    if (!visibleName(name)) return false;
    const relative = path.relative(root.path, source).split(path.sep).join('/');
    const directory = verifyPathSync(root, parts(relative));
    if (!directory.stat.isDirectory()) return false;
    try { lstatSync(path.join(directory.full, name)); return false; }
    catch (error) { return error?.code === 'ENOENT'; }
}

export function isOrphanedCharacterChat(root, action) {
    const characters = root.directories?.characters;
    if (action?.kind !== 'chat' || !characters || characters === root.path) return false;
    try { return sourceFileMissing(root, characters, action.avatar); }
    catch { return false; }
}

function verifyPathSync(root, segments) {
    let full = root.path;
    let stat = lstatSync(full, { bigint: true });
    if (!stat.isDirectory() || identity(stat, full) !== root.identity || realpathSync(full) !== full) throw new ResourceError(409, '目录已变化');
    for (const [index, name] of segments.entries()) {
        if (!visibleName(name)) throw new ResourceError(403, '路径受保护');
        full = path.join(full, name);
        stat = lstatSync(full, { bigint: true });
        if (stat.isSymbolicLink() || (index < segments.length - 1 && !stat.isDirectory())) throw new ResourceError(409, '目录已变化');
    }
    if (realpathSync(full) !== full) throw new ResourceError(409, '路径已变化');
    return { full, stat };
}

export function deleteConfirmed(root, entry, mode, expectedNative) {
    let fd;
    try {
        const segments = parts(entry.path);
        const rulePath = verifyPathSync(root, segments);
        const previous = rulePath.stat;
        const vector = mode === 'manual' && entry.risk === 'vector' && isVectorIndex(root, entry.path, previous);
        const archive = mode === 'manual' && entry.risk === 'archived-chat' && archivedChat(root, entry.path, previous);
        const action = expectedNative ? nativeAction(root, entry.path, previous) : null;
        const native = action?.kind === expectedNative && Boolean(action);
        if (expectedNative === 'chat' && !isOrphanedCharacterChat(root, action)) {
            return { skipped: '无法确认角色卡仍不存在，请刷新目录' };
        }
        const rule = vector || archive || native ? { risk: entry.risk } : cleanupRule(root, entry.path, previous);
        if (!rule || (mode !== 'manual' && ['backup', 'user-image'].includes(rule.risk)) || stamp(previous) !== entry.stamp || (['safe', 'linked-cache'].includes(mode) && !confirmOrphan(root, rule, mode === 'linked-cache'))) return { skipped: '文件已变化或不符合清理条件' };
        let target = rulePath.full;
        if (process.platform === 'linux') {
            // Anchor the unlink to the validated parent directory on Linux.
            const parent = verifyPathSync(root, segments.slice(0, -1));
            fd = openSync(parent.full, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
            if (identity(fstatSync(fd, { bigint: true })) !== identity(parent.stat)) return { skipped: '目录已变化' };
            const anchored = `/proc/self/fd/${fd}`;
            if (realpathSync(anchored) !== parent.full) return { skipped: '目录已变化' };
            target = path.join(anchored, segments.at(-1));
        }
        if (vector) {
            const index = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
            try {
                const header = Buffer.alloc(4096);
                if (stamp(fstatSync(index, { bigint: true })) !== entry.stamp
                    || !hasVectorHeader(header.subarray(0, readSync(index, header, 0, header.length, 0)))) {
                    return { skipped: '向量索引格式或状态已变化' };
                }
            } finally { closeSync(index); }
        }
        if (stamp(lstatSync(target, { bigint: true })) !== entry.stamp) return { skipped: '文件已变化' };
        unlinkSync(target);
        return { size: Number(previous.size), allocated: alloc(previous) };
    } catch (error) {
        if (isRemoved(error) || error instanceof ResourceError) return { skipped: '文件已移除或路径已变化' };
        return { failed: ['EACCES', 'EPERM', 'EBUSY', 'EROFS'].includes(error?.code) ? '文件正在使用、权限不足或磁盘只读' : '系统拒绝删除' };
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

function addTop(list, entry) {
    if (list.length === 12 && entry.size <= list.at(-1).size) return;
    list.push(entry);
    list.sort((a, b) => b.size - a.size);
    if (list.length > 12) list.pop();
}

function addSize(total, entry) {
    total.size += entry.size;
    total.allocated = total.allocated === null || entry.allocated === null ? null : total.allocated + entry.allocated;
}

export class StorageScan {
    constructor(roots, { cleanup = null, startPath = '' } = {}) {
        parts(startPath);
        this.pending = roots.flatMap(root => (cleanup ? cleanupDirectories(root, startPath) : [startPath])
            .map(relative => ({ root, relative })));
        this.stack = [];
        this.seen = new Set();
        this.matched = [];
        this.cleanup = cleanup;
        this.safe = { files: 0, size: 0, allocated: 0 };
        this.categories = Object.create(null);
        this.totals = Object.create(null);
        this.files = [];
        this.directories = [];
        this.visited = 0;
        this.skipped = 0;
        this.done = false;
        this.partial = false;
        this.started = Date.now();
    }
    async push(root, relative, full, stat, opaque) {
        const key = identity(stat, full);
        if (this.seen.has(key)) return;
        const dir = await opendir(full);
        this.seen.add(key);
        this.stack.push({ root, relative, dir, opaque, size: 0, allocated: 0, fileCount: 0, folderCount: 0 });
    }
    async pop() {
        const frame = this.stack.pop();
        await frame.dir.close().catch(() => {});
        const { root, relative, size, allocated, opaque, fileCount, folderCount } = frame;
        const parent = this.stack.at(-1);
        if (parent) {
            addSize(parent, frame);
            parent.fileCount += fileCount;
            parent.folderCount += folderCount + 1;
        } else {
            const total = this.totals[root.id] ??= { size: 0, allocated: 0, fileCount: 0, folderCount: 0 };
            addSize(total, frame);
            total.fileCount += fileCount;
            total.folderCount += folderCount;
        }
        if (relative && !opaque && !this.cleanup) addTop(this.directories, { root: root.id, path: relative, size, allocated, fileCount, folderCount });
    }
    async step(signal) {
        const deadline = Date.now() + 450;
        for (let work = 0; work < 500 && Date.now() <= deadline; work++) {
            signal.throwIfAborted();
            if (this.visited >= SCAN_LIMIT || Date.now() - this.started > BIG_SCAN_TIME || this.matched.length >= MAX_SELECTION) {
                this.partial = true;
                await this.close();
                break;
            }
            const frame = this.stack.at(-1);
            if (!frame) {
                const next = this.pending.shift();
                if (!next) { this.done = true; break; }
                try {
                    const { full, stat } = await resolveEntry(next.root, next.relative);
                    if (stat.isDirectory()) await this.push(next.root, next.relative, full, stat, Boolean(next.root.opaque));
                } catch (error) {
                    if (!isRemoved(error)) this.skipped++;
                }
                continue;
            }
            const entry = await frame.dir.read().catch(() => { this.skipped++; return null; });
            if (!entry) { await this.pop(); continue; }
            this.visited++;
            if (!visibleName(entry.name)) continue;
            const { root } = frame;
            const relative = frame.relative ? frame.relative + '/' + entry.name : entry.name;
            if (relative.split('/').length > MAX_DEPTH) { this.skipped++; continue; }
            const fullPath = path.join(root.path, relative);
            if (root.excludes?.some(excluded => isWithin(excluded, fullPath))) continue;
            try {
                const { full, stat } = await resolveChild(fullPath);
                if (stat.isDirectory()) {
                    await this.push(root, relative, full, stat, frame.opaque);
                    continue;
                }
                const identityKey = identity(stat, full);
                if (this.seen.has(identityKey)) continue;
                // Single-link files cannot be encountered through a different
                // directory unless that directory was already visited.
                if (stat.nlink > 1n) this.seen.add(identityKey);
                const size = Number(stat.size), allocated = alloc(stat);
                addSize(frame, { size, allocated });
                frame.fileCount++;
                const category = frame.opaque ? 'other' : categoryFor(root, relative, false);
                addSize(this.categories[category] ??= { size: 0, allocated: 0 }, { size, allocated });
                if (!frame.opaque && !this.cleanup) addTop(this.files, { root: root.id, path: relative, size, allocated });
                const rule = cleanupRule(root, relative, stat);
                if (rule && (rule.old || this.cleanup === 'deep' && rule.risk === 'rebuild')) {
                    const info = await describe(root, relative, stat);
                    if (info.risk === 'safe') { this.safe.files++; addSize(this.safe, info); }
                    if (this.cleanup === 'deep' || this.cleanup === 'safe' && info.risk === 'safe') this.matched.push(info);
                }
            } catch { this.skipped++; }
        }
        return this.progress();
    }
    progress() {
        const totals = { ...this.totals };
        const open = this.stack[0];
        if (open) {
            const current = totals[open.root.id] = { ...(totals[open.root.id] ?? { size: 0, allocated: 0, fileCount: 0, folderCount: 0 }) };
            for (const frame of this.stack) {
                addSize(current, frame);
                current.fileCount += frame.fileCount;
                current.folderCount += frame.folderCount;
            }
        }
        return {
            done: this.done, partial: this.partial || this.skipped > 0, visited: this.visited, skipped: this.skipped,
            at: new Date().toISOString(), categories: this.categories, totals, safe: this.safe,
            files: this.files, directories: this.directories,
        };
    }
    async rankActions(roots, signal) {
        return Promise.all(this.files.map(async item => {
            signal.throwIfAborted();
            const root = roots.find(root => root.id === item.root);
            if (!root) return item;
            try {
                const { stat } = await resolveEntry(root, item.path);
                if (!stat.isFile()) return item;
                return describe(root, item.path, stat);
            } catch { return item; }
        }));
    }

    async close() {
        this.done = true;
        this.pending.length = 0;
        while (this.stack.length) await this.pop();
        this.seen.clear();
    }
}

export async function filesystemStats(roots) {
    const devices = new Set(), result = [];
    for (const root of roots) {
        const device = root.device || path.parse(root.path).root;
        if (devices.has(device)) continue;
        devices.add(device);
        const stat = await statfs(root.path, { bigint: true }).catch(() => null);
        result.push({
            label: root.label,
            total: stat?.blocks > 0n ? Number(stat.blocks * stat.bsize) : null,
            used: stat?.blocks > 0n ? Number((stat.blocks - stat.bfree) * stat.bsize) : null,
            available: stat?.blocks > 0n ? Number(stat.bavail * stat.bsize) : null,
        });
    }
    return result;
}

export function rootToken(roots) {
    return createHash('sha256').update(JSON.stringify(roots.map(root => [root.id, root.path, root.identity]))).digest('hex');
}
