import { entryKey, resourceFileUrl } from '../modules/resource-client.js';
import { button, check, date, element, icon, note, pairs, size, toolbar } from './resource-elements.js';

const FIELDS = {
    description: '角色描述', personality: '性格', scenario: '情景', first_mes: '开场白', mes_example: '对话示例',
    creator_notes: '作者备注', system_prompt: '系统提示词', post_history_instructions: '历史后提示词', creator: '作者', character_version: '角色版本',
};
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
    const link = element('a', '下载备份', 'menu_button cla-resource-download');
    link.href = resourceFileUrl(endpoint, item);
    link.download = item.name;
    return link;
}

function plain(title, content) {
    const node = element('details', null, 'cla-resource-text');
    const summary = element('summary');
    summary.append(icon('chevron'), element('span', title));
    node.append(summary, element('pre', content || '—'));
    return node;
}

function renderEntries(root, entries) {
    for (const entry of entries) {
        const node = plain(entry.name || '未命名条目',
            [entry.primary.length ? '关键词  ' + entry.primary.join('，') : '', entry.secondary.length ? '辅助关键词  ' + entry.secondary.join('，') : '',
                Object.entries(entry.conditions ?? {}).map(([key, value]) => (CONDITIONS[key] ?? key) + ' ' + (typeof value === 'boolean' ? value ? '是' : '否' : value)).join(' · '),
                entry.content].filter(Boolean).join('\n\n'));
        node.classList.add('cla-resource-world-entry');
        node.querySelector('summary').append(element('small', entry.enabled ? '启用' : '禁用', 'cla-resource-badge'));
        node.classList.toggle('is-disabled', !entry.enabled);
        root.append(node);
    }
}

function renderFields(root, summary, fields = Object.keys(FIELDS)) {
    for (const key of fields) if (summary.fields[key] || fields.length < Object.keys(FIELDS).length) root.append(plain(FIELDS[key], summary.fields[key]));
    summary.alternateGreetings.forEach((text, index) => root.append(plain(`备用开场白 ${index + 1}`, text)));
}

function searchBox(label, submit) {
    const form = element('form', null, 'cla-resource-toolbar');
    const input = element('input', null, 'text_pole');
    input.type = 'search';
    input.maxLength = 150;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    const search = element('button', '搜索', 'menu_button');
    search.type = 'submit';
    form.append(input, search);
    form.addEventListener('submit', event => { event.preventDefault(); submit(input.value); });
    return { form, input };
}

export class ResourceDetails {
    constructor(panel, host) {
        this.panel = panel;
        this.host = host;
    }

    bindRow(row, toggle) {
        if (this.panel.work?.writing) return false;
        if (this.toggle === toggle && this.host.isConnected) {
            this.close();
            return false;
        }
        this.toggle?.setAttribute('aria-expanded', 'false');
        this.toggle = toggle;
        this.path = row.dataset.path;
        toggle.setAttribute('aria-expanded', 'true');
        row.after(this.host);
        return true;
    }

    restoreRow(rows) {
        if (!this.path) return;
        const row = [...rows.children].find(child => child.dataset.path === this.path);
        const toggle = row?.querySelector('[aria-controls="cla-resource-inline-detail"]');
        if (!toggle) {
            this.path = this.toggle = this.status = null;
            this.host.replaceChildren();
            this.host.remove();
            return;
        }
        this.toggle = toggle;
        toggle.setAttribute('aria-expanded', 'true');
        row.after(this.host);
    }

    close() {
        if (this.panel.work?.writing) return;
        this.panel.work?.abort();
        this.panel.work = null;
        this.toggle?.setAttribute('aria-expanded', 'false');
        this.path = this.toggle = this.status = null;
        this.host.replaceChildren();
        this.host.remove();
        this.panel.removeConfirmation();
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
        this.panel.removeConfirmation();
        const shell = element('section', null, 'cla-resource-detail');
        const body = element('div', null, 'cla-resource-detail-body');
        this.status = toolbar();
        this.status.classList.add('cla-resource-inline-status');
        this.status.setAttribute('role', 'status');
        const edit = this.panel.editControl(item, this.status);
        const header = toolbar(element('strong', item.name), ...(item.stamp ? [backup(item)] : []), ...(edit ? [edit] : []),
                back ? button('返回关联详情', back) : button('关闭预览', () => {
                    const toggle = this.toggle;
                    this.close();
                    toggle?.focus({ preventScroll: true });
                }));
        header.classList.add('cla-resource-detail-heading');
        shell.append(header, this.status, body);
        this.host.replaceChildren(shell);
        shell.scrollIntoView?.({ block: 'nearest' });
        void this.request('/content', item, {}, data => {
            if (data.type === 'character') this.character(body, data);
            else if (data.type === 'world') this.world(body, data);
            else this.chat(body, data, back);
        });
    }

    image(item) {
        if (this.panel.work?.writing) return;
        this.close();
        const row = [...this.panel.fileRows.children].find(child => child.dataset.path === item.path);
        const toggle = row?.querySelector('.cla-resource-picture');
        if (!row || !toggle || !this.bindRow(row, toggle)) return;
        toggle.setAttribute('aria-controls', 'cla-resource-inline-detail');
        const shell = element('section', null, 'cla-resource-detail');
        const image = element('img');
        image.alt = item.name;
        image.decoding = 'async';
        image.src = resourceFileUrl('image', item);
        const frame = element('div', null, 'cla-resource-image-preview');
        frame.append(image);
        image.addEventListener('error', () => frame.replaceChildren(note('图片无法读取或格式不受浏览器支持，请刷新目录后重试。')), { once: true });
        const header = toolbar(element('strong', item.name), button('关闭预览', () => {
            this.close();
            toggle.focus({ preventScroll: true });
        }));
        header.classList.add('cla-resource-detail-heading');
        shell.append(header, frame, note(size(item.size) + ' · ' + date(item.modified)));
        this.host.replaceChildren(shell);
        shell.scrollIntoView?.({ block: 'nearest' });
    }

    character(target, data) {
        const { item, card } = data;
        const image = element('img', null, 'cla-resource-avatar');
        image.alt = card.name || '角色头像';
        image.loading = 'lazy';
        image.src = resourceFileUrl('avatar', item);
        const hero = element('header', null, 'cla-resource-character-hero');
        const info = element('div');
        info.append(element('h3', card.name || item.name), pairs([['格式', card.spec], ['文件', size(item.size)], ['修改时间', date(item.modified)]]));
        image.addEventListener('error', () => image.replaceWith(icon('characters')), { once: true });
        hero.append(image, info);
        target.append(hero);
        renderFields(target, card);
        const reopen = () => this.open(item);
        for (const reference of data.refs) {
            target.append(toolbar(note(`${reference.source} · ${reference.name}${reference.item ? '' : ' · 文件未知或缺失'}`),
                ...(reference.item ? [button('预览世界书', () => this.open(reference.item, reopen))] : [])));
        }
        for (const group of data.groups) target.append(note(`群组成员 · ${group.name} · ${group.path}`));
        if (card.assets) target.append(note(`卡片声明了 ${card.assets} 项资源。文件归属未知，保留原状。`));
        for (const issue of data.issues) target.append(note(issue));
        if (data.cache) target.append(note(`原生头像缩略图 · ${data.cache.path} · ${size(data.cache.size)}`));
        if (card.embedded) {
            const embedded = element('div');
            const load = page => this.request('/content', item, { page, view: 'embedded' }, ({ book }) => {
                embedded.replaceChildren();
                renderEntries(embedded, book.rows);
                embedded.append(pages(book, load));
            });
            target.append(button(`内嵌世界书 · ${card.embedded.name || '未命名'} · ${card.embedded.count} 项`, () => load(0)), embedded);
        }
        const history = element('div');
        this.history(history, item, reopen, { canRemoveCard: Boolean(item.native?.kind === 'character'), initial: data.history });
        target.append(history, button('检测重复角色卡', () => this.duplicates(item, reopen)));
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
                const row = toolbar(...(readOnly ? [] : [select]), note(
                    `${chat.name || chat.path} · ${chat.name?.endsWith('.gz') ? '压缩' : '普通'} · ${size(chat.size)} · ${date(chat.modified)}${chat.saved ? ' · 角色最近使用' : ''}${chat.world ? ' · 聊天绑定世界书 ' + chat.world : ''}${chat.unknown ? ' · 关系未知' : ''}`),
                    ...(chat.stamp ? [button('预览', () => this.open(chat, back)), backup(chat)] : []));
                list.append(row);
            }
            list.append(pages(data, load));
        };
        const search = searchBox('搜索此角色的聊天文件', value => { q = value; void load(0); });
        const update = () => {
            actions.replaceChildren();
            if (readOnly) return;
            if (selected.size) actions.append(
                button(`删除选中的 ${selected.size} 份聊天`, () => this.panel.confirmFiles([...selected.values()], this.host, back)),
                button('清空聊天选择', () => { selected.clear(); void load(0); update(); }),
            );
            if (canRemoveCard && selected.size) actions.append(button(`删除角色卡及选中的 ${selected.size} 份聊天`, () => {
                this.panel.confirmFiles([item, ...selected.values()], this.host, () => this.close(), { requiredCard: item });
            }));
        };
        const browse = button('浏览关联聊天', () => {
            search.form.hidden = false;
            void load(0);
        });
        search.form.hidden = !initial;
        if (initial) render(initial);
        else if (initial === null) list.append(note('本次未能核实关联聊天，可单独重试。'));
        target.append(element('h3', '关联聊天'), toolbar(browse, ...(canRemoveCard ? [
            button('仅删除角色卡', () => this.panel.confirmFiles([item], this.host, () => this.close(), { requiredCard: item })),
        ] : [])), search.form, list, actions);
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
            status.textContent = done ? matched ? '仍有引用，先在酒馆中解除引用并保存。'
                : unknown ? '存在未知引用，暂不能删除。' : '未发现原生绑定 · 疑似闲置。'
                : `已检查 ${Math.min(page * result.pageSize + result.examined, result.total)} / ${result.total} 个文件。\u0020`;
            refs.replaceChildren(note(`本批引用 ${result.refs.length} 项 · 累计引用 ${matched} 项 · 未知 ${unknown} 项`));
            for (const ref of result.refs) refs.append(note(`${ref.source} · ${ref.name || ref.path}${ref.path ? ' · ' + ref.path : ''}`));
            if (result.hiddenReferences) refs.append(note(`另有 ${result.hiddenReferences} 个设置引用超出本批显示上限。`));
            if (!done) refs.append(button('检查下一批引用', () => load(result.next)));
            else if (!matched && !unknown && item.native) refs.append(button('预览删除世界书', () => this.panel.confirmFiles([item], this.host, () => this.close())));
        });
        target.append(toolbar(button('核查引用', () => load(0)), button('检测重复世界书', () => this.duplicates(item, () => this.open(item)))), refs);
    }

    chat(target, initial, back) {
        const { item } = initial;
        const output = element('div'), history = [{}];
        let q = '', limit = 10, page = 0;
        const load = (position, extra) => this.request('/content', item, { ...history[position], q, limit, ...extra }, data => { page = position; render(data); });
        const { form } = searchBox('搜索聊天正文', value => {
            q = value;
            history.length = 1;
            void load(0);
        });
        const rowsPerPage = element('select', null, 'text_pole');
        rowsPerPage.setAttribute('aria-label', '每页消息数');
        for (const count of [10, 25, 50]) {
            const option = element('option', `每页 ${count} 条`);
            option.value = count;
            rowsPerPage.append(option);
        }
        rowsPerPage.addEventListener('change', () => { limit = Number(rowsPerPage.value); history.length = 1; void load(0); });
        const render = data => {
            output.replaceChildren();
            for (const [index, row] of data.rows.entries()) {
                const section = element('article', null, 'cla-resource-message');
                const label = row.role === 'user' ? '用户' : row.role === 'system' ? '系统' : '角色';
                section.append(element('strong', `${label} · ${row.name || '未命名'}${row.date ? ' · ' + row.date : ''}`), element('pre', row.text));
                if (row.swipes) {
                    const select = element('select', null, 'text_pole');
                    select.setAttribute('aria-label', `消息 ${index + 1} 的回复版本`);
                    const regular = element('option', `当前回复 · ${row.swipes} 个版本`);
                    regular.value = '';
                    select.append(regular);
                    for (let variant = 0; variant < Math.min(row.swipes, 100); variant++) {
                        const option = element('option', `版本 ${variant + 1}`);
                        option.value = variant;
                        select.append(option);
                    }
                    select.addEventListener('change', () => {
                        const value = select.value;
                        void this.request('/content', item, { ...history[page], q, limit, message: index, swipe: value === '' ? -1 : value }, result => {
                            section.querySelector('pre').textContent = result.rows[index]?.text ?? '';
                        });
                    });
                    section.append(select);
                }
                output.append(section);
            }
            if (!data.rows.length) output.append(note('此页没有匹配的消息。'));
            history[page + 1] = data.next;
            const previous = button('上一页', () => load(page - 1));
            previous.disabled = page === 0;
            const next = button('下一页', () => load(page + 1));
            next.disabled = !data.more;
            output.append(toolbar(previous, element('span', `第 ${page + 1} 页`), next));
        };
        target.append(note([initial.character, size(item.size), date(item.modified), initial.world && '聊天绑定世界书 ' + initial.world].filter(Boolean).join(' · ')),
            form, toolbar(rowsPerPage, ...(item.native || item.risk === 'archived-chat' ? [
                button('预览删除此聊天', () => this.panel.confirmFiles([item], this.host, back ?? (() => this.close()))),
            ] : [])), output);
        render(initial);
    }

    duplicates(item, back) {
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
        void load(0);
    }
}
