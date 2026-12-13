import test from 'node:test';
import assert from 'node:assert/strict';
import { chatKey, chatRequest, getChatIdentity, readChatResponse, sanitizeChatValue,
    snapshotFromContext, snapshotFromServer, snapshotHash, snapshotHashV1, snapshotToJsonl,
    verifySnapshotRecordHash } from '../modules/chat-guard-core.js';

const identity = { account: 'a'.repeat(64), kind: 'character', avatar: 'alice.png', chatId: 'chat-1', characterName: 'Alice' };
const response = (value, ok = true, status = 200) => ({ ok, status, json: async () => typeof value === 'string' ? JSON.parse(value) : value });

test('uses stable account, avatar/group and file identifiers instead of a character array index', () => {
    const context = { characterId: 99, chatId: 'one.jsonl', characters: { 0: { avatar: 'alice.png', name: 'Alice' }, 99: { avatar: 'alice.png', name: 'Alice' } }, chatMetadata: {} };
    const first = getChatIdentity(context, 'account');
    assert.equal(first.avatar, 'alice.png'); assert.equal(first.chatId, 'one.jsonl');
    assert.equal(chatKey(first), chatKey(getChatIdentity({ ...context, characterId: 0 }, 'account')));
    assert.notEqual(chatKey(first), chatKey(getChatIdentity(context, 'other-account')));
    const group = getChatIdentity({ groupId: 7, chatId: 'group-file', groups: [{ id: 7, name: 'Group' }] }, 'account');
    assert.equal(chatRequest(group, {}).url, '/api/chats/group/get');
    assert.deepEqual(JSON.parse(chatRequest(group, {}).init.body), { id: 'group-file' });
    assert.deepEqual(JSON.parse(chatRequest(first, {}).init.body), { ch_name: 'Alice', file_name: 'one.jsonl', avatar_url: 'alice.png' });
});

test('accepts only real arrays and rejects ambiguous objects, HTTP errors and truncated JSON', async () => {
    for (const status of [403, 408, 429, 500, 502, 503, 504]) {
        await assert.rejects(readChatResponse(response([], false, status), identity), /HTTP/);
    }
    await assert.rejects(readChatResponse(response({}), identity), /不是数组/);
    await assert.rejects(readChatResponse(response('[{"chat_metadata":{}'), identity), /JSON 解析失败/);
    const empty = await readChatResponse(response([]), identity);
    assert.deepEqual(empty.messages, []);
    const loaded = await readChatResponse(response([{ chat_metadata: { integrity: 'id' }, user_name: 'u' }, { mes: 'hello', extra: { x: 1 } }]), identity);
    assert.equal(loaded.header.user_name, 'u'); assert.equal(loaded.messages[0].extra.x, 1);
});

test('retains raw message extensions, swipes and reasoning while removing named credentials', async () => {
    const context = { characterId: 0, chatId: 'chat', characters: [{ avatar: 'alice.png', name: 'Alice' }],
        chatMetadata: { integrity: 'id', api_key: 'do-not-store', nested: { password: 'no', keep: true } },
        chat: [{ mes: 'raw **markdown**', extra: { reasoning: 'thought', token_count: 4, authorization: 'no' },
            swipes: ['raw **markdown**', 'other'], swipe_info: [{ extra: { media: ['image.png'] } }] }] };
    const snapshot = snapshotFromContext(context, 'account');
    assert.equal(snapshot.messages[0].mes, 'raw **markdown**');
    assert.equal(snapshot.messages[0].extra.reasoning, 'thought');
    assert.equal(snapshot.messages[0].extra.token_count, 4);
    assert.equal(snapshot.messages[0].swipes.length, 2);
    assert.equal(snapshot.header.chat_metadata.api_key, undefined);
    assert.equal(snapshot.header.chat_metadata.nested.password, undefined);
    assert.equal(snapshot.header.chat_metadata.nested.keep, true);
    assert.equal(snapshot.messages[0].extra.authorization, undefined);
    const jsonl = snapshotToJsonl(snapshot);
    assert.equal(JSON.parse(jsonl.split('\n')[1]).extra.reasoning, 'thought');
    assert.doesNotMatch(jsonl, /do-not-store/);
    assert.deepEqual(sanitizeChatValue([1, null, 2]), [1, null, 2]);
});

test('SHA-256 is deterministic across object key order and detects every content change', async () => {
    const a = snapshotFromServer(identity, [{ chat_metadata: { integrity: 'id', b: 2, a: 1 } }, { mes: 'one', extra: { x: 1 } }]);
    const b = snapshotFromServer(identity, [{ chat_metadata: { a: 1, b: 2, integrity: 'id' } }, { extra: { x: 1 }, mes: 'one' }]);
    assert.equal(await snapshotHash(a), await snapshotHash(b));
    assert.match(await snapshotHash(a), /^[a-f0-9]{64}$/);
    b.messages[0].extra.x = 2;
    assert.notEqual(await snapshotHash(a), await snapshotHash(b));
    b.messages[0].extra.x = 1;
    b.header.extension = { revision: 1 };
    assert.notEqual(await snapshotHash(a), await snapshotHash(b), 'header extension data participates in the hash');
    a.header.extension = { revision: 1 };
    assert.equal(await snapshotHash(a), await snapshotHash(b));
    a.header.user_name = 'native-a'; b.header.user_name = 'native-b';
    assert.equal(await snapshotHash(a), await snapshotHash(b), 'native unused display fields are normalized');
    await verifySnapshotRecordHash(a, { hashVersion: 1, hash: await snapshotHashV1(a) });
    await assert.rejects(verifySnapshotRecordHash(a, { hashVersion: 2, hash: await snapshotHashV1(a) }), /哈希不匹配/);
});
