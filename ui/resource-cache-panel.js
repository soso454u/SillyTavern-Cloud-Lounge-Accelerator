import { inspectResourceCaches, clearResourceCacheSelection } from '../modules/resource-cache.js';
import { button, check, element, note, pairs, size, toolbar } from './resource-elements.js';
import { browseCollection } from './resource-files.js';
import { renderResults, scanCleanup } from './resource-operations.js';
import { heading } from './resource-catalog.js';

export function mountCache(panel) {
    const browser = element('div', null, 'cla-resource-cache');
    const server = element('div');
    const inspect = () => panel.run(async (signal, current) => {
        panel.client.checkIdle();
        panel.report('正在读取浏览器缓存元数据…');
        const data = await inspectResourceCaches(panel.options.cacheController, signal);
        if (current()) { renderBrowserCache(panel, browser, data); panel.report('浏览器存储信息已更新'); }
    });
    const cancel = button('取消当前操作', () => {
        if (!panel.work) return;
        panel.cancelWork();
        panel.report('已停止处理。已删除的项目会反映在下次读取中。');
    });
    browser.append(button('读取浏览器缓存', inspect));
    server.append(toolbar(button('一键安全清理预览', () => scanCleanup(panel, { mode: 'safe' }, server, null)),
        button('深度缓存清理预览', () => scanCleanup(panel, { mode: 'deep' }, server, null))));
    const browserSection = element('section', null, 'cla-resource-section');
    const serverSection = element('section', null, 'cla-resource-section');
    browserSection.append(heading('浏览器缓存'), note('HTTP 磁盘缓存由浏览器管理。站点存储估计包含该站点的其他数据。'), browser);
    serverSection.append(heading('服务器缓存'), note('安全清理仅预览失效缩略图。深度清理可选择重建缓存。实际删除前都会显示候选项目。'), server);
    const review = element('details');
    review.append(element('summary', '残留与闲置文件'), note('按所选角色卡或世界书检查重复内容和绑定。未查到绑定的世界书标记为疑似闲置。'),
        toolbar(button('检查角色卡与关联聊天', () => browseCollection(panel, 'characters')), button('检查世界书与引用', () => browseCollection(panel, 'worlds'))));
    const sections = element('div', null, 'cla-resource-cache-grid');
    sections.append(browserSection, serverSection);
    panel.main.append(toolbar(cancel), sections, review);
}

function renderBrowserCache(panel, target, data) {
    const inspect = () => panel.run(async (signal, current) => {
        panel.client.checkIdle();
        const fresh = await inspectResourceCaches(panel.options.cacheController, signal);
        if (current()) renderBrowserCache(panel, target, fresh);
    });
    target.replaceChildren(toolbar(button('刷新浏览器缓存', inspect)),
        pairs([['站点使用量估计', size(data.estimate?.usage)], ['站点配额估计', size(data.estimate?.quota)]]));
    if (!data.supported) { target.append(note('当前环境无法读取 Cache Storage。')); return; }
    if (!data.groups.length) { target.append(note('云月暂无静态资源缓存。')); return; }
    if (data.partial) target.append(note('达到读取上限，显示部分结果。'));
    const rows = element('div', null, 'cla-resource-confirm-list');
    const choices = data.groups.map(group => {
        const label = element('label');
        const control = check(`${group.version} ${group.type}`);
        label.append(control, element('span', `${group.version} · ${group.current ? '当前版本' : group.obsolete ? '失效版本' : '使用中版本'} · ${group.type} · ${group.count} 项 · ${group.sized ? size(group.size) + '（' + group.sized + ' 项有容量）' : '容量未知'}`));
        rows.append(label);
        return { group, control };
    });
    const clear = obsoleteOnly => {
        const groups = obsoleteOnly ? data.groups.filter(group => group.obsolete) : choices.filter(item => item.control.checked).map(item => item.group);
        if (!groups.length) { panel.report('没有符合条件的缓存。'); return; }
        target.querySelector('.cla-resource-confirm')?.remove();
        const box = element('section', null, 'cla-resource-confirm');
        const count = groups.reduce((sum, item) => sum + item.count, 0);
        const known = groups.reduce((sum, item) => sum + item.size, 0);
        box.append(heading('确认清理浏览器缓存'),
            note(`${count} 项 · 已知响应长度 ${size(known)}。仍在使用的静态资源会在后续访问时重新下载。`),
            toolbar(button('确认清理', () => panel.run(async (signal, current) => {
                panel.client.checkIdle();
                const result = await clearResourceCacheSelection(panel.options.cacheController, groups, signal, { obsoleteOnly });
                if (!current()) return;
                const fresh = await inspectResourceCaches(panel.options.cacheController, signal);
                if (!current()) return;
                renderBrowserCache(panel, target, fresh);
                renderResults(panel, result, true, target);
            }, { writing: true })), button('取消', () => box.remove())));
        target.append(box);
    };
    target.append(rows, toolbar(button('清理选中缓存', () => clear(false)), button('清理失效版本', () => clear(true))));
}
