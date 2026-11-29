import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, readFile } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import {
    ResourceError, StorageScan, MAX_SELECTION, describe, deleteConfirmed, filesystemStats,
    isWithin, listFiles, openRoot, resolveEntry, rootToken, visibleName,
} from './resource-files.js';

const PREFIX = '/resources';
const JOB_IDLE = 15_000;
const PLAN_EXPIRY = 120_000;
const MAX_JOBS = 4;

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
    return item.risk === 'safe' || (mode !== 'safe' && item.risk === 'rebuild') || (mode === 'manual' && ['backup', 'user-image'].includes(item.risk));
}

export function createResourceRoutes(router, {
    dataRoot = () => globalThis.DATA_ROOT, installRoot = process.cwd(), singleUserAdmin = false, externalRoots = [],
} = {}) {
    const jobs = new Map(), plans = new Map(), writers = new Set();
    let readers = 0;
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
        plans.set(plan, { owner: scope.owner, token: rootToken(roots), entries, mode, expires: Date.now() + PLAN_EXPIRY });
        return { plan, entries };
    };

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
                const scope = await scopes(request, { dataRoot: dataRoot(), installRoot, externalRoots, singleUserAdmin });
                const result = await handler(scope, method === 'get' ? request.query ?? {} : request.body ?? {}, controller.signal);
                if (!controller.signal.aborted) response.json({ ok: true, ...result });
            } catch (error) {
                if (!controller.signal.aborted) {
                    response.status(error instanceof ResourceError ? error.status : error.code === 'ENOENT' ? 404 : 503)
                        .json({ ok: false, error: error instanceof ResourceError ? error.message : '目录或资源暂不可用' });
                }
            } finally {
                response.removeListener?.('close', abort);
            }
        });
    }

    route('get', '/access', scope => ({ roots: publicRoots(scope.roots), admin: scope.admin }));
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
            roots = scope.aggregate ? [...scope.roots, scope.aggregate] : scope.roots;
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
        if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_SELECTION) throw new ResourceError(400, '所选文件数量无效');
        if (readers >= MAX_JOBS) throw new ResourceError(429, '目录读取繁忙，请稍后重试');
        readers++;
        try {
            const entries = new Map();
            for (const entry of body.entries) {
                signal.throwIfAborted();
                const root = getRoot(scope.roots, entry?.root);
                const { stat } = await resolveEntry(root, entry.path);
                const next = await describe(root, entry.path, stat);
                if (next.stamp !== entry.stamp || !allowAction(next, 'manual')) throw new ResourceError(409, '所选文件已变化或受保护，请刷新目录');
                entries.set(JSON.stringify([next.root, next.path]), next);
            }
            return savePlan(scope, [...entries.values()], 'manual', scope.roots);
        } finally { readers--; }
    });

    route('post', '/preview/cancel', (scope, body) => {
        if (plans.get(body.plan)?.owner === scope.owner) plans.delete(body.plan);
        return {};
    });

    route('post', '/delete', async (scope, body, signal) => {
        const plan = plans.get(body.plan);
        if (!plan || plan.owner !== scope.owner || plan.expires <= Date.now() || plan.token !== rootToken(scope.roots)) {
            throw new ResourceError(409, '清理预览已使用或过期，请重新预览');
        }
        if (writers.size) throw new ResourceError(429, '已有清理任务正在执行');
        if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > MAX_SELECTION) throw new ResourceError(400, '请选择要清理的项目');
        const requested = new Set(body.entries);
        const entries = plan.entries.filter(item => requested.has(JSON.stringify([item.root, item.path])));
        if (entries.length !== requested.size || entries.some(item => !allowAction(item, plan.mode))) throw new ResourceError(400, '清理项目与预览不一致');
        if (entries.some(item => ['backup', 'user-image'].includes(item.risk)) && body.confirmUserData !== true) throw new ResourceError(400, '请单独确认删除用户数据');
        plans.delete(body.plan);
        writers.add(scope.owner);
        const results = { success: 0, failed: 0, skipped: 0, size: 0, allocated: 0, issues: [] };
        try {
            for (const item of entries) {
                if (signal.aborted) break;
                const result = deleteConfirmed(getRoot(scope.roots, item.root), item, plan.mode);
                if (result.skipped || result.failed) {
                    results[result.skipped ? 'skipped' : 'failed']++;
                    results.issues.push({ root: item.root, path: item.path, reason: result.skipped || result.failed });
                } else {
                    results.success++;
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
