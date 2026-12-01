import path from 'node:path';
import { lstat, opendir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ResourceError, describe, resolveEntry, stamp, visibleName } from './resource-files.js';
import { createChatTagFilter } from '../utils/chat-tag-filter.js';
import {
    chatHeader, chatId, contentType, directoryPath, isChat, isRecord, limitedText,
    readCard, readChat, readChatHeader, readJson, readWorld, worldEntries,
} from './resource-content.js';

const PAGE = 24;
const MAX_FILES = 8000;
const PLAIN_FIELDS = [
    'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes',
    'system_prompt', 'post_history_instructions', 'creator', 'character_version',
];
const RUNTIME_FIELDS = new Set(['avatar', 'chat', 'create_date', 'date_added', 'date_last_chat', 'chat_size', 'data_size', 'fav']);
const digest = text => createHash('sha256').update(text).digest('hex');
const pageNumber = page => Math.max(0, Math.min(MAX_FILES, Math.trunc(Number(page)) || 0));

function scanBudget(signal, { bytes = 96 * 1024 * 1024, millis = 6000, verify = false } = {}) {
    const deadline = Date.now() + millis;
    const observed = verify ? new Map() : null;
    return {
        consume(count = 0) {
            signal.throwIfAborted();
            bytes -= count;
            if (bytes < 0 || Date.now() >= deadline) throw new ResourceError(413, '关联检查超过安全上限，请缩小检查范围');
        },
        track(relative, stat) {
            const current = stat && stamp(stat);
            if (observed?.has(relative) && observed.get(relative) !== current) {
                throw new ResourceError(409, '关联文件在核查期间变化，请重新检查');
            }
            observed?.set(relative, current);
        },
        async recheck(root) {
            if (!observed) return;
            for (const [relative, previous] of observed) {
                this.consume();
                const stat = await lstat(path.join(root.path, relative), { bigint: true }).catch(error => {
                    if (error.code === 'ENOENT') return null;
                    throw error;
                });
                if ((stat && stamp(stat)) !== previous) throw new ResourceError(409, '关联文件在核查期间变化，请重新检查');
            }
        },
    };
}

async function* folder(root, relative, signal, budget) {
    if (!relative) throw new ResourceError(409, '酒馆未提供此数据目录');
    const location = await resolveEntry(root, relative).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    budget.track(relative, location?.stat ?? null);
    if (!location) return;
    if (!location.stat.isDirectory()) throw new ResourceError(409, '预期的数据目录不可用');
    let count = 0;
    for await (const entry of await opendir(location.full)) {
        signal.throwIfAborted();
        budget.consume();
        if (++count > MAX_FILES) throw new ResourceError(413, '目录项目超过安全上限');
        yield { entry, relative: relative + '/' + entry.name };
    }
}

async function itemAt(root, relative, expected) {
    const type = contentType(root, relative);
    if (!type) throw new ResourceError(403, '此文件不支持内容或关联查询');
    const { stat } = await resolveEntry(root, relative);
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== root.device || !stat.ino) throw new ResourceError(403, '此文件不支持内容或关联查询');
    if (expected && stamp(stat) !== expected) throw new ResourceError(409, '文件已变化，请刷新');
    return { type, item: await describe(root, relative, stat) };
}

async function settings(root, budget) {
    // Only these SillyTavern fields are returned to callers. Core settings
    // cannot be requested through the content or download routes.
    const raw = await readJson(root, 'settings.json', undefined, budget);
    const worldSettings = raw.world_info_settings ?? raw;
    if (!isRecord(worldSettings)) throw new ResourceError(422, '无法确认世界书设置的引用结构');
    const wi = worldSettings.world_info;
    const globals = typeof wi === 'string' ? [wi] : Array.isArray(wi) ? wi : wi?.globalSelect ?? [];
    const extra = isRecord(wi) ? wi.charLore ?? [] : [];
    const personas = raw.power_user?.persona_descriptions ?? {};
    const persona = raw.power_user?.persona_description_lorebook;
    if (!Array.isArray(globals) || globals.some(name => typeof name !== 'string') || !Array.isArray(extra)
        || extra.some(row => typeof row?.name !== 'string' || !Array.isArray(row.extraBooks) || row.extraBooks.some(name => typeof name !== 'string'))
        || !isRecord(personas) || Object.values(personas).some(value => !isRecord(value) || value.lorebook != null && typeof value.lorebook !== 'string')
        || raw.power_user != null && !isRecord(raw.power_user)
        || persona != null && typeof persona !== 'string' || wi != null && typeof wi !== 'string' && !isRecord(wi) && !Array.isArray(wi)) {
        throw new ResourceError(422, '无法确认世界书设置的引用结构');
    }
    return { globals, extra, personas, persona };
}

export function primaryWorld({ card, raw }) {
    // V1 is converted by convertToV2 without a world field. The runtime
    // selects V2/V3 lore through the card data's extensions.world.
    const value = raw.spec === undefined ? undefined : card.extensions?.world;
    if (value != null && typeof value !== 'string') throw new ResourceError(422, '无法确认角色的世界书绑定');
    return value || '';
}

export async function linkedWorldFile(root, name) {
    const dir = directoryPath(root, 'worlds');
    const filename = name + '.json';
    if (!name || !dir || !visibleName(filename)) return null;
    return itemAt(root, dir + '/' + filename).then(({ item }) => item, () => null);
}

function briefCard({ card, raw }) {
    return {
        name: limitedText(card.name || raw.name, 180), spec: limitedText(raw.spec || 'V1', 40),
        fields: Object.fromEntries(PLAIN_FIELDS.map(key => [key, limitedText(card[key] ?? raw[key])])),
        alternateGreetings: (Array.isArray(card.alternate_greetings) ? card.alternate_greetings : []).slice(0, 12).map(value => limitedText(value, 3000)),
        embedded: isRecord(card.character_book) && Array.isArray(card.character_book.entries)
            ? { name: limitedText(card.character_book.name, 180), count: card.character_book.entries.length } : null,
        assets: Array.isArray(card.assets) ? card.assets.length : 0,
    };
}

function getChatFolder(root, item) {
    const chats = directoryPath(root, 'chats');
    const key = item.name.replace('.png', '');
    // Match the native avatar-to-chat mapping. Ambiguous filenames are kept
    // available for card preview but have no confirmed chat namespace.
    return chats && key && !key.includes('.png') && item.name.endsWith('.png') && visibleName(key) ? chats + '/' + key : null;
}

async function* candidatePaths(root, type, signal, budget) {
    const suffix = type === 'character' ? '.png' : '.json';
    const base = directoryPath(root, type === 'character' ? 'characters' : 'worlds');
    for await (const { entry, relative } of folder(root, base, signal, budget)) {
        if (entry.name.endsWith(suffix)) yield relative;
    }
}

async function* historyPaths(root, signal, budget) {
    for await (const sub of folder(root, directoryPath(root, 'chats'), signal, budget)) {
        if (!visibleName(sub.entry.name) || sub.entry.isSymbolicLink()) { yield sub.relative; continue; }
        if (!sub.entry.isDirectory()) continue;
        for await (const file of folder(root, sub.relative, signal, budget)) {
            if (isChat(file.entry.name)) yield file.relative;
        }
    }
    for await (const file of folder(root, directoryPath(root, 'groupChats'), signal, budget)) {
        if (isChat(file.entry.name)) yield file.relative;
    }
}

async function collectPaths(source, limit = MAX_FILES) {
    const items = [];
    for await (const relative of source) {
        if (items.length >= limit) throw new ResourceError(413, '项目数超过安全上限');
        items.push(relative);
    }
    return items.sort();
}

async function findGroups(root, avatar, signal, budget) {
    const rows = [];
    let unknown = 0;
    for await (const { entry, relative } of folder(root, directoryPath(root, 'groups'), signal, budget)) {
        if (!entry.name.endsWith('.json')) continue;
        try {
            const group = await readJson(root, relative, undefined, budget);
            if (!Array.isArray(group.members)) { unknown++; continue; }
            if (group.members.includes(avatar) && rows.length < 100) rows.push({ name: limitedText(group.name, 180) || entry.name, path: relative });
            else if (group.members.includes(avatar)) unknown++;
        } catch { unknown++; }
    }
    return { rows, unknown };
}

async function characterDetails(root, item, cardData, signal, budget) {
    const refs = [];
    const issues = [];
    const rawWorld = primaryWorld(cardData);
    const addBook = async (name, source) => {
        refs.push({ name, source, item: await linkedWorldFile(root, name) });
    };
    if (rawWorld) await addBook(rawWorld, '角色绑定');
    try {
        const configured = await settings(root, budget);
        const linked = configured.extra.find(row => row.name === item.name.slice(0, -4));
        for (const name of [...new Set(linked?.extraBooks)].slice(0, 100)) await addBook(name, '角色附加世界书');
        if (linked?.extraBooks.length > 100) issues.push('部分角色附加世界书未核实');
    } catch { issues.push('角色附加世界书设置无法确认'); }
    let groups = [];
    try {
        const result = await findGroups(root, item.name, signal, budget);
        groups = result.rows;
        if (result.unknown) issues.push(`有 ${result.unknown} 个群组的成员关系未知`);
    } catch { issues.push('未能完整核实群组成员关系'); }
    const cache = await linkedAvatarCache(root, item);
    return { refs, groups, issues, cache };
}

export async function linkedAvatarCache(root, item) {
    const cacheFolder = directoryPath(root, 'thumbnailsAvatar');
    if (!cacheFolder || !visibleName(item.name)) return null;
    // The native thumbnail endpoint maps type=avatar and the full avatar
    // filename onto thumbnailsAvatar. Personal images and global caches
    // have different scopes and are excluded.
    const relative = cacheFolder + '/' + item.name;
    return resolveEntry(root, relative).then(async ({ stat }) => {
        if (!stat.isFile()) return null;
        const cache = await describe(root, relative, stat);
        return ['safe', 'rebuild'].includes(cache.risk) ? cache : null;
    }, () => null);
}

export async function relatedChats(root, relative, expected, options, signal) {
    const { item, type } = await itemAt(root, relative, expected);
    if (type !== 'character') throw new ResourceError(400, '请选择角色卡');
    const budget = scanBudget(signal);
    const cardData = await readCard(root, relative, item.stamp, signal, { budget });
    return listRelatedChats(root, item, cardData, options, signal, budget);
}

async function listRelatedChats(root, item, cardData, options, signal, budget) {
    const folderPath = getChatFolder(root, item);
    if (!folderPath) return { rows: [], page: 0, pageSize: PAGE, total: 0, unknown: 1 };
    const matches = [], unknown = [];
    const q = limitedText(options.q, 150).trim().toLocaleLowerCase();
    for await (const { entry, relative: file } of folder(root, folderPath, signal, budget)) {
        if (isChat(entry.name) && (!q || entry.name.toLocaleLowerCase().includes(q))) matches.push(file);
        else if (!isChat(entry.name)) unknown.push(entry.name);
    }
    matches.sort();
    const page = Math.min(pageNumber(options.page), Math.max(0, Math.ceil(matches.length / PAGE) - 1));
    const rows = [];
    for (const file of matches.slice(page * PAGE, (page + 1) * PAGE)) {
        budget.consume();
        const candidate = await itemAt(root, file).then(result => result.item, () => null);
        if (!candidate) { rows.push({ path: file, unknown: true }); continue; }
        try {
            const header = await readChatHeader(root, file, candidate.stamp, signal, budget);
            rows.push({ ...candidate, world: limitedText(header.chat_metadata?.world_info, 180), saved: chatId(candidate.name) === cardData.raw.chat });
        } catch { rows.push({ ...candidate, unknown: true }); }
    }
    return { rows, page, pageSize: PAGE, total: matches.length, unknown: unknown.length };
}

export async function contentPreview(root, relative, expected, query, signal) {
    const { item, type } = await itemAt(root, relative, expected);
    const budget = scanBudget(signal);
    if (type === 'character') {
        const card = await readCard(root, relative, item.stamp, signal, { budget });
        if (query.view === 'embedded') {
            if (!Array.isArray(card.card.character_book?.entries) || card.card.character_book.entries.some(entry => !isRecord(entry))) {
                throw new ResourceError(422, '角色卡内嵌世界书格式无法识别');
            }
            return { item, type: 'embedded', book: worldEntries(card.card.character_book, query.page) };
        }
        const details = await characterDetails(root, item, card, signal, budget);
        const history = await listRelatedChats(root, item, card, {}, signal, scanBudget(signal, { millis: 3500 })).catch(() => null);
        return { item, type, card: briefCard(card), ...details, history };
    }
    if (type === 'world') {
        const world = await readWorld(root, relative, item.stamp, budget);
        const configured = await settings(root, budget).catch(() => null);
        return { item, type, name: limitedText(world.name, 180) || item.name.slice(0, -5),
            global: configured ? configured.globals.includes(item.name.slice(0, -5)) : null, book: worldEntries(world, query.page) };
    }
    const rows = [];
    const offset = Number(query.offset) || 0;
    const skip = Number(query.skip) || 0;
    const textOffset = Number(query.textOffset) || 0;
    const gzip = relative.endsWith('.gz');
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(skip) || skip < 0 || skip > 250000 || offset && gzip
        || !Number.isSafeInteger(textOffset) || textOffset < 0 || textOffset > 8 * 1024 * 1024) {
        throw new ResourceError(400, '聊天分页位置无效');
    }
    let header = {}, first = offset === 0, seen = 0, after = offset;
    const q = limitedText(query.q, 150).toLocaleLowerCase();
    const filterText = createChatTagFilter(query);
    const messageIndex = Number(query.message), swipeIndex = Number(query.swipe);
    const pageSize = [25, 50].includes(Number(query.limit)) ? Number(query.limit) : 10;
    const { more, continuation } = await readChat(root, relative, item.stamp, signal, (message, next) => {
        if (!gzip && after - offset >= 24 * 1024 * 1024) return true;
        if (first) {
            first = false;
            if (message && chatHeader(message)) { header = message; after = next; return false; }
        }
        const omitted = message === null;
        const text = typeof message?.mes === 'string' ? filterText(message.mes) : null;
        if ((!omitted && text === null) || q && !text?.toLocaleLowerCase().includes(q) || seen++ < skip) {
            after = next;
            return false;
        }
        if (rows.length >= pageSize) return true;
        after = next;
        if (omitted) {
            rows.push({ role: 'system', text: '', omitted: true });
            return false;
        }
        const selected = messageIndex === rows.length;
        const swipe = selected && Number.isInteger(swipeIndex) && Array.isArray(message.swipes) ? message.swipes[swipeIndex] : null;
        const body = typeof swipe === 'string' ? filterText(swipe) : text;
        const start = selected ? textOffset : 0;
        let end = Math.min(start + 16000, body.length);
        if (end < body.length && /[\uD800-\uDBFF]/u.test(body[end - 1])) end--;
        rows.push({
            name: limitedText(message.name, 120), role: message.is_user ? 'user' : message.is_system ? 'system' : 'character',
            date: limitedText(message.send_date, 100) || (typeof message.send_date === 'number' ? message.send_date : ''),
            text: body.slice(start, end), textNext: end < body.length ? end : null,
            swipes: Array.isArray(message.swipes) ? message.swipes.length : 0,
        });
        return false;
    }, { offset, skipLongLines: true });
    return { item, type, rows, more, next: gzip ? { skip: skip + rows.length } : { offset: continuation ?? after },
        world: limitedText(header.chat_metadata?.world_info, 180), character: limitedText(header.character_name, 180) };
}

function globalReferences(configured, name, removedNames) {
    const refs = [];
    if (configured.globals.includes(name)) refs.push({ source: '全局启用', name: '全局世界书设置' });
    for (const row of configured.extra) {
        if (!removedNames?.has(row.name) && row.extraBooks.includes(name)) refs.push({ source: '角色附加世界书', name: row.name });
    }
    if (configured.persona === name) refs.push({ source: '当前 Persona', name: '当前 Persona 设置' });
    for (const [avatar, data] of Object.entries(configured.personas)) {
        if (data.lorebook === name) refs.push({ source: 'Persona 绑定', name: avatar });
    }
    return refs;
}

async function worldReferenceAt(root, candidate, signal, budget, removingCards) {
    if (contentType(root, candidate) === 'character') {
        const card = await readCard(root, candidate, removingCards?.get(candidate), signal, { budget });
        const world = primaryWorld(card);
        return world && !removingCards?.has(candidate) ? { world, source: '角色绑定', name: limitedText(card.card.name || card.raw.name, 180), path: candidate } : null;
    }
    const header = await readChatHeader(root, candidate, undefined, signal, budget);
    const world = header.chat_metadata?.world_info;
    if (world != null && typeof world !== 'string') throw new ResourceError(422, '聊天的世界书引用无法核实');
    return world ? { world, source: '聊天绑定', name: path.posix.basename(candidate), path: candidate } : null;
}

export async function worldReferences(root, relative, expected, options, signal) {
    const { item, type } = await itemAt(root, relative, expected);
    if (type !== 'world') throw new ResourceError(400, '请选择独立世界书');
    const budget = scanBudget(signal);
    await readWorld(root, relative, item.stamp, budget);
    const name = item.name.slice(0, -5);
    const configured = await settings(root, budget).catch(() => null);
    const refs = configured ? globalReferences(configured, name) : [];
    let unknown = configured ? 0 : 1;
    const candidates = await collectPaths((async function* () {
        yield* candidatePaths(root, 'character', signal, budget);
        yield* historyPaths(root, signal, budget);
    })());
    const page = pageNumber(options.page);
    const start = page * PAGE;
    const batch = candidates.slice(start, start + PAGE);
    for (const candidate of batch) {
        budget.consume();
        try {
            const ref = await worldReferenceAt(root, candidate, signal, budget);
            if (ref?.world === name) refs.push(ref);
        } catch { unknown++; }
    }
    const visible = page ? refs.filter(ref => ref.path) : refs;
    return { refs: visible.slice(0, 200),
        unknown, hiddenReferences: Math.max(0, visible.length - 200), examined: batch.length, pageSize: PAGE, total: candidates.length, next: start + PAGE < candidates.length ? page + 1 : null };
}

export async function worldDeletionStatuses(root, items, signal, { removingCards, removedAvatars } = {}) {
    const budget = scanBudget(signal, { verify: true });
    const names = new Set(items.map(item => item.native.name));
    const unreferenced = new Set(names);
    const references = new Map();
    const configured = await settings(root, budget).catch(() => null);
    let unknown = !configured;
    if (configured) {
        const removedNames = new Set();
        const folder = directoryPath(root, 'characters');
        if (folder && removedAvatars?.length) {
            const extraNames = new Set(configured.extra.filter(row => row.extraBooks.some(name => names.has(name))).map(row => row.name));
            for (const avatar of removedAvatars) {
                const name = avatar.slice(0, -4);
                if (!extraNames.has(name)) continue;
                const relative = folder + '/' + avatar;
                const missing = await resolveEntry(root, relative).then(() => false, error => error.code === 'ENOENT');
                if (missing) {
                    budget.track(relative, null);
                    removedNames.add(name);
                }
            }
        }
        for (const name of names) {
            const [reference] = globalReferences(configured, name, removedNames);
            if (reference) {
                references.set(name, reference);
                unreferenced.delete(name);
            }
        }
    }
    let count = 0;
    for (const paths of [candidatePaths(root, 'character', signal, budget), historyPaths(root, signal, budget)]) {
        if (!unreferenced.size) break;
        try {
            for await (const candidate of paths) {
                budget.consume();
                if (++count > MAX_FILES) throw new ResourceError(413, '关联检查超过项目上限');
                try {
                    const ref = await worldReferenceAt(root, candidate, signal, budget, removingCards);
                    if (ref && unreferenced.delete(ref.world)) references.set(ref.world, ref);
                } catch { unknown = true; }
                if (!unreferenced.size) break;
            }
        } catch { unknown = true; }
    }
    signal.throwIfAborted();
    if (unreferenced.size) {
        try { await budget.recheck(root); }
        catch (error) {
            if (error.status !== 413) throw error;
            unknown = true;
        }
    }
    const withoutMatch = unknown ? 'unknown' : 'clear';
    return new Map([...names].map(name => [name, unreferenced.has(name)
        ? { status: withoutMatch } : { status: 'referenced', reference: references.get(name) }]));
}

function canonical(value, depth = 0) {
    if (depth > 50) throw new ResourceError(413, '内容嵌套超过安全上限');
    if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth + 1)).join(',') + ']';
    if (isRecord(value)) return '{' + Object.keys(value).sort()
        .map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
    return JSON.stringify(value);
}

function cardIdentity(cardData) {
    const { raw, card, image } = cardData;
    const extensions = Object.fromEntries(Object.entries(card.extensions ?? {}).filter(([key]) => !['fav', 'world'].includes(key)));
    const fields = Object.fromEntries(Object.entries(card).filter(([key]) => key !== 'extensions' && (card !== raw || !RUNTIME_FIELDS.has(key))));
    const core = { ...fields, extensions };
    const envelope = card === raw ? {} : Object.fromEntries(Object.entries(raw)
        .filter(([key]) => !RUNTIME_FIELDS.has(key) && key !== 'data' && !Object.hasOwn(card, key)));
    const book = isRecord(card.character_book) && Array.isArray(card.character_book.entries) && card.character_book.entries.every(isRecord)
        ? card.character_book : null;
    return { image, book, embedded: card.character_book ? digest(canonical(card.character_book)) : null, data: digest(canonical({ core, envelope, world: primaryWorld(cardData) })),
        setting: digest(canonical(core)), world: primaryWorld(cardData), summary: briefCard(cardData) };
}

function classify(type, first, second) {
    if (first.data === second.data) return type === 'world' || first.image === second.image ? 'exact' : 'avatar';
    if (type === 'world') {
        if (first.name === second.name || first.entryDigests.some(value => second.entrySet.has(value))) return 'revision';
        return 'different';
    }
    if (first.setting === second.setting) return first.world === second.world && first.image !== second.image ? 'avatar' : 'settings';
    const a = first.summary, b = second.summary;
    if (a.name && a.name === b.name) {
        return a.fields.creator && a.fields.creator === b.fields.creator && a.fields.character_version && b.fields.character_version
            && a.fields.character_version !== b.fields.character_version ? 'revision' : 'same-name';
    }
    return 'different';
}

async function comparisonData(root, item, type, signal, budget) {
    if (type === 'character') return cardIdentity(await readCard(root, item.path, item.stamp, signal, { image: true, budget }));
    const book = await readWorld(root, item.path, item.stamp, budget);
    const entryDigests = Object.values(book.entries).map(value => digest(canonical(value)));
    return { name: limitedText(book.name, 180) || item.name.slice(0, -5), data: digest(canonical(book)), book, entryDigests, entrySet: new Set(entryDigests) };
}

export async function compareResources(root, input, signal) {
    const { item, type } = await itemAt(root, input.path, input.stamp);
    if (!['character', 'world'].includes(type)) throw new ResourceError(400, '请选择角色卡或世界书');
    const budget = scanBudget(signal);
    const first = await comparisonData(root, item, type, signal, budget);
    if (typeof input.other === 'string') {
        const compared = await itemAt(root, input.other, input.otherStamp);
        if (compared.type !== type || item.path === compared.item.path) throw new ResourceError(400, '请选择另一份同类型文件');
        const second = await comparisonData(root, compared.item, type, signal, budget);
        const verdict = classify(type, first, second);
        if (type === 'character') {
            const changes = [...new Set([...Object.keys(first.summary.fields), ...Object.keys(second.summary.fields)])]
                .filter(key => first.summary.fields[key] !== second.summary.fields[key]);
            const configured = await settings(root, budget).catch(() => null);
            const extraBooks = file => configured?.extra.find(row => row.name === file.name.slice(0, -4))?.extraBooks.slice(0, 100) ?? [];
            const a = extraBooks(item), b = extraBooks(compared.item);
            const embedded = first.embedded !== second.embedded && (first.book || second.book);
            const bookA = embedded ? worldEntries(first.book ?? { entries: [] }, input.embeddedPage) : null;
            const bookB = embedded ? worldEntries(second.book ?? { entries: [] }, input.embeddedPage) : null;
            return { type, verdict, changes, imageEqual: first.image === second.image, embeddedEqual: first.embedded === second.embedded,
                bindingsEqual: configured ? first.world === second.world && canonical(a) === canonical(b) : null,
                first: { item, card: first.summary, world: first.world, extraBooks: a, embedded: bookA },
                second: { item: compared.item, card: second.summary, world: second.world, extraBooks: b, embedded: bookB } };
        }
        const a = first.book.entries, b = second.book.entries;
        const changes = [...new Set([...Object.keys(a), ...Object.keys(b)])]
            .filter(key => canonical(a[key]) !== canonical(b[key]));
        const page = Math.min(pageNumber(input.page), Math.max(0, Math.ceil(changes.length / 10) - 1));
        const ids = changes.slice(page * 10, page * 10 + 10);
        const entries = values => worldEntries({ entries: ids.map(key => values[key]).filter(Boolean) }, 0).rows;
        return { type, verdict, page, total: changes.length, pageSize: 10,
            configChanged: canonical({ ...first.book, entries: null }) !== canonical({ ...second.book, entries: null }),
            first: { item, name: first.name, book: entries(a), count: Object.keys(a).length },
            second: { item: compared.item, name: second.name, book: entries(b), count: Object.keys(b).length } };
    }
    const names = await collectPaths(candidatePaths(root, type, signal, budget));
    const page = pageNumber(input.page), start = page * 10;
    const q = limitedText(input.q, 150).trim().toLocaleLowerCase();
    const candidates = names.filter(name => name !== item.path && (!q || name.toLocaleLowerCase().includes(q)));
    const rows = [];
    for (const relative of candidates.slice(start, start + 10)) {
        budget.consume();
        const test = await itemAt(root, relative).then(result => result.item, () => null);
        try {
            if (!test) throw new Error();
            const second = await comparisonData(root, test, type, signal, budget);
            rows.push({ item: test, verdict: classify(type, first, second), name: second.summary?.name ?? second.name });
        } catch { rows.push({ item: test ?? { path: relative }, verdict: 'unknown' }); }
    }
    return { rows, page, pageSize: 10, total: candidates.length };
}
