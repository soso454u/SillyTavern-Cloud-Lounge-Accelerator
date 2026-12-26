import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { attachManifestBatch } from '../server/manifest-batch.js';
import { manifestClient } from '../server/manifest-client.js';
import { settingsScope } from '../server/settings-delta.js';

test('only negotiated discovery supplies fresh authorized manifests to one plain GET apiece', async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cla-manifests-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, 'public', 'scripts', 'extensions');
    const user = { profile: { handle: 'a' }, directories: { root, extensions: join(root, 'extensions') } };
    const rows = [];
    async function entry(type, name, text = '{"version":1}') {
        const folder = type === 'local' ? join(user.directories.extensions, name)
            : join(directory, type === 'global' ? 'third-party' : '', name);
        await mkdir(folder, { recursive: true });
        if (text) await writeFile(join(folder, 'manifest.json'), text);
        rows.push({ type, name: type === 'system' ? name : 'third-party/' + name });
        return folder;
    }
    const system = await entry('system', 'system');
    await entry('global', 'global');
    await entry('local', '本地');
    await entry('local', 'bad', '{');
    await entry('local', 'large', JSON.stringify({ data: 'a'.repeat(17000) }));
    await symlink(join(system, 'manifest.json'), join(await entry('local', 'linked', ''), 'manifest.json'));
    await entry('local', 'ambiguous');
    await mkdir(join(directory, 'third-party', 'ambiguous'));
    const route = { path: '/discover', methods: { get: true }, stack: [{}],
        get(handle) { this.stack.push({ handle }); } };
    const detach = attachManifestBatch({ stack: [{ route }] }, directory);
    t.after(detach);
    let status = 200;
    const url = '/api/extensions/discover';
    const native = (input, init) => new Promise(resolve => {
        assert.equal(input, url);
        const headers = new Headers();
        const req = { method: 'GET', originalUrl: input, user, headers: { 'x-cloudmoon-manifests': init?.headers['X-CloudMoon-Manifests'] } };
        const res = { statusCode: status, vary: value => headers.set('Vary', value),
            setHeader: (key, value) => headers.set(key, value),
            send: data => resolve(Response.json(data, { headers, status })) };
        route.stack[0].handle(req, res, () => res.send(rows));
    });
    assert.deepEqual(await (await native(url)).json(), rows);
    const scope = settingsScope(user);
    let now = 0;
    const client = runInNewContext('(' + manifestClient + ')(scope, native)', {
        native, scope, performance: { now: () => now }, location: { href: 'https://example.test/' },
        URL, Response, Headers, setTimeout: () => 1, clearTimeout,
    });
    const discover = () => client.handle(url);
    const get = (name, init) => client.handle('/scripts/extensions/' + name + '/manifest.json', init);
    assert.deepEqual(await (await discover()).json(), rows);
    assert.equal(client.stats.supplied, 3);
    for (const name of ['system', 'third-party/global', 'third-party/本地']) {
        assert.deepEqual(await (await get(name)).json(), { version: 1 });
        assert.equal(get(name), undefined);
    }
    for (const name of ['linked', 'bad', 'large', 'ambiguous']) assert.equal(get('third-party/' + name), undefined);
    await writeFile(join(system, 'manifest.json'), '{"version":2}');
    await discover();
    assert.equal((await (await get('system')).json()).version, 2);
    assert.equal(get('third-party/global', { cache: 'reload' }), undefined);
    now = 2000;
    assert.equal(get('third-party/本地'), undefined);
    await discover();
    client.handle('/api/extensions/update', { method: 'POST' });
    assert.equal(get('system'), undefined);
    user.profile.handle = 'b';
    await discover();
    assert.equal(get('system'), undefined);
    user.profile.handle = 'a';
    status = 429;
    assert.equal((await discover()).status, 429);
    assert.equal(get('system'), undefined);
    detach();
    assert.equal(route.stack.length, 1);
});
