import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Isolated executable model of the exact 1.19.1 integrity branch reviewed in
// docs/chat-guard-audit.md. It never points at a real SillyTavern data root.
async function checkChatIntegrity(filePath, integritySlug) {
    let text;
    try { text = await readFile(filePath, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return true; throw error; }
    if (!text) return true;
    let header;
    try { header = JSON.parse(text.split('\n')[0].replace(/^\uFEFF/, '')); } catch { return false; }
    if (!header || typeof header !== 'object' || Array.isArray(header)) return false;
    if (!header.chat_metadata?.integrity) return true;
    return header.chat_metadata.integrity === integritySlug;
}
async function save(filePath, chatData, patched) {
    const doIntegrityCheck = true;
    const slug = doIntegrityCheck ? chatData?.[0]?.chat_metadata?.integrity : undefined;
    const allowed = await checkChatIntegrity(filePath, slug);
    if (patched ? doIntegrityCheck && !allowed : slug && !allowed) throw new Error('integrity');
    await writeFile(filePath, chatData.map(item => JSON.stringify(item)).join('\n'));
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('temporary JSONL proves the old missing-slug path and the patched no-overwrite path', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cloudmoon-jsonl-integrity-'));
    t.after(() => import('node:fs/promises').then(({ rm }) => rm(directory, { recursive: true, force: true })));
    const file = path.join(directory, 'fake-chat.jsonl');
    const original = [{ chat_metadata: { integrity: 'original' } }, { mes: 'important', extra: { reasoning: 'keep' } }]
        .map(item => JSON.stringify(item)).join('\n');
    await writeFile(file, original); const before = hash(original);
    const missingSlug = [{ chat_metadata: {} }, { mes: 'greeting' }];
    await save(file, missingSlug, false);
    assert.notEqual(hash(await readFile(file, 'utf8')), before, 'isolated fixture reproduces the old vulnerability');
    await writeFile(file, original);
    await assert.rejects(save(file, missingSlug, true), /integrity/);
    assert.equal(hash(await readFile(file, 'utf8')), before, 'patched branch leaves original bytes untouched');
});

test('new, legacy and matching-integrity saves remain compatible in the isolated fixture', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cloudmoon-jsonl-compatible-'));
    t.after(() => import('node:fs/promises').then(({ rm }) => rm(directory, { recursive: true, force: true })));
    const file = path.join(directory, 'legacy.jsonl');
    await writeFile(file, JSON.stringify({ chat_metadata: {} }) + '\n' + JSON.stringify({ mes: 'legacy' }));
    await save(file, [{ chat_metadata: {} }, { mes: 'legal edit' }], true);
    assert.match(await readFile(file, 'utf8'), /legal edit/);
    await save(file, [{ chat_metadata: { integrity: 'new-id' } }, { mes: 'assigned integrity' }], true);
    await save(file, [{ chat_metadata: { integrity: 'new-id' } }, { mes: 'matching save' }], true);
    assert.match(await readFile(file, 'utf8'), /matching save/);
    const fresh = path.join(directory, 'new.jsonl');
    await save(fresh, [{ chat_metadata: {} }, { mes: 'new chat' }], true);
    assert.match(await readFile(fresh, 'utf8'), /new chat/);
});
