export const CHAT_GUARD_STATES = Object.freeze({
    UNLOADED: 'unloaded', LOADING: 'loading', LOADED: 'loaded', LOAD_FAILED: 'load-failed',
    SAVING: 'saving', SAVED: 'saved', SAVE_FAILED: 'save-failed', UNKNOWN: 'unknown', CONFLICT: 'conflict',
});
export const SNAPSHOT_HASH_VERSION = 2;

const SECRET_KEYS = new Set([
    'api-key', 'api_key', 'apikey', 'password', 'cookie', 'cookies', 'authorization',
    'proxy-authorization', 'secret', 'secret-key', 'secret_key', 'access-token',
    'access_token', 'refresh-token', 'refresh_token', 'credential', 'credentials',
]);

export function sanitizeChatValue(value, seen = new WeakMap()) {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) throw new TypeError('聊天数据包含循环引用，无法建立快照');
    if (value instanceof Date) return new Date(value);
    if (value instanceof Blob || value instanceof File || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
    const output = Array.isArray(value) ? [] : {};
    seen.set(value, output);
    for (const key of Object.keys(value)) {
        if (!Array.isArray(value) && SECRET_KEYS.has(key.toLowerCase())) continue;
        const item = sanitizeChatValue(value[key], seen);
        if (item !== undefined) output[key] = item;
    }
    return output;
}

export function cloneChatValue(value) {
    return sanitizeChatValue(value);
}

export function getChatIdentity(context, account) {
    if (!account || !context?.chatId) return null;
    const groupId = context.groupId == null ? null : String(context.groupId);
    if (groupId) {
        return Object.freeze({ account, kind: 'group', groupId, chatId: String(context.chatId),
            name: context.groups?.find(group => String(group.id) === groupId)?.name ?? `群组 ${groupId}` });
    }
    const character = context.characters?.[context.characterId];
    const avatar = character?.avatar;
    if (!avatar) return null;
    return Object.freeze({ account, kind: 'character', avatar: String(avatar), chatId: String(context.chatId),
        name: character.name ?? String(avatar), characterName: character.name ?? '' });
}

export function chatKey(identity) {
    if (!identity) return null;
    return JSON.stringify([identity.account, identity.kind, identity.kind === 'group' ? identity.groupId : identity.avatar, identity.chatId]);
}

export function snapshotFromContext(context, account) {
    const identity = getChatIdentity(context, account);
    if (!identity || !Array.isArray(context.chat)) return null;
    return { identity, key: chatKey(identity), header: cloneChatValue({ chat_metadata: context.chatMetadata ?? {} }),
        messages: cloneChatValue(context.chat) };
}

export function snapshotFromServer(identity, data) {
    if (!Array.isArray(data)) throw new Error('聊天读取响应不是数组，已按读取失败处理');
    if (data.length > 0 && (!data[0] || typeof data[0] !== 'object' || Array.isArray(data[0]))) {
        throw new Error('聊天头无效，已按读取失败处理');
    }
    const header = data.length ? cloneChatValue(data[0]) : { chat_metadata: {} };
    if (!header.chat_metadata || typeof header.chat_metadata !== 'object' || Array.isArray(header.chat_metadata)) {
        throw new Error('聊天元数据无效，已按读取失败处理');
    }
    return { identity, key: chatKey(identity), header, messages: cloneChatValue(data.slice(1)) };
}

export async function readChatResponse(response, identity) {
    if (!response?.ok) throw new Error(`聊天读取失败（HTTP ${response?.status ?? '未知'}）`);
    let data;
    try { data = await response.json(); }
    catch (error) { throw new Error(`聊天 JSON 解析失败：${error.message}`, { cause: error }); }
    return snapshotFromServer(identity, data);
}

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
        if (value instanceof Date) return value.toJSON();
        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof Blob) {
            throw new TypeError('二进制聊天字段需在快照编码前处理');
        }
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
}

export function snapshotText(snapshot) {
    const header = { ...(snapshot.header ?? {}) };
    // Native saves intentionally replace these two display fields with
    // "unused". Preserve and hash every other header extension field.
    header.user_name = 'unused'; header.character_name = 'unused';
    return JSON.stringify(canonical({ header, messages: snapshot.messages ?? [] }));
}

export function snapshotTextV1(snapshot) {
    return JSON.stringify(canonical({ chat_metadata: snapshot.header?.chat_metadata ?? {}, messages: snapshot.messages ?? [] }));
}

export async function sha256Text(text, cryptoRef = globalThis.crypto) {
    if (!cryptoRef?.subtle) throw new Error('当前环境不支持 SHA-256');
    const bytes = new TextEncoder().encode(text);
    const digest = await cryptoRef.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function snapshotHash(snapshot, cryptoRef) {
    return sha256Text(snapshotText(snapshot), cryptoRef);
}

export function snapshotHashV1(snapshot, cryptoRef) {
    return sha256Text(snapshotTextV1(snapshot), cryptoRef);
}

export async function verifySnapshotRecordHash(snapshot, record, cryptoRef) {
    if (!record?.hash) throw new Error('快照缺少完整性哈希，已停止恢复');
    const actual = record.hashVersion === SNAPSHOT_HASH_VERSION
        ? await snapshotHash(snapshot, cryptoRef) : await snapshotHashV1(snapshot, cryptoRef);
    if (actual !== record.hash) throw new Error('快照内容哈希不匹配，可能已损坏，已停止恢复');
    return actual;
}

export function snapshotToJsonl(snapshot) {
    const header = { user_name: 'unused', character_name: 'unused', ...(snapshot.header ?? {}),
        chat_metadata: snapshot.header?.chat_metadata ?? {} };
    return [header, ...(snapshot.messages ?? [])].map(item => JSON.stringify(item)).join('\n') + '\n';
}

export function chatRequest(identity, headers) {
    const group = identity.kind === 'group';
    return {
        url: group ? '/api/chats/group/get' : '/api/chats/get',
        init: { method: 'POST', cache: 'no-cache', headers, body: JSON.stringify(group ? { id: identity.chatId } : {
            ch_name: identity.characterName, file_name: identity.chatId, avatar_url: identity.avatar,
        }) },
    };
}
