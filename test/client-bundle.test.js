import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const installRoot = new URL('https://example.test/scripts/extensions/third-party/cloud-lounge-accelerator/');
const imports = source => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)].map(match => match[1]);

async function graph(entry, { staticOnly = false } = {}) {
    const own = new Map();
    const native = new Set();
    async function visit(relativePath) {
        if (own.has(relativePath)) return;
        const source = await readFile(new URL(relativePath, root), 'utf8');
        own.set(relativePath, source);
        const content = staticOnly ? source.replace(/\bimport\s*\(\s*['"][^'"]+['"]\s*\)/g, '') : source;
        for (const specifier of imports(content)) {
            const resolved = new URL(specifier, new URL(relativePath, installRoot));
            if (resolved.href.startsWith(installRoot.href)) await visit(resolved.href.slice(installRoot.href.length));
            else native.add(resolved.href);
        }
    }
    await visit(entry);
    return { own, native };
}

test('published client preserves native module locations across bundling', async () => {
    const [source, bundled] = await Promise.all([graph('index.js'), graph('dist/index.js')]);
    assert.deepEqual([...bundled.native].sort(), [...source.native].sort());
    assert.ok(bundled.own.size <= 27, 'bound total chunks including optional UI and diagnostic imports');
});

test('manifest loads the published bundle and keeps optional runtime off the initial request path', async () => {
    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
    assert.equal(manifest.js, 'dist/index.js');
    assert.equal(manifest.css, `dist/style.css?v=${manifest.version}`, 'upgrades must request the matching layout stylesheet');
    const { own } = await graph(manifest.js, { staticOnly: true });
    assert.equal(own.size, 2, 'activation downloads only entry and shared helpers');
    assert.ok([...own.values()].reduce((sum, source) => sum + Buffer.byteLength(source), 0) < 51328);
    assert.ok(![...own.keys()].some(path => path.includes('deferred-runtime')));
    assert.ok(![...own.keys()].some(path => /export-optimizer|manual-|generation-sound/.test(path)));
    const entry = own.get(manifest.js);
    for (const hook of Object.values(manifest.hooks)) assert.match(entry, new RegExp(`\\b${hook}\\b`));
});

test('the ready runtime requests the transfer implementation only through a dynamic import', async () => {
    const { own: ready } = await graph('modules/deferred-runtime.js', { staticOnly: true });
    const { own: full } = await graph('modules/deferred-runtime.js');
    assert.equal(ready.has('modules/transfer-menu.js'), true);
    assert.equal(ready.has('modules/transfer-tools.js'), false);
    assert.equal(full.has('modules/transfer-tools.js'), true);
    for (const feature of ['preset-entry-actions', 'preset-token-preview', 'chat-history-batch', 'secret-key-batch', 'auto-connect', 'export-optimizer', 'generation-sound', 'generation-notification', 'chat-rendering', 'regex-ui-adapter', 'memory-diagnostics', 'performance-diagnostics', 'interaction-diagnostics']) {
        assert.equal(ready.has(`modules/${feature}.js`), false, `${feature} must wait for its own factory`);
        assert.equal(full.has(`modules/${feature}.js`), true);
    }

    const { own: output } = await graph('dist/index.js');
    const deferred = [...output.keys()].find(path => path.startsWith('dist/deferred-runtime-'));
    const transfer = [...output.keys()].find(path => path.startsWith('dist/transfer-tools-'));
    const resources = [...output.keys()].find(path => path.startsWith('dist/resource-panel-'));
    assert.ok(deferred && transfer && resources);
    const { own: readyOutput } = await graph(deferred, { staticOnly: true });
    assert.equal(readyOutput.has(transfer), false);
    assert.equal(readyOutput.has(resources), false);
    assert.ok(![...readyOutput.keys()].some(path => /(?:chat-rendering|regex-ui-adapter|memory-diagnostics|performance-diagnostics|interaction-diagnostics)-/.test(path)));
    assert.ok([...readyOutput.values()].reduce((sum, source) => sum + Buffer.byteLength(source), 0) < 130_000);
    const { own: resourceOutput } = await graph(resources, { staticOnly: true });
    assert.ok(![...resourceOutput.keys()].some(path => /(?:memory-diagnostics|performance-diagnostics|interaction-diagnostics)-/.test(path)));

});
