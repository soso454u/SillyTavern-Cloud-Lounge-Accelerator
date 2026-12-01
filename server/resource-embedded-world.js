import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { directoryPath, isRecord, openContent, readCard } from './resource-content.js';
import { resolveEntry, ResourceError } from './resource-files.js';

// SillyTavern 1.18/1.19 character-book extension names mapped to standalone world entries.
const EXTENSION_FIELDS = {
    position: 'position', exclude_recursion: 'excludeRecursion', prevent_recursion: 'preventRecursion',
    delay_until_recursion: 'delayUntilRecursion', display_index: 'displayIndex', probability: 'probability',
    useProbability: 'useProbability', depth: 'depth', selectiveLogic: 'selectiveLogic', outlet_name: 'outletName',
    group: 'group', group_override: 'groupOverride', group_weight: 'groupWeight', scan_depth: 'scanDepth',
    case_sensitive: 'caseSensitive', match_whole_words: 'matchWholeWords', use_group_scoring: 'useGroupScoring',
    automation_id: 'automationId', role: 'role', vectorized: 'vectorized', sticky: 'sticky', cooldown: 'cooldown',
    delay: 'delay', match_persona_description: 'matchPersonaDescription', match_character_description: 'matchCharacterDescription',
    match_character_personality: 'matchCharacterPersonality', match_character_depth_prompt: 'matchCharacterDepthPrompt',
    match_scenario: 'matchScenario', match_creator_notes: 'matchCreatorNotes', triggers: 'triggers', ignore_budget: 'ignoreBudget',
};

function standaloneBook(book) {
    if (!Array.isArray(book?.entries) || !book.entries.length || !book.entries.every(isRecord)) {
        throw new ResourceError(422, '内嵌世界书格式无法识别，角色卡已保留');
    }
    const validId = id => Number.isSafeInteger(id) && id >= 0;
    const reserved = new Set(book.entries.map(entry => entry.id).filter(validId));
    const entries = {};
    let nextId = 0;
    const originalEntries = book.entries.map((entry, index) => {
        let uid = entry.id;
        if (!validId(uid) || Object.hasOwn(entries, uid)) {
            while (reserved.has(nextId)) nextId++;
            uid = nextId++;
        }
        const extensions = isRecord(entry.extensions) ? entry.extensions : {};
        const fields = Object.fromEntries(Object.entries(EXTENSION_FIELDS)
            .filter(([key]) => Object.hasOwn(extensions, key)).map(([key, field]) => [field, extensions[key]]));
        entries[uid] = {
            uid, key: entry.keys ?? [], keysecondary: entry.secondary_keys ?? [], comment: entry.comment ?? '',
            content: entry.content ?? '', constant: entry.constant ?? false, selective: entry.selective ?? false,
            order: entry.insertion_order ?? 100, position: entry.position === 'before_char' ? 0 : 1,
            disable: !entry.enabled, addMemo: Boolean(entry.comment), displayIndex: index,
            probability: 100, useProbability: true, depth: 4, groupWeight: 100, ...fields, extensions,
        };
        return { ...entry, id: uid, uid };
    });
    return { entries, originalData: { ...book, entries: originalEntries } };
}

export async function preserveEmbeddedWorld(root, item, signal) {
    const { card } = await readCard(root, item.path, item.stamp, signal);
    const book = card.character_book;
    const bytes = Buffer.from(JSON.stringify(standaloneBook(book)));
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const title = String(book.name || card.name || item.name.slice(0, -4)).replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, '_').replace(/^[.\s]+|[.\s]+$/gu, '');
    const base = `${[...title].slice(0, 40).join('') || '世界书'}（内嵌备份 ${digest}）`;
    const folder = directoryPath(root, 'worlds');
    if (!folder) throw new ResourceError(409, '世界书目录不可用，角色卡已保留');
    const destination = await resolveEntry(root, folder);
    if (!destination.stat.isDirectory() || destination.stat.dev !== root.device) throw new ResourceError(409, '世界书目录不可用，角色卡已保留');
    const temp = path.join(destination.full, '.cla-embedded-' + randomUUID() + '.tmp');
    const file = await open(temp, 'wx', 0o600);
    try {
        try {
            await file.writeFile(bytes);
            await file.sync();
        } finally { await file.close(); }
        const { stat } = await resolveEntry(root, folder);
        if (stat.dev !== destination.stat.dev || stat.ino !== destination.stat.ino) throw new ResourceError(409, '世界书目录已变化，角色卡已保留');
        for (let index = 0; index < 32; index++) {
            signal.throwIfAborted();
            const name = index ? `${base}-${index + 1}` : base;
            const filename = name + '.json';
            try {
                // Publishing by link is atomic and never replaces an existing book.
                await link(temp, path.join(destination.full, filename));
                return name;
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
                const existing = await openContent(root, folder + '/' + filename).catch(() => null);
                if (!existing) continue;
                try {
                    if (existing.stat.size === BigInt(bytes.length) && bytes.equals(await existing.file.readFile())) return name;
                } finally { await existing.file.close(); }
            }
        }
        throw new ResourceError(409, '已有同名世界书备份，角色卡已保留');
    } finally {
        await unlink(temp).catch(() => {});
    }
}
