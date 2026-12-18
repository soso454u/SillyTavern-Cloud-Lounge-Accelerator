// Undo only CloudMoon's exact 2.8.0–2.8.4 change, including manual installs without backups.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const route = 'src/endpoints/backends/chat-completions.js';
const original = '53f429859efcfb29dd8becfebf7ff0ae49256ea795a0c81c320930fab5a407e7';
const patched = '81de9ea3a877ac725e1727a9ea6a0d8b4fcbe092a66d3ecab585d8b2fffa6020';
const hash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

async function restore() {
    const root = await realpath(fileURLToPath(new URL('../../../', import.meta.url)));
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    if (pkg.name !== 'sillytavern' || pkg.version !== '1.19.1') return;
    const file = join(root, route);
    const stat = await lstat(file);
    if (!stat.isFile() || await realpath(file) !== file) throw Error('生成路由路径异常，未修改。');
    const before = await readFile(file, 'utf8');
    if (hash(before) !== patched) {
        if (before.includes('cloudmoon.push.1.19.1.v1')) throw Error('旧补丁附近存在其他改动，已保留本地文件。');
        return;
    }

    const staging = await mkdtemp(join(tmpdir(), 'cloudmoon-restore-'));
    const copy = join(staging, route);
    let after;
    try {
        await mkdir(dirname(copy), { recursive: true });
        await writeFile(copy, before.replaceAll('\r\n', '\n'));
        const patch = await readFile(new URL('../patches/sillytavern/1.19.1-web-push.patch', import.meta.url), 'utf8');
        execFileSync('git', ['apply', '--reverse', '-'], { cwd: staging, input: patch.replaceAll('\r\n', '\n'), stdio: 'pipe' });
        after = await readFile(copy, 'utf8');
        if (hash(after) !== original) throw Error('还原结果与酒馆原版不符，未修改。');
    } finally {
        await rm(staging, { recursive: true, force: true });
    }

    const tmp = file + '.' + randomUUID();
    try {
        if (before.includes('\r\n')) after = after.replaceAll('\n', '\r\n');
        await writeFile(tmp, after, { flag: 'wx', mode: stat.mode });
        if (await readFile(file, 'utf8') !== before) throw Error('生成路由在更新期间发生变化，未覆盖。');
        await rename(tmp, file);
    } finally { await unlink(tmp).catch(() => {}); }
    console.log('已撤回云月旧推送补丁并还原酒馆生成路由。请重启酒馆。');
}

restore().catch(error => {
    console.error('[CloudMoon]', error.message);
    process.exitCode = 1;
});
