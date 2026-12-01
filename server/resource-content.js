import path from 'node:path';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { ResourceError, resolveEntry, stamp, visibleName } from './resource-files.js';

const MiB = 1024 * 1024;
const MAX_CARD = 24 * MiB;
const MAX_JSON = 8 * MiB;
const MAX_CHAT_HEADER = 512 * 1024;
const MAX_CHAT_LINE = 8 * MiB;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const IMAGE_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'tRNS', 'gAMA', 'cHRM', 'iCCP', 'sRGB', 'acTL', 'fcTL', 'fdAT']);
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const limitedText = (value, max = 12000) => typeof value === 'string' ? value.slice(0, max) : '';
export const isChat = name => /\.jsonl(?:\.gz)?$/u.test(name);
export const chatId = name => name.replace(/\.jsonl(?:\.gz)?$/u, '');

export function directoryPath(root, key) {
    const directory = root.directories[key];
    return directory && directory !== root.path ? path.relative(root.path, directory).split(path.sep).join('/') : null;
}

export function contentType(root, relative) {
    if (root.kind !== 'user' || typeof relative !== 'string') return null;
    const name = path.posix.basename(relative);
    if (!visibleName(name) || /^(settings|config|credentials?|secrets?|package(?:-lock)?)\.json$/i.test(name)) return null;
    const parent = path.posix.dirname(relative);
    if (parent === directoryPath(root, 'characters') && name.endsWith('.png')) return 'character';
    if (parent === directoryPath(root, 'worlds') && name.endsWith('.json')) return 'world';
    if (isChat(name) && (path.posix.dirname(parent) === directoryPath(root, 'chats') || parent === directoryPath(root, 'groupChats'))) return 'chat';
    return null;
}

export async function openContent(root, relative, expected) {
    const { full, stat } = await resolveEntry(root, relative);
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== root.device || !stat.ino) throw new ResourceError(403, '此文件不支持读取');
    if (expected && expected !== stamp(stat)) throw new ResourceError(409, '文件已变化，请刷新');
    const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) throw new ResourceError(409, '文件已变化，请刷新');
        return { file, stat };
    } catch (error) {
        await file.close();
        throw error;
    }
}

function parseJson(bytes) {
    if (!isUtf8(bytes)) throw new ResourceError(422, '文件包含无效文本');
    try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')); }
    catch { throw new ResourceError(422, '文件内容损坏或格式无法识别'); }
}

async function readBytes(file, offset, length) {
    const bytes = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
        const { bytesRead } = await file.read(bytes, read, length - read, offset + read);
        if (!bytesRead) throw new ResourceError(409, '文件已变化或内容不完整');
        read += bytesRead;
    }
    return bytes;
}

export async function readJson(root, relative, expected, budget) {
    const { file, stat } = await openContent(root, relative, expected);
    try {
        const size = Number(stat.size);
        if (size > MAX_JSON) throw new ResourceError(413, 'JSON 超过 8 MiB 安全读取上限');
        budget?.consume(size);
        const data = parseJson(await readBytes(file, 0, size));
        if (!isRecord(data)) throw new ResourceError(422, 'JSON 结构无法识别');
        if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) throw new ResourceError(409, '文件已变化，请刷新');
        budget?.track?.(relative, stat);
        return data;
    } finally { await file.close(); }
}

export async function readCard(root, relative, expected, signal, { image = false, budget } = {}) {
    const { file, stat } = await openContent(root, relative, expected);
    try {
        const size = Number(stat.size);
        if (size > MAX_CARD) throw new ResourceError(413, '角色卡超过 24 MiB 安全读取上限');
        if (size < 20 || !PNG.equals(await readBytes(file, 0, PNG.length))) throw new ResourceError(422, '角色头像 PNG 无法识别');
        const images = image ? createHash('sha256') : null;
        const chunks = new Map();
        let offset = PNG.length, end = false;
        for (let index = 0; index < 4096 && offset + 12 <= size; index++) {
            signal.throwIfAborted();
            budget?.consume(12);
            const header = await readBytes(file, offset, 8);
            const length = header.readUInt32BE(0), kind = header.toString('ascii', 4);
            if (offset + length + 12 > size || !/^[A-Za-z]{4}$/u.test(kind) || index === 0 && (kind !== 'IHDR' || length !== 13)) break;
            if (kind === 'tEXt' && length >= 5) {
                const prefix = await readBytes(file, offset + 8, 5);
                const key = prefix.toString('ascii').toLowerCase();
                if ((key === 'chara' || key === 'ccv3\0') && !chunks.has(key)) {
                    if (length > MAX_JSON) throw new ResourceError(413, '角色设定超过安全读取上限');
                    budget?.consume(length);
                    const raw = await readBytes(file, offset + 8, length);
                    if (key === 'ccv3\0' || raw[5] === 0) chunks.set(key, raw.subarray(raw.indexOf(0) + 1));
                }
            }
            if (images && IMAGE_CHUNKS.has(kind)) {
                budget?.consume(length);
                images.update(header).update(await readBytes(file, offset + 8, length));
            }
            if (kind === 'IEND' && length === 0) { end = true; break; }
            offset += length + 12;
        }
        const encoded = chunks.get('ccv3\0') ?? chunks.get('chara');
        if (!end || !encoded || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded.toString('latin1'))) throw new ResourceError(422, 'PNG 角色设定无法识别');
        const raw = parseJson(Buffer.from(encoded.toString('ascii'), 'base64'));
        if (!isRecord(raw) || !isRecord(raw.data) && typeof raw.name !== 'string' || raw.spec !== undefined && !isRecord(raw.data)) {
            throw new ResourceError(422, '角色卡结构无法识别');
        }
        if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) throw new ResourceError(409, '文件已变化，请刷新');
        budget?.track?.(relative, stat);
        return { raw, card: isRecord(raw.data) ? raw.data : raw, image: images?.digest('hex') };
    } finally { await file.close(); }
}

export async function readWorld(root, relative, expected, budget) {
    const data = await readJson(root, relative, expected, budget);
    if (!isRecord(data.entries) || Object.values(data.entries).some(entry => !isRecord(entry))) throw new ResourceError(422, '世界书条目结构无法识别');
    return data;
}

// The original request compressor uses HTTP gzip. On-disk gzip, when present,
// is a separate JSONL archive. Its header follows the same format as plain JSONL.
export async function readChat(root, relative, expected, signal, visitor, { headerOnly = false, offset = 0, budget, skipLongLines = false } = {}) {
    const { file, stat } = await openContent(root, relative, expected);
    const gzip = relative.endsWith('.gz');
    const maxLine = headerOnly ? MAX_CHAT_HEADER : MAX_CHAT_LINE;
    const limit = headerOnly ? maxLine + 1 : 64 * MiB;
    const stream = file.createReadStream({ start: gzip ? 0 : offset, end: gzip ? (headerOnly ? MiB : 64 * MiB) - 1 : offset + limit - 1, highWaterMark: 32 * 1024, autoClose: false });
    const output = gzip ? new PassThrough() : stream;
    const controller = new AbortController();
    const workSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(headerOnly ? 2200 : 5000)]);
    const bound = new Transform({
        transform(chunk, _, complete) {
            // Keep a hard compressed-input limit even when a gzip member
            // happens to end exactly at the read boundary.
            compressed += chunk.length;
            complete(compressed >= (headerOnly ? MiB : 64 * MiB) ? new ResourceError(413, '压缩输入超过读取上限') : null, chunk);
        },
    });
    let compressed = 0;
    const pumped = gzip ? pipeline(stream, bound, createGunzip({ chunkSize: 32 * 1024 }), output, { signal: workSignal }).catch(error => error) : null;
    const abort = () => output.destroy(new ResourceError(408, '聊天读取已取消或超过时间上限'));
    workSignal.addEventListener('abort', abort, { once: true });
    let pending = [], length = 0, decoded = 0, position = offset, stopped = false, continuation;
    const append = bytes => {
        if (!bytes.length) return;
        length += bytes.length;
        if (length <= maxLine) pending.push(bytes);
        else if (skipLongLines) pending = [];
        else throw new ResourceError(413, `聊天单行超过 ${headerOnly ? '512 KiB' : '8 MiB'} 安全读取上限`);
    };
    const line = newline => {
        const oversized = length > maxLine;
        const bytes = oversized ? null : pending.length === 1 ? pending[0] : Buffer.concat(pending, length);
        position += length + Number(newline);
        pending = [];
        length = 0;
        if (oversized) return visitor(null, position);
        if (!bytes.length || bytes.length === 1 && bytes[0] === 13) return false;
        const item = parseJson(bytes);
        if (!isRecord(item)) throw new ResourceError(422, '聊天记录格式无法识别');
        return visitor(item, position);
    };
    try {
        outer: for await (const chunk of output) {
            workSignal.throwIfAborted();
            budget?.consume(chunk.length);
            decoded += chunk.length;
            if (decoded > limit + 32768) throw new ResourceError(413, '聊天解压或读取量超过安全上限');
            let start = 0;
            for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
                append(chunk.subarray(start, end));
                if (line(true)) { stopped = true; break outer; }
                if (position - offset > limit) throw new ResourceError(413, '聊天解压或读取量超过安全上限');
                start = end + 1;
            }
            append(chunk.subarray(start));
        }
        if (!stopped && !gzip && Number(stat.size) - offset > limit) {
            if (!skipLongLines || position === offset) throw new ResourceError(413, '聊天读取量超过安全上限');
            continuation = position;
            stopped = true;
        }
        if (!stopped) {
            if (await pumped) throw new ResourceError(422, '压缩聊天不完整或无法解压');
            if (length) stopped = line(false);
        }
        if (stamp(await file.stat({ bigint: true })) !== stamp(stat)) throw new ResourceError(409, '文件已变化，请刷新');
        budget?.track?.(relative, stat);
        return { more: stopped, continuation };
    } catch (error) {
        if (error instanceof ResourceError) throw error;
        if (workSignal.aborted) throw new ResourceError(408, '聊天读取已取消或超过时间上限');
        throw new ResourceError(422, '聊天损坏或压缩格式无法识别');
    } finally {
        workSignal.removeEventListener('abort', abort);
        controller.abort();
        stream.destroy();
        await pumped;
        await file.close();
    }
}

export function chatHeader(item) {
    return (Object.hasOwn(item, 'chat_metadata') || !Object.hasOwn(item, 'mes') && ['user_name', 'character_name', 'create_date'].some(key => Object.hasOwn(item, key)));
}

export async function readChatHeader(root, relative, expected, signal, budget) {
    let header;
    await readChat(root, relative, expected, signal, item => { header = item; return true; }, { headerOnly: true, budget });
    if (!header) return {};
    if (chatHeader(header) && (!Object.hasOwn(header, 'chat_metadata') || isRecord(header.chat_metadata))) return header;
    if (typeof header.mes === 'string' && !Object.hasOwn(header, 'chat_metadata') && directoryPath(root, 'groupChats') === path.posix.dirname(relative)) return {};
    throw new ResourceError(422, '聊天元数据无法确认');
}

export async function validateArchive(root, relative, expected) {
    // Deletion targets the confirmed file itself. A damaged or oversized
    // payload shouldn't require decompression just to remove that file.
    const { file, stat } = await openContent(root, relative, expected);
    try {
        if (stat.size < 10n) throw new ResourceError(422, '压缩聊天文件头无法识别');
        const header = await readBytes(file, 0, 10);
        if (header[0] !== 0x1f || header[1] !== 0x8b || header[2] !== 8 || (header[3] & 0xe0)) {
            throw new ResourceError(422, '压缩聊天文件头无法识别');
        }
    } finally { await file.close(); }
}

export function worldEntries(book, page) {
    const entries = Array.isArray(book.entries) ? book.entries : Object.values(book.entries);
    const index = Math.max(0, Math.min(Math.ceil(entries.length / 10) - 1, Math.trunc(Number(page)) || 0));
    return {
        page: index, total: entries.length, pageSize: 10, enabled: entries.filter(entry => (entry.enabled ?? !entry.disable) === true).length,
        rows: entries.slice(index * 10, index * 10 + 10).map(entry => ({
            name: limitedText(entry.comment || entry.name, 180), content: limitedText(entry.content),
            primary: (Array.isArray(entry.key) ? entry.key : Array.isArray(entry.keys) ? entry.keys : []).slice(0, 40).map(key => limitedText(key, 160)),
            secondary: (Array.isArray(entry.keysecondary) ? entry.keysecondary : Array.isArray(entry.secondary_keys) ? entry.secondary_keys : []).slice(0, 40).map(key => limitedText(key, 160)),
            enabled: (entry.enabled ?? !entry.disable) === true,
            conditions: Object.fromEntries(['constant', 'vectorized', 'selective', 'selectiveLogic', 'caseSensitive',
                'matchWholeWords', 'useGroupScoring', 'probability', 'useProbability', 'position', 'depth',
                'order', 'scanDepth', 'group', 'sticky', 'cooldown', 'delay', 'excludeRecursion', 'preventRecursion']
                .filter(key => ['boolean', 'number', 'string'].includes(typeof entry[key]))
                .map(key => [key, typeof entry[key] === 'string' ? limitedText(entry[key], 180) : entry[key]])),
        })),
    };
}
