import { button, date, element, note, toolbar } from './resource-elements.js';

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

function select(label, options) {
    const control = element('select', null, 'cla-resource-select');
    control.setAttribute('aria-label', label);
    for (const [value, name] of options) {
        const option = element('option', name);
        option.value = value;
        control.append(option);
    }
    return control;
}

export function mountResourceChatReader(details, target, initial) {
    const { item } = initial;
    const reader = element('article', null, 'cla-resource-reader');
    const output = element('div', null, 'cla-resource-reader-pages');
    const history = [{}];
    const visibleText = new Map();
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

    const load = (position, extra) => details.request('/content', item, { ...history[position], q, limit, ...extra }, data => {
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
            display(words, row.text);
            if (row.swipes) {
                const versions = Array.from({ length: Math.min(row.swipes, 100) }, (_, i) => [i, `版本 ${i + 1}`]);
                const version = select(`第 ${index + 1} 条消息的回复版本`, [['-1', `回复版本 · ${row.swipes}`], ...versions]);
                version.addEventListener('change', () => {
                    const selected = version.value;
                    void details.request('/content', item, { ...history[page], q, limit, message: index, swipe: selected }, result => {
                        if (result.rows[index]) display(words, result.rows[index].text);
                    });
                });
                speaker.append(version);
            }
            section.append(speaker, words);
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
    const perPage = select('每页消息数', [10, 25, 50].map(count => [count, `每页 ${count} 条`]));
    perPage.addEventListener('change', () => { limit = Number(perPage.value); reset(); });
    const appearance = select('阅读排版', [['regular', '默认字号'], ['large', '大字号'], ['serif', '衬线字体']]);
    appearance.addEventListener('change', () => { reader.dataset.appearance = appearance.value; });
    reader.append(heading, note([initial.character, initial.world && '世界书 · ' + initial.world].filter(Boolean).join(' · ')),
        search, toolbar(appearance, perPage), output);
    target.append(reader);
    render(initial);
}
