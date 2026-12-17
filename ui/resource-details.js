import { hideInspector, selectable, updateFileSelection } from './resource-selection.js';
import { confirmFiles, copyPath, editControl } from './resource-operations.js';
import { entryKey, resourceFileUrl } from '../modules/resource-client.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { mountResourceChatReader } from './resource-chat-reader.js';
import { button, check, date, element, icon, iconButton, note, pairs, select, selectField, size, toolbar } from './resource-elements.js';

const FIELDS = {
    description: '角色描述', personality: '性格', scenario: '情景', first_mes: '开场白', mes_example: '对话示例',
    creator_notes: '作者备注', system_prompt: '系统提示词', post_history_instructions: '历史后提示词', creator: '作者', character_version: '角色版本',
};
const PROFILE_FIELDS = Object.keys(FIELDS).filter(key => key !== 'creator' && key !== 'character_version');
const CONDITIONS = {
    constant: '常驻', vectorized: '向量匹配', selective: '辅助词筛选', selectiveLogic: '辅助词逻辑', caseSensitive: '区分大小写',
    matchWholeWords: '全词匹配', useGroupScoring: '群组评分', probability: '概率', useProbability: '启用概率',
    position: '插入位置', depth: '插入深度', order: '顺序', scanDepth: '扫描深度', group: '群组',
    sticky: '黏性', cooldown: '冷却', delay: '延迟', excludeRecursion: '排除递归', preventRecursion: '阻止递归',
};
const VERDICT = {
    exact: '内容完全重复', avatar: '角色设定一致 · 头像数据不同', settings: '角色设定一致 · 绑定或元数据不同',
    'same-name': '同名不同内容', revision: '不同版本 · 请人工核对', different: '内容不同', unknown: '未知 · 无法核实内容',
};

function pages(data, load) {
    const count = Math.max(1, Math.ceil(data.total / data.pageSize));
    const previous = button('上一页', () => load(data.page - 1));
    const next = button('下一页', () => load(data.page + 1));
    previous.disabled = data.page === 0;
    next.disabled = data.page + 1 >= count;
    return toolbar(previous, element('span', `${data.page + 1} / ${count}`), next);
}

function backup(item, endpoint = 'download') {
    const link = element('a', '下载备份', 'cla-resource-button cla-resource-download');
    link.href = resourceFileUrl(endpoint, item);
    link.download = item.name;
    return link;
}

const foldContents = new WeakMap();

function plain(title, content) {
    const node = element('details', null, 'cla-resource-text');
    const summary = element('summary');
    summary.append(icon('chevron'), element('span', title));
    node.append(summary);
    foldContents.set(node, { title, content });
    return node;
}

function syncFold(node) {
    const field = foldContents.get(node);
    if (!field) return;
    if (!node.open) {
        while (node.lastElementChild !== node.firstElementChild) node.lastElementChild.remove();
        return;
    }
    if (node.childElementCount > 1) return;
    const content = typeof field.content === 'function' ? field.content() : field.content;
    node.append(element('pre', content || '—'));
    if (content) {
        const copy = element('button', '复制内容', 'cla-resource-button cla-resource-field-copy');
        copy.type = 'button';
        copy.setAttribute('aria-label', '复制' + field.title);
        node.append(copy);
    }
}

function renderEntries(root, entries) {
    for (const entry of entries) {
        const node = plain(entry.name || '未命名条目',
            () => [entry.primary.length ? '关键词  ' + entry.primary.join('，') : '', entry.secondary.length ? '辅助关键词  ' + entry.secondary.join('，') : '',
                Object.entries(entry.conditions ?? {}).map(([key, value]) => (CONDITIONS[key] ?? key) + ' ' + (typeof value === 'boolean' ? value ? '是' : '否' : value)).join(' · '),
                entry.content].filter(Boolean).join('\n\n'));
        node.classList.add('cla-resource-world-entry');
        node.querySelector('summary').append(element('small', entry.enabled ? '启用' : '禁用', 'cla-resource-badge'));
        node.classList.toggle('is-disabled', !entry.enabled);
        root.append(node);
    }
}

function renderFields(root, summary, fields = PROFILE_FIELDS) {
    const greetings = [];
    for (const key of fields) {
        const label = FIELDS[key];
        const hasAlternates = key === 'first_mes' && summary.alternateGreetings.length > 0;
        if (!label || fields === PROFILE_FIELDS && !summary.fields[key] && !hasAlternates) continue;
        const field = plain(label, summary.fields[key]);
        root.append(field);
        if (key === 'first_mes') {
            greetings.push([label, field]);
            for (const [index, text] of summary.alternateGreetings.entries()) {
                const title = `备用开场白 ${index + 1}`;
                const alternate = plain(title, text);
                root.append(alternate);
                greetings.push([title, alternate]);
            }
        }
    }
    if (!fields.includes('first_mes')) {
        for (const [index, text] of summary.alternateGreetings.entries()) {
            root.append(plain(`备用开场白 ${index + 1}`, text));
        }
    }
    return greetings;
}

function searchBox(label, submit) {
    const form = element('form', null, 'cla-resource-toolbar');
    const input = element('input', null, 'cla-resource-input');
    input.type = 'search';
    input.maxLength = 150;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    const search = element('button', '搜索', 'cla-resource-button');
    search.type = 'submit';
    form.append(input, search);
    form.addEventListener('submit', event => { event.preventDefault(); submit(input.value); });
    return { form, input };
}

export class ResourceDetails {
    constructor(panel, host) {
        this.panel = panel;
        this.host = host;
        this.events = new AbortController();
        host.addEventListener('toggle', event => syncFold(event.target), { capture: true, signal: this.events.signal });
        host.addEventListener('click', event => {
            const copy = event.target.closest?.('.cla-resource-field-copy');
            if (!copy) return;
            void copyDiagnosticText(copy.previousElementSibling.textContent).then(
                () => { if (copy.isConnected) copy.textContent = '已复制'; },
                () => { if (copy.isConnected) copy.textContent = '复制失败'; },
            );
        }, { signal: this.events.signal });
    }

    releaseImage() {
        if (!this.previewImage) return;
        this.previewImage.onerror = null;
        this.previewImage.removeAttribute('src');
        this.previewImage = null;
    }

    destroy() {
        this.events.abort();
        this.releaseImage();
        this.item = this.status = null;
        this.host.replaceChildren();
    }

    renderEmpty() {
        this.host.replaceChildren(element('h3', '资源详情', 'cla-resource-inspector-title'));
        const empty = element('div', null, 'cla-resource-inspector-empty');
        empty.append(icon('file'), element('strong', '选择一项资源'), note('在这里查看预览和文件操作'));
        this.host.append(empty);
    }

    select(item) {
        if (this.panel.work?.writing) return;
        this.item = item;
        hideInspector(this.panel, false);
        this.panel.fileWorkspace.classList.add('has-selection');
        updateFileSelection(this.panel);
        this.open(item);
    }

    restoreSelection(items) {
        if (!this.item) return;
        const item = items.find(entry => entryKey(entry) === entryKey(this.item));
        if (!item) this.close();
        else if (item.stamp !== this.item.stamp) this.select(item);
    }

    close() {
        if (this.panel.work?.writing) return;
        this.panel.cancelWork();
        this.releaseImage();
        this.item = this.status = null;
        this.panel.fileWorkspace.classList.remove('has-selection', 'focus-inspector');
        updateFileSelection(this.panel);
        this.panel.removeConfirmation();
        this.renderEmpty();
    }

    focusMode(active) {
        this.panel.fileWorkspace.classList.toggle('focus-inspector', active);
    }

    request(endpoint, item, query, render) {
        const submit = () => this.request(endpoint, item, query, render);
        return this.panel.run(async (signal, current) => {
            this.setStatus('正在读取所选数据…');
            this.panel.client.checkIdle();
            const data = await this.panel.client.request(endpoint, { query: { path: item.path, stamp: item.stamp, ...query }, signal });
            if (!current()) return;
            render(data);
            this.setStatus('');
        }, { replace: true, onError: error => this.setStatus(error.message || '读取失败', submit) });
    }

    setStatus(message, retry) {
        if (!this.status) return;
        this.status.replaceChildren(element('span', message));
        this.status.hidden = !message;
        if (retry) this.status.append(button('重试', retry));
    }

    open(item, back) {
        if (this.panel.work?.writing) return;
        this.panel.cancelWork();
        this.releaseImage();
        this.panel.removeConfirmation();
        const workspace = this.panel.fileWorkspace;
        const image = item.root === 'user' && item.category === 'images' && /\.(?:png|jpe?g|webp|gif|bmp|avif|apng)$/iu.test(item.name);
        const character = item.category === 'characters' && item.name.endsWith('.png');
        const isChat = item.category === 'chats' && /\.jsonl(?:\.gz)?$/u.test(item.name);
        const supported = this.panel.relations && item.root === 'user' && (character || isChat || item.category === 'worlds' && item.name.endsWith('.json'));
        const shell = element('section', null, 'cla-resource-detail');
        const body = element('div', null, 'cla-resource-detail-body');
        this.status = toolbar();
        this.status.classList.add('cla-resource-inline-status');
        this.status.setAttribute('role', 'status');
        this.status.hidden = true;

        const title = element('strong', isChat ? '聊天记录' : '资源详情');
        const dismiss = () => {
            const path = this.item?.path;
            this.close();
            hideInspector(this.panel, true);
            const row = [...this.panel.fileRows.children].find(child => child.dataset.path === path);
            row?.querySelector('.cla-resource-file-name')?.focus({ preventScroll: true });
        };
        const toggleFocus = () => {
            const expanded = !workspace.classList.contains('focus-inspector');
            this.focusMode(expanded);
            updateFocusLabel();
        };
        const expand = isChat ? button('专注阅读', toggleFocus) : iconButton('展开详情', 'expand', toggleFocus);
        const updateFocusLabel = () => {
            const expanded = workspace.classList.contains('focus-inspector');
            expand.setAttribute('aria-pressed', String(expanded));
            if (isChat) expand.textContent = expanded ? '返回分栏' : '专注阅读';
        };
        updateFocusLabel();
        const header = toolbar(...(back ? [iconButton('返回关联详情', 'back', () => { this.focusMode(false); back(); })] : []),
            title, expand, iconButton('关闭预览', 'close', dismiss));
        header.classList.add('cla-resource-detail-heading');

        const edit = editControl(this.panel, item, this.status);
        const copy = iconButton('复制路径', 'copy', () => copyPath(this.panel, item));
        const actions = toolbar(...(edit ? [edit] : []), copy, ...(supported ? [backup(item)] : []));
        actions.classList.add('cla-resource-detail-actions');
        if (selectable(this.panel, item)) {
            const remove = iconButton(character ? '删除角色卡' : '删除文件', 'trash',
                () => confirmFiles(this.panel, [item], this.host, back, { feedback: this.status }));
            remove.classList.add('cla-resource-danger');
            actions.append(remove);
        }
        shell.append(header, actions, this.status, body);
        this.host.replaceChildren(shell);
        this.host.scrollTop = 0;

        if (image || !supported) {
            body.append(element('h3', item.name, 'cla-resource-detail-name'));
            if (image) body.append(this.image(item));
            body.append(pairs([['大小', size(item.size)], ['修改时间', date(item.modified)], ['路径', item.path]]));
            if (item.protection) body.append(note(item.protection));
            return;
        }
        const chatTags = isChat ? this.panel.options.getChatTags?.() : undefined;
        void this.request('/content', item, chatTags ?? {}, data => {
            if (data.type === 'character') this.character(body, data);
            else if (data.type === 'world') this.world(body, data);
            else mountResourceChatReader(this, body, data, chatTags);
        });
    }

    image(item) {
        const frame = element('div', null, 'cla-resource-image-preview');
        const load = () => {
            this.releaseImage();
            const image = this.previewImage = element('img');
            image.alt = item.name;
            image.decoding = 'async';
            frame.replaceChildren(image);
            image.onerror = () => {
                this.releaseImage();
                frame.replaceChildren(note('图片无法读取。请刷新目录并检查服务端插件是否已更新。'), button('重试', load));
            };
            image.src = resourceFileUrl('image', item);
        };
        load();
        return frame;
    }

    character(target, data) {
        const { item, card } = data;
        const image = this.previewImage = element('img', null, 'cla-resource-avatar');
        image.alt = card.name || '角色头像';
        image.decoding = 'async';
        const hero = element('header', null, 'cla-resource-character-hero');
        const info = element('div');
        const author = card.fields.creator;
        const version = card.fields.character_version;
        const format = card.spec.replace(/^chara_card_v([23])$/u, 'V$1');
        info.append(element('h3', card.name || item.name), pairs([
            ['格式', `PNG · ${format}`], ['大小', size(item.size)], ['修改时间', date(item.modified)],
            ...(author ? [['作者', author]] : []), ...(version ? [['版本', version]] : []),
        ]));
        image.onerror = () => {
            const fallback = this.panel.options.scriptApi?.getThumbnailUrl?.('avatar', item.name);
            if (fallback && image.getAttribute('src') !== fallback) image.src = fallback;
            else {
                this.releaseImage();
                image.replaceWith(icon('characters'));
            }
        };
        image.src = resourceFileUrl('avatar', item);
        hero.append(image, info);
        const jump = select('跳转角色详情', [['', '跳转到…']]);
        target.append(hero, selectField(jump));
        const profile = element('section', null, 'cla-resource-detail-group');
        profile.append(element('h4', '角色设定'));
        const anchors = renderFields(profile, card);
        const firstField = profile.querySelector('details');
        if (firstField) {
            firstField.open = true;
            syncFold(firstField);
        }
        target.append(profile);
        const reopen = () => this.open(item);
        if (card.embedded) {
            const embedded = element('div', null, 'cla-resource-detail-group');
            embedded.append(element('h4', '内嵌世界书'));
            const entries = element('div');
            const load = page => this.request('/content', item, { page, view: 'embedded' }, ({ book }) => {
                entries.replaceChildren();
                renderEntries(entries, book.rows);
                entries.append(pages(book, load));
            });
            embedded.append(button(`阅读 ${card.embedded.name || '未命名世界书'} · ${card.embedded.count} 项`, () => load(0)), entries);
            target.append(embedded);
            anchors.push(['内嵌世界书', embedded]);
        }

        const worlds = element('section', null, 'cla-resource-detail-group');
        worlds.append(element('h4', '关联世界书'));
        if (!data.refs.length) worlds.append(note('没有已确认的外部世界书'));
        for (const reference of data.refs) {
            const row = element('div', null, 'cla-resource-relation');
            row.append(element('strong', reference.name), note(reference.source + (reference.item ? '' : ' · 文件未知或缺失')));
            if (reference.item) row.append(button('预览世界书', () => this.open(reference.item, reopen)));
            worlds.append(row);
        }
        for (const issue of data.issues) worlds.append(note(issue));
        anchors.push(['关联世界书', worlds]);
        target.append(worlds);

        const history = element('section', null, 'cla-resource-detail-group');
        this.history(history, item, reopen, { canRemoveCard: item.native?.kind === 'character', initial: data.history });
        anchors.push(['关联聊天', history]);
        target.append(history);
        const management = element('section', null, 'cla-resource-detail-group');
        management.append(element('h4', '角色文件'), button('检测重复角色卡', () => this.duplicates(item, reopen)));
        for (const group of data.groups) management.append(note(`群组成员 · ${group.name} · ${group.path}`));
        if (card.assets) management.append(note(`卡片声明了 ${card.assets} 项资源，归属未知。`));
        if (data.cache) management.append(note(`原生头像缩略图 · ${data.cache.path} · ${size(data.cache.size)}`));
        target.append(management);
        for (const [label] of anchors) jump.append(element('option', label));
        jump.addEventListener('change', () => {
            const field = anchors[jump.selectedIndex - 1]?.[1];
            jump.selectedIndex = 0;
            if (!field) return;
            if (field.tagName === 'DETAILS') {
                field.open = true;
                syncFold(field);
            }
            field.scrollIntoView({ block: 'start' });
            const focus = field.querySelector('summary, button');
            focus?.focus({ preventScroll: true });
        });
    }

    history(target, item, back, { canRemoveCard = false, readOnly = false, initial } = {}) {
        const list = element('div'), actions = toolbar();
        const selected = new Map();
        let q = '';
        const load = page => this.request('/related-chats', item, { page, q }, render);
        const render = data => {
            list.replaceChildren(note(`本次匹配 ${data.total} 份聊天${data.unknown ? ` · ${data.unknown} 项关系未知` : ''}`));
            for (const chat of data.rows) {
                const selectable = !readOnly && !chat.unknown && (chat.native?.kind === 'chat' || chat.risk === 'archived-chat');
                const select = check('选择聊天 ' + chat.name, selected.has(entryKey(chat)));
                select.disabled = !selectable;
                select.addEventListener('change', () => {
                    if (!select.checked) selected.delete(entryKey(chat));
                    else if (selected.size < 199) selected.set(entryKey(chat), chat);
                    else select.checked = false;
                    update();
                });
                const row = element('div', null, 'cla-resource-relation');
                row.append(toolbar(...(readOnly ? [] : [select]), element('strong', chat.name || chat.path)), note(
                    `${size(chat.size)} · ${date(chat.modified)}${chat.saved ? ' · 最近使用' : ''}${chat.world ? ' · 世界书 ' + chat.world : ''}${chat.unknown ? ' · 关系未知' : ''}`));
                if (chat.stamp) {
                    const edit = editControl(this.panel, chat, this.status);
                    row.append(toolbar(button('阅读聊天', () => {
                        this.focusMode(true);
                        this.open(chat, back);
                    }), ...(edit ? [edit] : []), backup(chat)));
                }
                list.append(row);
            }
            list.append(pages(data, load));
        };
        const search = searchBox('搜索此角色的聊天文件', value => { q = value; void load(0); });
        const update = () => {
            actions.replaceChildren();
            if (readOnly) return;
            if (selected.size) actions.append(
                button(`删除选中的 ${selected.size} 份聊天`, () => confirmFiles(this.panel, [...selected.values()], this.host, back)),
                button('清空聊天选择', () => { selected.clear(); void load(0); update(); }),
            );
            if (canRemoveCard && selected.size) actions.append(button(`删除角色卡及选中的 ${selected.size} 份聊天`, () => {
                confirmFiles(this.panel, [item, ...selected.values()], this.host, () => this.close(), { requiredCard: item });
            }));
        };
        const browse = button('浏览关联聊天', () => {
            search.form.hidden = false;
            void load(0);
        });
        search.form.hidden = !initial;
        if (initial) render(initial);
        else if (initial === null) list.append(note('本次未能核实关联聊天，可单独重试。'));
        target.append(element('h4', '关联聊天'));
        if (!initial) target.append(browse);
        target.append(search.form, list, actions);
        update();
    }

    world(target, data) {
        const { item, name, book } = data;
        const entries = element('div'), refs = element('div'), status = note('');
        const render = result => {
            entries.replaceChildren(note(`${result.total} 个条目 · ${result.enabled} 个条目已启用`));
            renderEntries(entries, result.rows);
            entries.append(pages(result, page => this.request('/content', item, { page }, response => render(response.book))));
        };
        target.append(pairs([['世界书', name], ['文件', size(item.size)], ['修改时间', date(item.modified)],
            ['全局启用', data.global == null ? '未知' : data.global ? '已启用' : '未启用']]), entries, status);
        render(book);
        let matched = 0, unknown = 0, expectedTotal;
        const load = page => this.request('/world-references', item, { page }, result => {
            if (!page) { matched = 0; unknown = 0; expectedTotal = result.total; }
            matched += result.refs.length + (result.hiddenReferences || 0);
            unknown += result.unknown + Number(expectedTotal !== result.total);
            const done = result.next === null;
            status.textContent = done ? matched ? '仍有引用。手动删除后，这些引用会失效。'
                : unknown ? '部分引用无法核实。可在删除预览中确认所选文件。' : '未发现原生绑定 · 疑似闲置。'
                : `已检查 ${Math.min(page * result.pageSize + result.examined, result.total)} / ${result.total} 个文件。\u0020`;
            refs.replaceChildren(note(`本批引用 ${result.refs.length} 项 · 累计引用 ${matched} 项 · 未知 ${unknown} 项`));
            for (const ref of result.refs) refs.append(note(`${ref.source} · ${ref.name || ref.path}${ref.path ? ' · ' + ref.path : ''}`));
            if (result.hiddenReferences) refs.append(note(`另有 ${result.hiddenReferences} 个设置引用超出本批显示上限。`));
            if (!done) refs.append(button('检查下一批引用', () => load(result.next)));
            else if (item.native) refs.append(button('预览删除世界书', () => confirmFiles(this.panel, [item], this.host, () => this.close())));
        });
        target.append(toolbar(button('核查引用', () => load(0)), button('检测重复世界书', () => this.duplicates(item, () => this.open(item)))), refs);
    }

    duplicates(item, back) {
        this.releaseImage();
        const results = element('div'), comparison = element('div');
        let q = '';
        const load = page => this.request('/compare', item, { page, q }, data => {
            results.replaceChildren(note(`匹配 ${data.total} 份候选文件，每页按实际内容比较。`));
            for (const row of data.rows) {
                results.append(toolbar(note(`${row.name || row.item.path} · ${VERDICT[row.verdict]}`),
                    ...(row.item.stamp && row.verdict !== 'unknown' ? [button('并排查看', () => compare(row.item, 0))] : [])));
            }
            results.append(pages(data, load));
        });
        const compare = (other, page, embeddedPage = 0) => this.request('/compare', item, { other: other.path, otherStamp: other.stamp, page, embeddedPage }, data => {
            comparison.replaceChildren(element('h3', VERDICT[data.verdict]));
            if (data.type === 'character') comparison.append(note(`头像数据${data.imageEqual ? '一致' : '不同'} · 内嵌世界书${data.embeddedEqual ? '一致' : '不同'} · 外部世界书绑定${data.bindingsEqual == null ? '未知' : data.bindingsEqual ? '一致' : '不同'}`));
            const columns = element('div', null, 'cla-resource-compare');
            for (const side of [data.first, data.second]) {
                const column = element('section');
                column.append(element('strong', side.card?.name || side.name),
                    note(`${side.item.name} · ${size(side.item.size)}`), backup(side.item));
                if (side.card) {
                    column.append(note(`角色绑定世界书 · ${side.world || '无'}`), note(`角色附加世界书 · ${side.extraBooks.join('、') || '无已确认引用'}`),
                        note(`内嵌世界书 · ${side.card.embedded ? (side.card.embedded.name || '未命名') + ' · ' + side.card.embedded.count + ' 项' : '无'}`));
                    renderFields(column, side.card, data.changes);
                    if (side.embedded?.total) {
                        column.append(element('h4', '内嵌世界书条目'));
                        renderEntries(column, side.embedded.rows);
                        column.append(pages(side.embedded, next => compare(other, page, next)));
                    }
                    column.append(button('查看角色设定及所有世界书关联', () => this.open(side.item, () => this.duplicates(item, back))));
                    const history = element('div');
                    this.history(history, side.item, () => this.duplicates(item, back), { readOnly: true });
                    column.append(history);
                } else {
                    column.append(note(`${side.count} 个条目 · ${data.configChanged ? '世界书配置不同' : '世界书配置一致'}`));
                    renderEntries(column, side.book);
                }
                columns.append(column);
            }
            comparison.append(columns);
            if (data.type === 'world' && data.total) comparison.append(pages(data, next => compare(other, next)));
        });
        const search = searchBox('按文件名筛选候选', value => { q = value; comparison.replaceChildren(); void load(0); });
        this.status = toolbar();
        this.status.setAttribute('role', 'status');
        this.host.replaceChildren(toolbar(button('返回详情', back), element('strong', `重复检测 · ${item.name}`)), this.status, search.form, results, comparison);
        this.host.scrollTop = 0;
        void load(0);
    }
}
