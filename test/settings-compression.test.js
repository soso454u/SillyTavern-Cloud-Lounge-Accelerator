import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';

test('window comparison uses escaped native strings in order, leaves files intact and prints only totals', t => {
    const root = mkdtempSync(join(tmpdir(), 'cloudmoon-window-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'src/endpoints'), { recursive: true });
    writeFileSync(join(root, 'src/endpoints/settings.js'), '');
    const directory = join(root, 'data/fixture/OpenAI Settings');
    mkdirSync(directory, { recursive: true });
    const names = ['PrivateA', 'PrivateB'];
    const raw = ['{ "prompt": "秘密🌙" }\n', JSON.stringify({ extensions: { text: 'Private"\\\n'.repeat(9000) } })];
    for (const i of [1, 0]) writeFileSync(join(directory, names[i] + '.json'), raw[i]);
    writeFileSync(join(directory, 'PrivateBad.json'), '{');
    const script = fileURLToPath(new URL('../scripts/analyze-settings-size.mjs', import.meta.url));
    const output = execFileSync(process.execPath, [script, '--compare-windows', '--root', root, '--user', 'fixture'], { encoding: 'utf8' });
    const body = JSON.stringify({ openai_settings: raw, openai_setting_names: names });
    assert.ok(output.includes('原始正文 ' + Buffer.byteLength(body) + ' B'));
    assert.match(output, /2 份 · 跳过无效 JSON 1 份/);
    assert.doesNotMatch(output, /Private|秘密|fixture/);
    for (const bits of [22, 24]) {
        const zipped = brotliCompressSync(body, { params: {
            [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_LGWIN]: bits,
        } });
        assert.ok(output.includes((2 ** (bits - 20)) + ' MiB 窗口 ' + zipped.length + ' B'));
    }
    names.forEach((name, i) => assert.equal(readFileSync(join(directory, name + '.json'), 'utf8'), raw[i]));
});
