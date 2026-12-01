import { button, date, element, note, select, selectField, toolbar } from './resource-elements.js';
import { CHAT_TAG_INPUT_LIMIT, normalizeChatTags } from '../utils/chat-tag-filter.js';

const CHAT_TIME = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const TEXT_FORMAT = {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 'blockquote', 'ol', 'ul', 'li', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'hr'],
    ALLOWED_ATTR: [],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
};

export function mountResourceChatReader(details, target, initial, preferences) {
    const { item } = initial;
    const reader = element('article', null, 'cla-resource-reader');
    const output = element('div', null, 'cla-resource-reader-pages');
    const history = [{}];
    const visibleText = new Map();
    let tags = normalizeChatTags(preferences);
    let q = '', limit = 10, page = 0;
    let renderMarkdown;
    // SillyTavern already ships its Markdown converter and sanitizer.
    void import('../../../../lib.js').then(({ showdown, DOMPurify }) => {
        if (!DOMPurify?.isSupported) return;
        const converter = new showdown.Converter({ simpleLineBreaks: true, strikethrough: true });
        renderMarkdown = text => DOMPurify.sanitize(converter.makeHtml(text), TEXT_FORMAT);
        if (reader.isConnected) for (const [node, text] of visibleText) display(node, text);
    }).catch(() => {});
    const display = (node, text) => {
        visibleText.set(node, text);
        if (renderMarkdown) node.replaceChildren(renderMarkdown(text));
        else node.textContent = text;
    };

    const request = (position, extra, callback) => details.request('/content', item,
        { ...history[position], q, limit, ...tags, ...extra }, callback);
    const load = position => request(position, {}, data => {
        page = position;
        render(data);
        heading.scrollIntoView({ block: 'start' });
    });
    function render(data) {
        output.replaceChildren();
        visibleText.clear();
        for (const [index, row] of data.rows.entries()) {
            const section = element('section', null, 'cla-resource-reader-turn');
            section.dataset.role = row.role;
            const speaker = element('header', null, 'cla-resource-reader-speaker');
            const role = { user: '用户', system: '系统', character: '角色' }[row.role];
            speaker.append(element('strong', row.name || role), element('small', role));
            if (row.date) {
                const timestamp = new Date(row.date);
                if (Number.isFinite(timestamp.getTime())) {
                    const time = element('time', CHAT_TIME.format(timestamp));
                    time.dateTime = timestamp.toISOString();
                    time.title = date(row.date);
                    speaker.append(time);
                }
            }
            const words = element('div', null, 'cla-resource-reader-text');
            section.append(speaker, words);
            if (row.omitted) {
                words.append(note('这条消息超过 8 MiB 预览上限。可下载聊天备份查看原文。'));
                output.append(section);
                continue;
            }
            let swipe = '-1', segment = 0;
            const offsets = [0];
            const loadSegment = (next, selected = swipe) => request(page, { message: index, swipe: selected, textOffset: offsets[next] }, result => {
                const message = result.rows[index];
                if (!message) return;
                swipe = selected;
                segment = next;
                updateSegment(message);
            });
            const priorText = button('上一段正文', () => loadSegment(segment - 1));
            const nextText = button('下一段正文', () => loadSegment(segment + 1));
            const textPaging = toolbar(priorText, nextText);
            function updateSegment(message) {
                display(words, message.text || '这条消息没有匹配的正文。');
                offsets[segment + 1] = message.textNext;
                priorText.disabled = segment === 0;
                nextText.disabled = message.textNext == null;
                textPaging.hidden = priorText.disabled && nextText.disabled;
            }
            updateSegment(row);
            section.append(textPaging);
            if (row.swipes) {
                const versions = Array.from({ length: Math.min(row.swipes, 100) }, (_, i) => [i, `版本 ${i + 1}`]);
                const version = select(`第 ${index + 1} 条消息的回复版本`, [['-1', `回复版本 · ${row.swipes}`], ...versions]);
                version.addEventListener('change', () => { void loadSegment(0, version.value); });
                speaker.append(selectField(version));
            }
            output.append(section);
        }
        if (!data.rows.length) output.append(note('此页没有匹配的正文。'));
        history[page + 1] = data.next;
        const previous = button('上一页', () => load(page - 1));
        previous.disabled = page === 0;
        const next = button('下一页', () => load(page + 1));
        next.disabled = !data.more;
        const pager = toolbar(previous, element('span', `第 ${page + 1} 页`), next);
        pager.classList.add('cla-resource-reader-paging');
        output.append(pager);
    }

    const heading = element('h3', item.name.replace(/\.jsonl(?:\.gz)?$/u, ''));
    const search = element('form', null, 'cla-resource-toolbar');
    const query = element('input', null, 'cla-resource-reader-search');
    query.type = 'search';
    query.placeholder = '搜索聊天正文';
    query.setAttribute('aria-label', query.placeholder);
    query.maxLength = 150;
    const submit = element('button', '搜索', 'cla-resource-button');
    submit.type = 'submit';
    search.append(query, submit);
    const reset = () => { history.length = 1; void load(0); };
    search.addEventListener('submit', event => { event.preventDefault(); q = query.value; reset(); });
    const filters = element('details', null, 'cla-resource-chat-tags');
    filters.open = Boolean(tags.includeTags || tags.excludeTags);
    const form = element('form', null, 'cla-resource-chat-tag-fields');
    const tagInput = (label, value, placeholder) => {
        const field = element('label', label);
        const input = element('input', null, 'cla-resource-input');
        input.type = 'text';
        input.maxLength = CHAT_TAG_INPUT_LIMIT;
        input.placeholder = placeholder;
        input.value = value;
        field.append(input);
        form.append(field);
        return input;
    };
    const include = tagInput('只读标签', tags.includeTags, '<content> <choices>');
    const exclude = tagInput('排除标签', tags.excludeTags, '<prewrite> <think>');
    const apply = element('button', '应用标签筛选', 'cla-resource-button');
    apply.type = 'submit';
    form.append(apply);
    form.addEventListener('submit', event => {
        event.preventDefault();
        tags = normalizeChatTags({ includeTags: include.value, excludeTags: exclude.value });
        include.value = tags.includeTags;
        exclude.value = tags.excludeTags;
        details.panel.options.saveChatTags?.(tags);
        reset();
    });
    filters.append(element('summary', '标签筛选'), form,
        note('多个标签用空格或逗号分隔。只读标签留空时保留普通正文，排除规则优先。'));
    const perPage = select('每页消息数', [10, 25, 50].map(count => [count, `每页 ${count} 条`]));
    perPage.addEventListener('change', () => { limit = Number(perPage.value); reset(); });
    const appearance = select('阅读排版', [['regular', '默认字号'], ['large', '大字号'], ['serif', '衬线字体']]);
    appearance.addEventListener('change', () => { reader.dataset.appearance = appearance.value; });
    reader.append(heading, note([initial.character, initial.world && '世界书 · ' + initial.world].filter(Boolean).join(' · ')),
        search, toolbar(selectField(appearance), selectField(perPage)), filters, output);
    target.append(reader);
    render(initial);
}
