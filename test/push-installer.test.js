import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contact, setup } from '../scripts/setup-web-push.mjs';
import { configurePush, savedSubject } from '../server/push-storage.js';

async function temporary(t) {
    const root = await mkdtemp(join(tmpdir(), 'cloudmoon-install-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}

test('only the explicit installer option invokes the shared push setup in both shells', async () => {
    for (const file of ['install.sh', 'install.ps1']) {
        const source = await readFile(new URL('../scripts/' + file, import.meta.url), 'utf8');
        const option = file.endsWith('.sh') ? 'if [[ -n "$PUSH_CONTACT" ]]' : 'if ($WebPush)';
        const guard = source.indexOf(option);
        assert.ok(guard > 0 && guard < source.indexOf('setup-web-push.mjs'));
        assert.match(source.slice(guard), /--check .+\n[\s\S]*?ci --prefix .*--omit=dev --ignore-scripts[\s\S]+--install /);
    }
    assert.equal(contact('admin@example.org'), 'mailto:admin@example.org');
    assert.equal(contact('https://example.org/contact'), 'https://example.org/contact');
    for (const value of ['', 'a', 'https://a:b@example.org', 'https://example.org/?k=1', 'http://example.org']) {
        assert.throws(() => contact(value));
    }
});

test('one-step setup rejects other host versions before provisioning', async t => {
    const root = await temporary(t);
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.18.0' }));
    await assert.rejects(setup(root, '--install', 'admin@example.org'), /1\.19\.1/);
});

test('reinstall preserves VAPID and subscription data and never replaces missing or corrupt keys', async t => {
    const root = await temporary(t);
    const dir = join(root, '_cloudmoon-push');
    const key = join(dir, 'vapid.json'), devices = join(dir, 'subscriptions.json');
    await configurePush(root, 'mailto:test@example.org');
    const first = await readFile(key);
    const data = JSON.stringify({ devices: [], seen: [{ token: 'fixture' }] });
    await writeFile(devices, data, { mode: 0o600 });
    await configurePush(root, 'https://example.org/contact');
    assert.equal(await savedSubject(root), 'https://example.org/contact');
    assert.ok(first.equals(await readFile(key)));
    assert.equal(await readFile(devices, 'utf8'), data);
    await writeFile(key, 'corrupt');
    await assert.rejects(configurePush(root, 'mailto:test@example.org'), /初始化失败/);
    assert.equal(await readFile(key, 'utf8'), 'corrupt');
    await rm(key);
    await assert.rejects(configurePush(root, 'mailto:test@example.org'), /初始化失败/);
    await assert.rejects(readFile(key), { code: 'ENOENT' });
});
