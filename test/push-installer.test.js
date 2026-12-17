import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setup } from '../scripts/setup-web-push.mjs';
import { configurePush } from '../server/push-storage.js';

async function temporary(t) {
    const root = await mkdtemp(join(tmpdir(), 'cloudmoon-install-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}

test('Bash defaults to push setup and keeps normal updates working when setup fails', { skip: process.platform === 'win32' }, async t => {
    const root = await temporary(t);
    const server = 'plugins/cloud-lounge-accelerator';
    const ui = 'public/scripts/extensions/third-party/cloud-lounge-accelerator';
    for (const dir of [server + '/.git', server + '/server', ui + '/.git']) await mkdir(join(root, dir), { recursive: true });
    for (const file of ['server.js', 'config.yaml', server + '/server/index.js', ui + '/manifest.json']) await writeFile(join(root, file), '');
    await writeFile(join(root, 'package.json'), '{"name":"sillytavern"}');
    const script = await readFile(new URL('../scripts/install.sh', import.meta.url), 'utf8');
    const run = (fail, ...flags) => spawnSync('bash', ['-s', '--', ...flags], {
        cwd: root, env: { ...process.env, SILLYTAVERN_ROOT: root, FAIL: fail }, encoding: 'utf8',
        input: `
            git() { :; }
            node() {
                case "$1" in
                    *setup-web-push.mjs) echo "step $2" >&2; [[ "$FAIL" != "$2" ]] ;;
                    --input-type=module) [[ -f "$SILLYTAVERN_ROOT/installed" ]] ;;
                    *configure.mjs) echo 'step config' >&2 ;;
                esac
            }
            npm() { echo 'step npm' >&2; [[ "$FAIL" != npm ]] && touch installed; }
        ` + script,
    });
    for (const [fail, flags, steps] of [
        ['--check', [], ['config']],
        ['npm', [], ['npm', 'config']],
        ['', ['--no-web-push'], ['config']],
        ['', [], ['npm', '--install', 'config']],
        ['', [], ['--install', 'config']],
        ['--install', [], ['--install', 'config']],
    ]) {
        const result = run(fail, ...flags);
        assert.equal(result.status, 0, result.stderr);
        const calls = [...result.stderr.matchAll(/^step (.+)$/gm)].map(match => match[1]);
        assert.deepEqual(calls, flags.length ? steps : ['--check', ...steps]);
        if (fail) assert.match(result.stdout, /未能配置后台推送/);
    }
    assert.equal(run('--check', '--web-push').status, 1);
});

test('PowerShell keeps explicit push setup', async () => {
    const source = await readFile(new URL('../scripts/install.ps1', import.meta.url), 'utf8');
    assert.match(source, /if \(\$WebPush\)[\s\S]+setup-web-push\.mjs[\s\S]+--check[\s\S]+ci --prefix .*--omit=dev --ignore-scripts[\s\S]+--install/);
});

test('one-step setup rejects other host versions before provisioning', async t => {
    const root = await temporary(t);
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.18.0' }));
    await assert.rejects(setup(root, '--install'), /1\.19\.1/);
});

test('reinstall preserves VAPID and subscription data and never replaces missing or corrupt keys', async t => {
    const root = await temporary(t);
    const dir = join(root, '_cloudmoon-push');
    const key = join(dir, 'vapid.json'), devices = join(dir, 'subscriptions.json');
    await configurePush(root);
    const first = await readFile(key);
    const data = JSON.stringify({ devices: [], seen: [{ token: 'fixture' }] });
    await writeFile(devices, data, { mode: 0o600 });
    const oldContact = join(dir, 'contact.json');
    await assert.rejects(readFile(oldContact), { code: 'ENOENT' });
    await writeFile(oldContact, 'unused legacy data', { mode: 0o600 });
    await configurePush(root);
    assert.equal(await readFile(oldContact, 'utf8'), 'unused legacy data');
    assert.ok(first.equals(await readFile(key)));
    assert.equal(await readFile(devices, 'utf8'), data);
    await writeFile(key, 'corrupt');
    await assert.rejects(configurePush(root), /初始化失败/);
    assert.equal(await readFile(key, 'utf8'), 'corrupt');
    await rm(key);
    await assert.rejects(configurePush(root), /初始化失败/);
    await assert.rejects(readFile(key), { code: 'ENOENT' });
});
