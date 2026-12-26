import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { access, lstat, open, readFile } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import {
    ResourceError, StorageScan, MAX_DIRECTORY_ITEMS, describe, deleteConfirmed, filesystemStats,
    isOrphanedCharacterChat, isWithin, listFiles, openRoot, resolveEntry, rootToken, stamp, visibleName,
} from './resource-files.js';

import { applyPresets, presetList, selectPresets } from './preset-archive.js';
import { allowUserConfirmation, nativeAction } from './resource-rules.js';
import { contentType, directoryPath, openContent, readCard, validateArchive } from './resource-content.js';
import { preserveEmbeddedWorld } from './resource-embedded-world.js';
import { compareResources, contentPreview, linkedAvatarCache, linkedWorldFile, primaryWorld, relatedChats, worldDeletionStatuses, worldReferences } from './resource-relations.js';

const keyFor = item => JSON.stringify([item.root, item.path]);
const hasScopedNativeDelete = action => ['character', 'world'].includes(action?.kind) || action?.kind === 'chat' && action.orphan === true;
const WORLD_DELETE_MESSAGES = {
    referenced: '世界书仍有引用，请在酒馆中先解除引用',
    unknown: '部分引用无法核实。删除后，仍依赖这本世界书的旧记录可能失去关联。',
};
const PREFIX = '/resources';
const JOB_IDLE = 15_000;
const PLAN_EXPIRY = 120_000;
const MAX_JOBS = 4;
const PROCESS_START = Math.round(performance.timeOrigin);
const PROCESS_ID = randomUUID();

const exists = file => access(file).then(() => true, () => false);
const hash = value => createHash('sha256').update(value).digest('hex');

function externalAllowed(folder, excluded) {
    const volume = path.parse(folder).root;
    if (path.dirname(folder) === volume) return false;
    const restricted = process.platform === 'win32'
        ? ['Windows', 'ProgramData', 'System Volume Information']
        : ['dev', 'etc', 'proc', 'sys', 'run', 'private/etc', 'private/var/db', 'System'];
    if (restricted.some(name => isWithin(path.join(volume, name), folder))) return false;
    const homeBranches = process.platform === 'win32' ? ['Users'] : ['home', 'Users', 'root'];
    if (homeBranches.some(name => isWithin(path.join(volume, name), folder)) && !isWithin(os.homedir(), folder)) return false;
    return !excluded.some(target => isWithin(target, folder) || isWithin(folder, target));
}

async function scopes(request, { dataRoot, installRoot, externalRoots, singleUserAdmin }) {
    const { profile, directories } = request.user ?? {};
    if (!profile || profile.enabled !== true || typeof profile.handle !== 'string' || !visibleName(profile.handle)
        || profile.handle.startsWith('_') || !directories?.root || typeof dataRoot !== 'string') {
        throw new ResourceError(403, '酒馆未验证当前用户或数据目录');
    }
    // Use the directory derived by SillyTavern's user middleware. Require it
    // to be a direct, real child of DATA_ROOT, with the session's own handle.
    const expected = path.resolve(dataRoot, profile.handle);
    if (path.resolve(directories.root) !== expected) throw new ResourceError(403, '用户目录不匹配');
    const data = await openRoot(dataRoot);
    const userPath = path.join(data.path, profile.handle);
    if (!(await lstat(userPath)).isDirectory()) throw new ResourceError(403, '用户目录不可用');
    const user = await openRoot(userPath);
    if (user.path !== userPath || !isWithin(data.path, user.path)) throw new ResourceError(403, '用户目录不可用');
    const ownedDirectories = Object.create(null);
    for (const [key, directory] of Object.entries(directories)) {
        if (typeof directory !== 'string') continue;
        const resolved = path.resolve(directory);
        if (isWithin(expected, resolved)) ownedDirectories[key] = path.join(user.path, path.relative(expected, resolved));
    }
    const owner = hash(profile.handle + '\0' + user.path);
    const roots = [{ ...user, id: 'user', label: '我的数据', kind: 'user', directories: ownedDirectories }];
    const admin = profile.admin === true && (request.session?.handle === profile.handle || singleUserAdmin && !request.session?.handle);
    if (!admin) return { owner, roots, admin };

    const install = await openRoot(installRoot).catch(() => null);
    if (install && install.path !== data.path && !isWithin(user.path, install.path) && await exists(path.join(install.path, 'public', 'script.js'))) {
        roots.push({ ...install, id: 'install', label: '酒馆安装目录', kind: 'install', excludes: isWithin(install.path, data.path) ? [data.path] : [] });
    }
    const cachePath = path.join(data.path, '_cache', 'characters');
    const cache = await openRoot(cachePath).catch(() => null);
    if (cache?.path === cachePath) roots.push({ ...cache, id: 'character-cache', label: '全局角色解析缓存', kind: 'character-cache' });
    const excluded = [data.path, install?.path].filter(Boolean);
    for (const [index, folder] of externalRoots.entries()) {
        if (typeof folder !== 'string' || !path.isAbsolute(folder)) continue;
        const external = await openRoot(folder).catch(() => null);
        if (!external || !externalAllowed(external.path, excluded)) continue;
        excluded.push(external.path);
        roots.push({ ...external, id: `external-${index + 1}`, label: `外部目录 ${index + 1}`, kind: 'external' });
    }
    const aggregate = { ...data, id: 'data', label: '其余酒馆数据目录', kind: 'aggregate', opaque: true, excludes: roots.map(root => root.path).filter(target => isWithin(data.path, target)) };
    return { owner, roots, admin, aggregate };
}

async function environmentStats() {
    const linux = process.platform === 'linux' || process.platform === 'android';
    const meminfo = linux ? await readFile('/proc/meminfo', 'utf8').catch(() => '') : '';
    const memory = key => {
        const match = meminfo.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
        return match ? Number(match[1]) * 1024 : null;
    };
    const container = linux && (await exists('/.dockerenv') || await exists('/run/.containerenv') || Boolean(process.env.container));
    const [cgroupLimit, cgroupUsed] = container
        ? await Promise.all(['memory.max', 'memory.current'].map(file => readFile('/sys/fs/cgroup/' + file, 'utf8').then(value => {
            const bytes = Number(value.trim());
            return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
        }).catch(() => null))) : [null, null];
    const total = memory('MemTotal') ?? (os.totalmem() || null);
    const available = linux ? memory('MemAvailable') : process.platform === 'win32' ? os.freemem() : null;
    const swapTotal = memory('SwapTotal'), swapFree = memory('SwapFree');
    return {
        container, cores: os.cpus().length || null, availableCores: os.availableParallelism?.() || null,
        load: process.platform === 'win32' ? null : os.loadavg(),
        memory: { total, available, used: total !== null && available !== null ? Math.max(0, total - available) : null },
        swap: { total: swapTotal, used: swapTotal !== null && swapFree !== null ? swapTotal - swapFree : null },
        cgroup: { limit: cgroupLimit, used: cgroupUsed },
        process: { ...process.memoryUsage(), uptime: process.uptime() },
    };
}

function publicRoots(roots) { return roots.map(({ id, label, kind }) => ({ id, label, kind })); }
function getRoot(roots, id) {
    const root = roots.find(item => item.id === id);
    if (!root) throw new ResourceError(403, '当前用户无权访问此目录');
    return root;
}

function allowAction(item, mode) {
    return item.risk === 'safe' || (mode !== 'safe' && item.risk === 'rebuild') || (mode === 'manual' && ['backup', 'user-image', 'vector', 'native', 'archived-chat'].includes(item.risk));
}

export function createResourceRoutes(router, {
    dataRoot = () => globalThis.DATA_ROOT, installRoot = process.cwd(), singleUserAdmin = false, externalRoots = [],
} = {}) {
    const jobs = new Map(), plans = new Map(), writers = new Set();
    let readers = 0;
    let compatibility;
    async function supportsRelations() {
        compatibility ??= readFile(path.join(installRoot, 'package.json'), 'utf8')
            .then(raw => {
                const app = JSON.parse(raw);
                return app.name === 'sillytavern' && ['1.18.0', '1.19.0'].includes(app.version);
            }).catch(() => false);
        return compatibility;
    }

    async function requireRelations() {
        if (!await supportsRelations()) throw new ResourceError(409, '关联管理需要已核实数据结构的 SillyTavern 1.18.0 或 1.19.0');
    }

    async function readBounded(operation) {
        if (readers >= MAX_JOBS) throw new ResourceError(429, '文件读取繁忙，请稍后重试');
        readers++;
        try { return await operation(); }
        finally { readers--; }
    }
    const dropJob = (id, job) => {
        if (jobs.get(id) !== job) return;
        jobs.delete(id);
        clearTimeout(job.timer);
        job.controller.abort();
        if (!job.busy) void job.scan.close();
    };
    const extend = (id, job) => {
        clearTimeout(job.timer);
        job.timer = setTimeout(() => dropJob(id, job), JOB_IDLE);
        job.timer.unref?.();
    };
    const savePlan = (scope, entries, mode, roots) => {
        if (!entries.length) return { plan: null, entries };
        for (const [id, plan] of plans) {
            if (plan.expires <= Date.now() || plan.owner === scope.owner) plans.delete(id);
        }
        if (plans.size >= 12) plans.delete(plans.keys().next().value);
        const plan = randomUUID();
        plans.set(plan, { owner: scope.owner, token: rootToken(roots), entries, mode, expires: Date.now() + PLAN_EXPIRY, nativeRuns: new Map() });
        return { plan, entries };
    };

    function readPlan(scope, id, presetAction = null) {
        const plan = plans.get(id);
        if (!plan || (plan.presetAction ?? null) !== presetAction || plan.owner !== scope.owner || plan.expires <= Date.now() || plan.token !== rootToken(scope.roots)) {
            throw new ResourceError(409, '清理预览已使用或过期，请重新预览');
        }
        return plan;
    }

    async function checkNative(scope, item) {
        if (!item?.native) throw new ResourceError(400, '所选文件没有可用的原生删除操作');
        const root = getRoot(scope.roots, item.root);
        const { full, stat } = await resolveEntry(root, item.path);
        if (stamp(stat) !== item.stamp || !nativeAction(root, item.path, stat)) {
            throw new ResourceError(409, '文件已变化，请重新预览');
        }
        return full;
    }

    function route(method, name, handler) {
        router[method](PREFIX + name, async (request, response) => {
            response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            const controller = new AbortController();
            const abort = () => controller.abort();
            response.once?.('close', abort);
            try {
                if (method === 'post' && (!request.is?.('application/json') || request.get?.('X-CLA-Resource') !== '1')) {
                    throw new ResourceError(403, '资源管理请求无效');
                }
                if (name.startsWith('/presets') && request.session?.handle && request.session.handle !== request.user?.profile?.handle) {
                    throw new ResourceError(403, '会话与账号不匹配');
                }
                const scope = await scopes(request, { dataRoot: dataRoot(), installRoot, externalRoots, singleUserAdmin });
                const result = await handler(scope, method === 'get' ? request.query ?? {} : request.body ?? {}, controller.signal, response);
                if (!controller.signal.aborted && !response.headersSent) response.json({ ok: true, ...result });
            } catch (error) {
                if (!controller.signal.aborted && !response.headersSent) {
                    const status = error instanceof ResourceError ? error.status : { ENOENT: 404, ENOTDIR: 404, EACCES: 403, EPERM: 403, EROFS: 403 }[error.code] ?? 503;
                    const message = error instanceof ResourceError ? error.message : status === 403 ? '服务端账户没有所需的文件权限，或磁盘为只读'
                        : status === 404 ? '文件或目录不存在，请刷新列表' : '目录或资源暂不可用';
                    response.status(status).json({ ok: false, error: message });
                }
            } finally {
                response.removeListener?.('close', abort);
            }
        });
    }

    route('get', '/presets', (scope, query, signal) => readBounded(async () => {
        const { entries, duplicates } = await presetList(scope.roots[0], query.action, signal, query.duplicates === '1');
        return { entries, duplicates };
    }));
    route('post', '/presets/preview', (scope, body, signal) => readBounded(async () => {
        const list = await presetList(scope.roots[0], body.action, signal);
        const entries = selectPresets(list, body.entries, body.current);
        signal.throwIfAborted();
        const result = savePlan(scope, entries, 'presets', scope.roots);
        plans.get(result.plan).presetAction = body.action;
        return result;
    }));
    route('post', '/presets/confirm', async (scope, body, signal) => {
        if (body.confirm !== true || !['archive', 'restore', 'delete'].includes(body.action)) throw new ResourceError(400, '请确认本次预设操作');
        const plan = readPlan(scope, body.plan, body.action);
        if (writers.size) throw new ResourceError(429, '已有文件操作正在执行');
        plans.delete(body.plan);
        writers.add(scope.owner);
        try {
            const root = scope.roots[0];
            const list = await presetList(root, body.action, signal);
            const entries = selectPresets(list, plan.entries, body.current);
            return await applyPresets(root, list, entries, signal);
        } finally { writers.delete(scope.owner); }
    });

    route('get', '/access', async scope => ({ roots: publicRoots(scope.roots), admin: scope.admin, relations: await supportsRelations(), worldDeleteChoices: true,
        presetArchive: Boolean(directoryPath(scope.roots[0], 'openAI_Settings')),
        presetDelete: Boolean(directoryPath(scope.roots[0], 'openAI_Settings')),
        collections: Object.fromEntries(['characters', 'worlds'].map(key => [key, directoryPath(scope.roots[0], key)])) }));
    for (const [name, handler] of [
        ['content', (root, input, signal) => contentPreview(root, input.path, input.stamp, input, signal)],
        ['related-chats', (root, input, signal) => relatedChats(root, input.path, input.stamp, input, signal)],
        ['world-references', (root, input, signal) => worldReferences(root, input.path, input.stamp, { page: input.page }, signal)],
        ['compare', compareResources],
    ]) {
        route('get', '/' + name, async (scope, query, signal) => {
            await requireRelations();
            return readBounded(() => handler(getRoot(scope.roots, 'user'), query, signal));
        });
    }

    async function sendFile(root, relative, expected, signal, response, image = false) {
        return readBounded(async () => {
            const { file, stat } = await openContent(root, relative, expected);
            try {
                const length = Number(stat.size);
                let mime = 'image/png';
                if (image === 'picture') {
                    if (length > 24 * 1024 * 1024) throw new ResourceError(413, '图片超过 24 MiB 预览上限');
                    const header = Buffer.alloc(32);
                    const { bytesRead } = await file.read(header, 0, header.length, 0);
                    const bytes = header.subarray(0, bytesRead);
                    if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('ascii', 12, 16) === 'IHDR') {
                        if (header.readUInt32BE(16) * header.readUInt32BE(20) > 16_777_216) throw new ResourceError(413, '图片尺寸超过预览上限');
                    } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mime = 'image/jpeg';
                    else if (/^GIF8[79]a$/u.test(bytes.toString('ascii', 0, 6))) mime = 'image/gif';
                    else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
                    else if (bytes.toString('ascii', 0, 2) === 'BM') mime = 'image/bmp';
                    else if (bytes.toString('ascii', 4, 8) === 'ftyp' && /^(?:avif|avis)$/u.test(bytes.toString('ascii', 8, 12))) mime = 'image/avif';
                    else throw new ResourceError(422, '图片格式无法预览');
                } else if (image) {
                    const header = Buffer.alloc(24);
                    const { bytesRead } = await file.read(header, 0, header.length, 0);
                    if (bytesRead !== 24 || header.readUInt32BE(0) !== 0x89504e47 || header.toString('ascii', 12, 16) !== 'IHDR') {
                        throw new ResourceError(422, '头像 PNG 无法识别');
                    }
                    if (length > 24 * 1024 * 1024 || header.readUInt32BE(16) * header.readUInt32BE(20) > 16_777_216) {
                        throw new ResourceError(413, '角色头像超过安全读取上限');
                    }
                }
                const name = encodeURIComponent(path.posix.basename(relative)).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
                response.set({
                    'Content-Type': image ? mime : 'application/octet-stream',
                    'Content-Disposition': image ? 'inline' : `attachment; filename*=UTF-8''${name}`,
                    'Content-Security-Policy': "default-src 'none'; sandbox",
                    'Content-Length': String(length),
                });
                if (!length) response.end();
                else await pipeline(file.createReadStream({ end: length - 1, autoClose: false }), response, { signal });
            } finally { await file.close(); }
            return {};
        });
    }

    for (const name of ['download', 'avatar']) {
        route('get', '/' + name, async (scope, query, signal, response) => {
            await requireRelations();
            const root = getRoot(scope.roots, 'user');
            const type = contentType(root, query.path), image = name === 'avatar';
            if (!type || image && type !== 'character' || typeof query.stamp !== 'string' || !query.stamp) throw new ResourceError(403, '此文件不支持下载或预览');
            return sendFile(root, query.path, query.stamp, signal, response, image);
        });
    }
    route('get', '/image', async (scope, query, signal, response) => {
        const root = getRoot(scope.roots, 'user');
        if (typeof query.stamp !== 'string' || !query.stamp || typeof query.path !== 'string'
            || !/\.(?:png|jpe?g|webp|gif|bmp|avif|apng)$/iu.test(query.path)) throw new ResourceError(403, '此文件不支持图片预览');
        // Only registered image directories belonging to the authenticated user.
        const allowed = ['backgrounds', 'avatars', 'userImages', 'thumbnailsBg', 'thumbnailsAvatar', 'thumbnailsPersona']
            .map(key => directoryPath(root, key)).filter(Boolean);
        if (!allowed.some(folder => query.path.startsWith(folder + '/'))) throw new ResourceError(403, '此文件不在图片目录中');
        return sendFile(root, query.path, query.stamp, signal, response, 'picture');
    });
    route('get', '/runtime', () => ({ boot: PROCESS_ID, startedAt: PROCESS_START, sampledAt: Date.now(), uptime: process.uptime() }));
    route('get', '/system', async scope => {
        if (!scope.admin) throw new ResourceError(403, '需要管理员权限');
        const [system, disks] = await Promise.all([environmentStats(), filesystemStats([...scope.roots, scope.aggregate])]);
        return { system, disks };
    });
    route('get', '/list', async (scope, query, signal) => {
        if (readers >= MAX_JOBS) throw new ResourceError(429, '目录读取繁忙，请稍后重试');
        readers++;
        try { return await listFiles(getRoot(scope.roots, query.root), query, signal); }
        finally { readers--; }
    });

    route('post', '/scan/start', (scope, body) => {
        if (jobs.size >= MAX_JOBS || [...jobs.values()].some(job => job.owner === scope.owner)) {
            throw new ResourceError(429, '已有扫描任务正在运行');
        }
        let roots, cleanup = null;
        if (body.mode === 'safe' || body.mode === 'deep') {
            cleanup = body.mode;
            roots = body.root ? [getRoot(scope.roots, body.root)] : scope.roots.filter(root => root.kind === 'user' || root.kind === 'character-cache');
            if (roots.some(root => !['user', 'character-cache'].includes(root.kind))) throw new ResourceError(403, '此目录不参与清理');
        } else if (body.mode === 'overview') {
            if (Array.isArray(body.roots) && body.roots.length > 0 && body.roots.length <= 8) {
                roots = [...new Set(body.roots)].map(id => getRoot(scope.roots, id));
            } else roots = scope.aggregate ? [...scope.roots, scope.aggregate] : scope.roots;
        } else throw new ResourceError(400, '扫描方式无效');
        const id = randomUUID();
        const job = {
            owner: scope.owner, token: rootToken(scope.roots), scan: new StorageScan(roots, { cleanup, startPath: cleanup ? body.path ?? '' : '' }),
            cleanup, controller: new AbortController(), busy: false,
        };
        jobs.set(id, job);
        extend(id, job);
        return { id };
    });

    route('post', '/scan/step', async (scope, body, signal) => {
        const job = jobs.get(body.id);
        if (!job || job.owner !== scope.owner || job.token !== rootToken(scope.roots)) throw new ResourceError(404, '扫描已结束或目录权限已变化');
        if (job.busy) throw new ResourceError(409, '扫描正在处理');
        job.busy = true;
        extend(body.id, job);
        const disconnected = () => job.controller.abort();
        signal.addEventListener('abort', disconnected, { once: true });
        try {
            signal.throwIfAborted();
            const progress = await job.scan.step(job.controller.signal);
            if (!progress.done) return { progress };
            const plan = job.cleanup ? savePlan(scope, job.scan.matched, job.cleanup, scope.roots) : {};
            if (!job.cleanup) progress.files = await job.scan.rankActions(scope.roots, job.controller.signal);
            dropJob(body.id, job);
            return { progress, ...plan };
        } catch (error) {
            dropJob(body.id, job);
            throw error;
        } finally {
            signal.removeEventListener('abort', disconnected);
            job.busy = false;
            if (!jobs.has(body.id)) await job.scan.close();
        }
    });
    route('post', '/scan/cancel', (scope, body) => {
        const job = jobs.get(body.id);
        if (job?.owner === scope.owner) dropJob(body.id, job);
        return {};
    });

    route('post', '/preview', async (scope, body, signal) => {
        if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_DIRECTORY_ITEMS) throw new ResourceError(400, '所选文件数量无效');
        if (readers >= MAX_JOBS) throw new ResourceError(429, '目录读取繁忙，请稍后重试');
        readers++;
        const work = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
        try {
            const entries = new Map();
            for (const entry of body.entries) {
                if (work.aborted) throw new ResourceError(408, '删除预览超过时间上限，请缩小本次选择');
                const root = getRoot(scope.roots, entry?.root);
                const { stat } = await resolveEntry(root, entry.path);
                const next = await describe(root, entry.path, stat);
                if (next.stamp !== entry.stamp || !allowAction(next, 'manual')) throw new ResourceError(409, '所选文件已变化或受保护，请刷新目录');
                entries.set(keyFor(next), next);
            }
            const removingCards = new Map([...entries.values()].filter(item => item.native?.kind === 'character')
                .map(item => [item.path, item.stamp]));
            const linkedWorlds = new Map();
            for (const next of entries.values()) {
                if (work.aborted) throw new ResourceError(408, '删除预览超过时间上限，请缩小本次选择');
                const root = getRoot(scope.roots, next.root);
                if (next.native || next.risk === 'archived-chat') await requireRelations();
                if (next.native?.kind === 'character') {
                    const cardData = await readCard(root, next.path, next.stamp, work);
                    const { card, raw } = cardData;
                    next.cache = await linkedAvatarCache(root, next);
                    const impact = ['群组文件和未选中的聊天会保留。'];
                    let primary;
                    try { primary = primaryWorld(cardData); }
                    catch { impact.push('角色的主绑定世界书无法核实。'); }
                    if (primary) {
                        impact.push(`主绑定世界书「${primary.slice(0, 180)}」。`);
                        if (body.includeLinkedWorlds === true) {
                            const world = await linkedWorldFile(root, primary);
                            if (world?.native?.kind === 'world') {
                                const key = keyFor(world);
                                if (!entries.has(key)) {
                                    const linked = linkedWorlds.get(key) ?? { ...world, linkedCards: [],
                                        impact: '勾选后会检查其他角色卡、保留的聊天和设置是否仍引用这本世界书。' };
                                    linked.linkedCards.push(keyFor(next));
                                    linkedWorlds.set(key, linked);
                                }
                            } else impact.push('独立世界书文件缺失或暂不可删除。');
                        }
                    }
                    if (Array.isArray(card.character_book?.entries) && card.character_book.entries.length) {
                        next.embeddedWorld = { count: card.character_book.entries.length };
                        if (body.worldDeleteChoices !== true) impact.push('内嵌世界书会先另存为独立文件。');
                    }
                    const name = card.name ?? raw.name;
                    if (typeof name === 'string' && name) next.displayName = name.slice(0, 180);
                    next.impact = impact.join(' ');
                }
                if (['chat', 'group-chat'].includes(next.native?.kind)) {
                    next.impact = '只处理所选聊天文件。当前聊天需要先切换后才能删除。';
                    if (isOrphanedCharacterChat(root, next.native)) {
                        next.native.orphan = true;
                        next.impact = '对应角色卡已不存在。只删除选中的聊天文件，当前聊天受保护。';
                    }
                }
                if (next.risk === 'archived-chat') {
                    await validateArchive(root, next.path, next.stamp);
                    next.impact = '仅删除这个 gzip 存档。保留同名普通聊天以及其余文件。';
                }
            }
            const worlds = [...entries.values()].filter(item => item.native?.kind === 'world');
            if (body.worldDeleteChoices === true) {
                for (const item of worlds) {
                    item.standaloneWorld = true;
                    item.impact = '仍指向这本世界书的角色卡和聊天在删除后会失去关联。';
                }
            } else if (worlds.length) {
                const statuses = await worldDeletionStatuses(getRoot(scope.roots, 'user'), worlds, work, { removingCards });
                for (const item of worlds) {
                    const { status } = statuses.get(item.native.name);
                    if (status !== 'clear' && body.reviewWorlds !== true) throw new ResourceError(409, WORLD_DELETE_MESSAGES[status]);
                    item.worldReferences = status;
                    item.impact = WORLD_DELETE_MESSAGES[status] ?? (removingCards.size
                        ? '先删除所选角色卡，再复核世界书引用。' : '已核查磁盘上的角色、聊天和设置引用。');
                }
            }
            return { ...savePlan(scope, [...entries.values(), ...linkedWorlds.values()], 'manual', scope.roots), worldDeleteChoices: true };
        } finally { readers--; }
    });

    route('post', '/preview/cancel', (scope, body) => {
        if (plans.get(body.plan)?.owner === scope.owner) plans.delete(body.plan);
        return {};
    });

    route('get', '/backup', async (scope, query, signal, response) => {
        const plan = readPlan(scope, query.plan);
        if (typeof query.item !== 'string' || !/^\d{1,4}$/.test(query.item)) throw new ResourceError(400, '备份项目无效');
        const item = plan.entries[Number(query.item)];
        if (!item) throw new ResourceError(400, '备份项目无效');
        if (item.native) await checkNative(scope, item);
        const root = getRoot(scope.roots, item.root);
        if (!item.native && root.kind !== 'user') throw new ResourceError(403, '此文件不支持备份');
        return sendFile(root, item.path, item.stamp, signal, response);
    });

    route('post', '/native/prepare', async (scope, body, signal) => {
        const plan = readPlan(scope, body.plan);
        if (body.confirmUserData !== true) throw new ResourceError(400, '请再次确认永久删除用户数据');
        const item = plan.entries.find(entry => keyFor(entry) === body.key);
        if (!item?.native || plan.nativeRuns.has(body.key)) throw new ResourceError(409, '原生删除项目无效或已执行');
        if (item.standaloneWorld && body.confirmStandaloneWorld !== true) {
            throw new ResourceError(400, '请在确认框确认删除所选世界书');
        }
        const allowUnknownWorld = item.worldReferences === 'unknown' && body.confirmUnknownWorld === true;
        if (item.worldReferences === 'referenced' || item.worldReferences === 'unknown' && !allowUnknownWorld) {
            throw new ResourceError(409, WORLD_DELETE_MESSAGES[item.worldReferences]);
        }
        const receipt = randomUUID();
        plan.nativeRuns.set(body.key, { receipt, ready: false });
        try { await checkNative(scope, item); }
        catch (error) { plan.nativeRuns.delete(body.key); throw error; }
        plan.nativeRuns.set(body.key, { receipt, ready: true, allowUnknownWorld, discardEmbeddedWorld: body.discardEmbeddedWorld === true });
        plan.expires = Date.now() + PLAN_EXPIRY;
        return { receipt, action: item.native };
    });

    route('post', '/native/execute', async (scope, body, signal) => {
        const plan = readPlan(scope, body.plan);
        const state = plan.nativeRuns.get(body.key);
        const item = plan.entries.find(entry => keyFor(entry) === body.key);
        if (!state?.ready || state.executed || state.receipt !== body.receipt || !hasScopedNativeDelete(item?.native)) {
            throw new ResourceError(409, '当前删除操作无效或已执行');
        }
        if (writers.size) throw new ResourceError(429, '已有清理任务正在执行');
        state.executed = true;
        writers.add(scope.owner);
        try {
            const root = getRoot(scope.roots, item.root);
            await checkNative(scope, item);
            if (item.native.kind === 'world' && !item.standaloneWorld) {
                if (item.linkedCards && !item.linkedCards.some(key => plan.nativeRuns.get(key)?.mutation)) {
                    throw new ResourceError(409, '关联角色卡尚未删除，已保留世界书');
                }
                const removedAvatars = item.linkedCards ? plan.entries
                    .filter(entry => entry.native?.kind === 'character' && plan.nativeRuns.get(keyFor(entry))?.mutation)
                    .map(entry => entry.native.name) : undefined;
                const statuses = await readBounded(() => worldDeletionStatuses(root, [item], signal, { removedAvatars }));
                const { status, reference } = statuses.get(item.native.name);
                if (status === 'referenced' || status === 'unknown' && !state.allowUnknownWorld) {
                    if (item.linkedCards) {
                        const detail = reference ? `仍有引用（${reference.source} · ${reference.path || reference.name}）` : '部分引用无法核实';
                        throw new ResourceError(409, `${detail}，已保留这本世界书。可到世界书列表单独删除。`);
                    }
                    throw new ResourceError(409, WORLD_DELETE_MESSAGES[status]);
                }
            }
            signal.throwIfAborted();
            if (plans.get(body.plan) !== plan) throw new ResourceError(409, '确认已取消，请重新检查');
            if (item.embeddedWorld && !state.discardEmbeddedWorld) {
                try { state.savedEmbeddedWorld = await readBounded(() => preserveEmbeddedWorld(root, item, signal)); }
                catch (error) {
                    if (signal.aborted || error instanceof ResourceError) throw error;
                    throw new ResourceError(409, '无法另存内嵌世界书，角色卡已保留');
                }
                signal.throwIfAborted();
                if (plans.get(body.plan) !== plan) throw new ResourceError(409, '确认已取消，请重新检查');
            }
            const removed = deleteConfirmed(root, item, 'manual', item.native.kind);
            if (removed.skipped || removed.failed) throw new ResourceError(409, removed.skipped || removed.failed);
            state.mutation = removed;
            if (item.cache && body.confirmLinkedCache === true) state.cache = deleteConfirmed(root, item.cache, 'linked-cache');
            return { savedEmbeddedWorld: state.savedEmbeddedWorld };
        } finally { writers.delete(scope.owner); }
    });

    route('post', '/native/result', async (scope, body) => {
        const plan = readPlan(scope, body.plan);
        const state = plan.nativeRuns.get(body.key);
        if (!state?.ready || state.receipt !== body.receipt) throw new ResourceError(409, '原生删除回执无效或已使用');
        state.ready = false;
        const item = plan.entries.find(entry => keyFor(entry) === body.key);
        const root = getRoot(scope.roots, item.root);
        const scoped = hasScopedNativeDelete(item.native);
        const removed = scoped ? Boolean(state.mutation)
            : await resolveEntry(root, item.path).then(() => false, error => error.code === 'ENOENT');
        return { removed, size: removed ? item.size : 0, allocated: removed ? item.allocated : 0, cache: state.cache, savedEmbeddedWorld: state.savedEmbeddedWorld };
    });

    route('post', '/delete', async (scope, body, signal) => {
        const plan = readPlan(scope, body.plan);
        if (writers.size) throw new ResourceError(429, '已有清理任务正在执行');
        if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_DIRECTORY_ITEMS) throw new ResourceError(400, '请选择要清理的项目');
        const requested = new Set(body.entries);
        const entries = plan.entries.filter(item => requested.has(JSON.stringify([item.root, item.path])));
        if (entries.length !== requested.size || entries.some(item => item.native || !allowAction(item, plan.mode))) throw new ResourceError(400, '清理项目与预览不一致');
        if (entries.some(allowUserConfirmation) && body.confirmUserData !== true) throw new ResourceError(400, '请单独确认删除用户数据');
        if (entries.some(item => item.risk === 'vector') && body.confirmVectors !== true) throw new ResourceError(400, '请单独确认向量索引清理及重建影响');
        if ([...plan.nativeRuns.values()].some(run => run.ready)) throw new ResourceError(409, '原生删除正在等待回执');
        if (body.keepForNative === true && plan.entries.some(item => item.native?.kind === 'character')) {
            // A combined confirmation can retain the native card action, but
            // direct entries are single-use even when processing is interrupted.
            plan.entries = plan.entries.filter(item => !requested.has(keyFor(item)));
        } else plans.delete(body.plan);
        writers.add(scope.owner);
        const results = { success: 0, failed: 0, skipped: 0, size: 0, allocated: 0, issues: [], removed: [] };
        try {
            for (const item of entries) {
                if (signal.aborted) break;
                const root = getRoot(scope.roots, item.root);
                const result = deleteConfirmed(root, item, plan.mode);
                if (result.skipped || result.failed) {
                    results[result.skipped ? 'skipped' : 'failed']++;
                    results.issues.push({ root: item.root, path: item.path, reason: result.skipped || result.failed });
                } else {
                    results.success++;
                    results.removed.push(keyFor(item));
                    results.size += result.size;
                    results.allocated = results.allocated === null || result.allocated === null ? null : results.allocated + result.allocated;
                }
                await yieldTurn();
            }
            return results;
        } finally { writers.delete(scope.owner); }
    });

    return () => {
        for (const [id, job] of jobs) dropJob(id, job);
        plans.clear();
    };
}

export function parseExternalRoots(raw) {
    if (!raw) return [];
    try {
        const entries = JSON.parse(raw);
        return Array.isArray(entries) ? entries.slice(0, 5) : [];
    } catch { return []; }
}
