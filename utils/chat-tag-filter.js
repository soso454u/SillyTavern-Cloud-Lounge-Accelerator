import { CHAT_TAG_NAME, normalizeChatTags } from '../client-core.js';
export { CHAT_TAG_INPUT_LIMIT, normalizeChatTags } from '../client-core.js';

const TAG = new RegExp(String.raw`<(\/?)(${CHAT_TAG_NAME})(?=[\s/>])(?:[^"<>'/]|\/(?!>)|"[^"<]*"|'[^'<]*')*(\/?)>`, 'gu');

export function createChatTagFilter(value) {
    const { includeTags, excludeTags } = normalizeChatTags(value);
    if (!includeTags && !excludeTags) return text => text;
    const include = new Set(includeTags.split(' ').filter(Boolean));
    const exclude = new Set(excludeTags.split(' ').filter(Boolean));
    return text => {
        const depth = new Map();
        const pieces = [];
        let included = 0, excluded = 0, start = 0, betweenSections = false;
        const visible = () => !excluded && (!include.size || included > 0);
        const append = end => {
            if (!visible() || end <= start) return;
            if (betweenSections && pieces.length) pieces.push('\n\n');
            pieces.push(text.slice(start, end));
            betweenSections = false;
        };
        for (const match of text.matchAll(TAG)) {
            const [, closing, tag, selfClosing] = match;
            const name = tag.toLowerCase();
            const hides = exclude.has(name);
            if (!hides && !include.has(name)) continue;
            append(match.index);
            start = match.index + match[0].length;
            if (selfClosing && !closing) continue;
            const count = depth.get(name) ?? 0;
            if (closing && count === 0) continue;
            const change = closing ? -1 : 1;
            depth.set(name, count + change);
            if (hides) excluded += change;
            else {
                included += change;
                if (included === 0) betweenSections = true;
            }
        }
        append(text.length);
        return pieces.join('');
    };
}
