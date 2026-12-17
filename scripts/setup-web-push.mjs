// Run only from the server installation, after the administrator opts in.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configurePush } from '../server/push-storage.js';

const source = 'src/endpoints/backends/chat-completions.js';
const patch = new URL('../patches/sillytavern/1.19.1-web-push.patch', import.meta.url);
// SillyTavern 1.19.1 (82b64a45c). Never splice a patch into an unknown version.
const original = '53f429859efcfb29dd8becfebf7ff0ae49256ea795a0c81c320930fab5a407e7';
const patched = '81de9ea3a877ac725e1727a9ea6a0d8b4fcbe092a66d3ecab585d8b2fffa6020';
const hash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

export function contact(value) {
    const text = value?.trim() ?? '';
    if (/^[^\s@:/?#]+@[^\s@:/?#]+\.[^\s@:/?#]+$/.test(text.replace(/^mailto:/, ''))) return 'mailto:' + text.replace(/^mailto:/, '');
    if (text.startsWith('https://') && URL.canParse(text)) {
        const url = new URL(text);
        if (!url.username && !url.password && !url.search && !url.hash && url.hostname !== 'localhost') return url.href;
    }
    throw Error('请提供管理员联系邮箱或不含密钥、参数的 HTTPS 联系地址。');
}

async function prepareSource(root, undo) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    if (pkg.name !== 'sillytavern' || pkg.version !== '1.19.1') throw Error('后台推送补丁仅支持 SillyTavern 1.19.1 (82b64a45c)。');
    const file = join(root, source);
    const stat = await lstat(file);
    if (!stat.isFile() || await realpath(file) !== file) throw Error('酒馆生成路由路径异常，未修改。');
    const before = await readFile(file, 'utf8');
    const target = undo ? original : patched;
    if (hash(before) === target) return null;
    if (hash(before) !== (undo ? patched : original)) throw Error('生成路由与指定原版不匹配，已保留本地修改。');

    // Apply in isolation, including for zip installs and Windows CRLF checkouts.
    const staging = await mkdtemp(join(tmpdir(), 'cloudmoon-patch-'));
    let after;
    try {
        const copy = join(staging, source);
        await mkdir(dirname(copy), { recursive: true });
        await writeFile(copy, before.replaceAll('\r\n', '\n'));
        execFileSync('git', ['apply', ...(undo ? ['--reverse'] : []), '-'], {
            cwd: staging, input: (await readFile(patch, 'utf8')).replaceAll('\r\n', '\n'), stdio: 'pipe',
        });
        execFileSync(process.execPath, ['--input-type=module', '--check'], { input: await readFile(copy), stdio: 'pipe' });
        after = await readFile(copy, 'utf8');
        if (hash(after) !== target) throw Error();
    } catch { throw Error('补丁校验失败，未替换酒馆文件。'); }
    finally { await rm(staging, { recursive: true, force: true }); }
    if (before.includes('\r\n')) after = after.replaceAll('\n', '\r\n');

    return async () => {
        if (!undo) {
            const dir = join(root, '.cloud-lounge-accelerator', 'backups');
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const backup = join(dir, 'chat-completions.1.19.1.original.js');
            try { await writeFile(backup, before, { flag: 'wx', mode: 0o600 }); }
            catch (error) {
                if (error.code !== 'EEXIST' || hash(await readFile(backup, 'utf8')) !== original) throw Error('原版备份冲突，未修改酒馆文件。');
            }
        }
        const tmp = file + '.' + randomUUID();
        try {
            await writeFile(tmp, after, { flag: 'wx', mode: stat.mode });
            if (await readFile(file, 'utf8') !== before) throw Error('安装期间生成路由已改变，请重新检查。');
            await rename(tmp, file);
        } finally { await unlink(tmp).catch(() => {}); }
    };
}

async function dataDirectory(root) {
    let config;
    try {
        // Reuse the host YAML parser. Never log configuration contents.
        const yaml = createRequire(join(root, 'package.json'))('yaml');
        config = yaml.parse(await readFile(join(root, 'config.yaml'), 'utf8'));
    } catch { throw Error('无法解析 config.yaml，请先完成酒馆本体依赖安装并检查配置。'); }
    if (String(process.env.SILLYTAVERN_ENABLEUSERACCOUNTS ?? config?.enableUserAccounts) !== 'true') {
        throw Error('请先启用酒馆账户 enableUserAccounts 并设置登录密码。安装器不会改变登录方式。');
    }
    const dir = await realpath(resolve(root, process.env.SILLYTAVERN_DATAROOT ?? config.dataRoot ?? './data'));
    if (dir === root || dir.toLowerCase().split(/[\\/]/).some(part => ['public', 'plugins', 'extensions'].includes(part))) {
        throw Error('请将酒馆数据目录放在私有位置。');
    }
    return dir;
}

export async function setup(root, action, value) {
    root = await realpath(root);
    if (!['--check', '--install', '--undo'].includes(action)) throw Error('请使用 --check、--install 或 --undo。');
    const undo = action === '--undo';
    const apply = await prepareSource(root, undo);
    if (!undo) {
        const subject = contact(value || process.env.CLA_PUSH_SUBJECT);
        const data = await dataDirectory(root);
        if (action === '--check') return;
        await configurePush(data, subject);
    }
    await apply?.();
    console.log(undo ? '生成路由已恢复原版，保留密钥和订阅。请重启酒馆。' :
        '后台推送已配置。重启酒馆并登录后，在「小功能 → 生成完成系统通知」启用本机后台推送。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    setup(root, process.argv[2], process.argv[3]).catch(error => {
        console.error('[CloudMoon] ' + (error.code === 'ENOENT' ? '未找到酒馆文件或数据目录，请先启动一次酒馆并核对路径。' : error.message));
        process.exitCode = 1;
    });
}
