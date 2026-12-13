import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const patchPath = path.resolve('patches/chat-guard/sillytavern-1.19.1-integrity.patch');
const source = `export async function trySaveChat(chatData, filePath, skipIntegrityCheck = false, handle, cardName, backupDirectory) {
    const doIntegrityCheck = (checkIntegrity && !skipIntegrityCheck);
    const chatIntegritySlug = doIntegrityCheck ? chatData?.[0]?.chat_metadata?.integrity : undefined;

    if (chatIntegritySlug && !await checkChatIntegrity(filePath, chatIntegritySlug)) {
        throw new IntegrityMismatchError(\`Chat integrity check failed for "\${filePath}". The expected integrity slug was "\${chatIntegritySlug}".\`);
    }
    tryWriteFileSync(filePath, jsonlData);
}
`;

test('optional integrity patch applies and rolls back only in an isolated source fixture', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'cloudmoon-native-patch-'));
    t.after(() => import('node:fs/promises').then(({ rm }) => rm(directory, { recursive: true, force: true })));
    await mkdir(path.join(directory, 'src/endpoints'), { recursive: true });
    const target = path.join(directory, 'src/endpoints/chats.js');
    await writeFile(target, source);
    execFileSync('git', ['apply', '--check', patchPath], { cwd: directory });
    execFileSync('git', ['apply', patchPath], { cwd: directory });
    const patched = await readFile(target, 'utf8');
    assert.match(patched, /if \(doIntegrityCheck && !await checkChatIntegrity/);
    assert.doesNotMatch(patched, /if \(chatIntegritySlug &&/);
    execFileSync('git', ['apply', '-R', patchPath], { cwd: directory });
    assert.equal(await readFile(target, 'utf8'), source);
});
