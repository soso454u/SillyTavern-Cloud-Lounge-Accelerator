import { backupUrl, entryKey } from '../modules/resource-client.js';
import { button, check, element, note, number, size, toolbar } from './resource-elements.js';
import { prepareNativeDelete, prepareNativeEdit } from '../modules/resource-native.js';
import { copyDiagnosticText } from '../utils/copy-diagnostic-text.js';
import { captureAnchor } from './resource-scroll.js';
import { heading } from './resource-catalog.js';

const RISKS = { safe: '可安全清理', rebuild: '可重建缓存', backup: '用户数据 · 历史备份',
    'user-image': '用户数据 · 上传图片', 'archived-chat': '用户数据 · 压缩聊天', native: '用户数据 · 可管理', vector: '可重建向量索引', user: '用户数据', protected: '受保护', unknown: '未知用途 · 只读' };

export function editControl(panel, item, feedback) {
    if (!panel.relations || item.root !== 'user' || !(item.edit || item.native)) return null;
    const action = item.edit ?? item.native;
    const label = { preset: '打开酒馆预设', character: '打开酒馆角色卡', chat: '打开酒馆聊天', 'group-chat': '打开酒馆聊天' }[action.kind] ?? '在酒馆编辑';
    return button(label, () => panel.run(async (signal, current) => {
        if (feedback) { feedback.hidden = false; feedback.textContent = '正在打开酒馆编辑界面…'; }
        const perform = await prepareNativeEdit(action, {
            scriptApi: panel.options.scriptApi, checkIdle: () => panel.client.checkIdle(),
        });
        signal.throwIfAborted();
        await panel.setCompact(true);
        signal.throwIfAborted();
        try {
            await perform();
            if (current()) panel.close();
        } catch (error) {
            if (current()) await panel.setCompact(false);
            throw error;
        }
    }, { replace: true, onError: error => {
        if (feedback) { feedback.hidden = false; feedback.textContent = error.message || '编辑入口暂不可用'; }
    } }));
}

export function copyPath(panel, item) {
    const tab = panel.tabController;
    const report = text => { if (!tab.signal.aborted) panel.report(text); };
    return copyDiagnosticText(`${panel.rootName(item.root)}/${item.path}`).then(() => report('相对路径已复制'), error => report(error.message));
}

export function confirmFiles(panel, entries, target, refresh, options) {
    const feedback = options?.feedback ?? (target === panel.details?.host ? panel.details.status : null);
    return panel.run(async (signal, current) => {
        if (feedback) { feedback.hidden = false; feedback.textContent = '正在核对文件和删除范围…'; }
        panel.client.checkIdle();
        const usesWorldChoices = entries.some(item => ['character', 'world'].includes(item.native?.kind));
        const updateBackend = '请更新服务端插件并重启酒馆，再使用新版删除确认框';
        if (usesWorldChoices && !panel.worldDeleteChoices) throw new Error(updateBackend);
        const data = await panel.client.request('/preview', {
            body: { entries: entries.map(({ root, path, stamp }) => ({ root, path, stamp })), includeLinkedWorlds: true, worldDeleteChoices: true }, signal,
        });
        if (!current()) return;
        if (usesWorldChoices && data.worldDeleteChoices !== true) {
            if (data.plan) panel.cancelPlan(data.plan);
            throw new Error(updateBackend);
        }
        if (feedback) feedback.hidden = true;
        showServerConfirmation(panel, data, target, refresh, true, options);
    }, { replace: true, onError: error => {
        if (feedback) { feedback.hidden = false; feedback.textContent = error.message || '无法预览删除'; }
    } });
}

export function scanCleanup(panel, options, target, refresh) {
    return panel.run(async (signal, current) => {
        panel.client.checkIdle();
        await panel.getAccess(signal);
        panel.report('正在扫描可清理缓存…');
        const response = await panel.client.scan(options, signal, progress => {
            if (current()) panel.report(`已检查 ${number(progress.visited)} 项${progress.partial ? ' · 部分结果' : ''}`);
        });
        if (current()) {
            showServerConfirmation(panel, response, target, refresh, false);
            if (!response.plan && response.progress.partial) panel.report('本批扫描未发现可清理文件，结果为部分扫描。');
        }
    });
}

function showServerConfirmation(panel, data, target, refresh, manual, { requiredCard } = {}) {
    if (!data.plan || !data.entries.length) {
        panel.report('本次扫描未发现符合条件的文件。');
        return;
    }
    panel.removeConfirmation();
    panel.pendingPlan = data.plan;
    const box = element('section', null, 'cla-resource-confirm');
    const title = heading('确认删除所选文件');
    const totals = note('');
    const selected = new Map();
    const caches = new Map();
    const embedded = new Map();
    const verifyVector = check('确认清理后需要重建向量索引');
    const vectorLabel = element('label', ' 我确认需要重建所选向量索引，期间相关检索可能不可用');
    vectorLabel.prepend(verifyVector);
    const feedback = note('');
    feedback.setAttribute('role', 'alert');
    feedback.hidden = true;
    const list = element('div', null, 'cla-resource-confirm-list');
    for (const [index, item] of data.entries.entries()) {
        const labelText = item.linkedCards ? '同时删除主绑定世界书' : item.worldReferences === 'unknown' ? '仍要删除' : '删除';
        const control = check(`${labelText} ${item.name}`, !item.linkedCards && !['unknown', 'referenced'].includes(item.worldReferences));
        control.disabled = item.worldReferences === 'referenced' || Boolean(requiredCard && entryKey(item) === entryKey(requiredCard));
        const label = element('label');
        const prefix = labelText !== '删除' ? labelText + ' · ' : item.displayName ? item.displayName + ' · ' : '';
        label.append(control, element('span', `${prefix}${panel.rootName(item.root)}/${item.path} · ${size(item.size)} · ${RISKS[item.risk]}`));
        const row = element('div', null, 'cla-resource-confirm-row');
        row.append(label);
        if (item.impact) row.append(note(item.impact));
        if (item.embeddedWorld) {
            const discard = check(`随卡删除 ${item.name} 的内嵌世界书`);
            const option = element('label', ` 随卡删除内嵌世界书 · ${item.embeddedWorld.count} 条`);
            option.prepend(discard);
            row.append(option, note('默认在世界书目录另存一份内嵌世界书。'));
            embedded.set(entryKey(item), discard);
        }
        if (item.cache) {
            const cacheControl = check(`同时清理 ${item.name} 的失效头像缩略图`);
            const cacheLabel = element('label', ` 同时清理失效头像缩略图 · ${size(item.cache.size)}`);
            cacheLabel.prepend(cacheControl);
            row.append(cacheLabel);
            caches.set(entryKey(item), { cache: item.cache, control: cacheControl });
            cacheControl.addEventListener('change', update);
        }
        if (manual) {
            const link = element('a', '下载备份', 'cla-resource-button cla-resource-download');
            link.href = backupUrl(data.plan, index);
            link.download = item.name;
            row.append(link);
        }
        list.append(row);
        selected.set(entryKey(item), { item, control });
        control.addEventListener('change', update);
    }
    const files = () => [...selected.values()]
        .filter(({ item, control }) => control.checked && (!item.linkedCards || !control.disabled))
        .map(({ item }) => item);
    const deleteButton = button('确认删除', () => panel.run(async (signal, current) => {
        feedback.hidden = true;
        panel.client.checkIdle();
        deleteButton.disabled = true;
        try {
            const entries = files();
            const prepareNative = (action, context) => prepareNativeDelete(action, {
                ...context, scriptApi: panel.options.scriptApi, checkIdle: () => panel.client.checkIdle(),
                getRequestHeaders: panel.options.getRequestHeaders,
            });
            // Check the card can be removed before deleting any selected history.
            if (requiredCard && entries.length > 1) await prepareNative(requiredCard.native);
            signal.throwIfAborted();
            const linkedCacheKeys = new Set(entries.map(entryKey).filter(key => caches.get(key)?.control.checked));
            const discardEmbeddedKeys = new Set(entries.map(entryKey).filter(key => embedded.get(key)?.checked));
            if (panel.overview) panel.overview.stale = true;
            const result = await panel.client.deleteItems(data.plan, entries, {
                confirmUserData: true, confirmVectors: verifyVector.checked, linkedCacheKeys, discardEmbeddedKeys, signal, prepareNative,
                checkDirect: item => {
                    if (item.risk === 'archived-chat' && item.name.slice(0, -9) === panel.options.getChatId?.()) {
                        throw new Error('请先切换当前聊天');
                    }
                },
            });
            if (!current()) return;
            panel.pendingPlan = null;
            box.remove();
            if (panel.overview && result.removed?.length) {
                const removed = new Set(result.removed);
                panel.overview.files = panel.overview.files.filter(item => !removed.has(entryKey(item)));
            }
            if (panel.fileWorkspace) panel.fileWorkspace.inert = false;
            if (manual) panel.selection.clear();
            if (panel.tab === 'files') {
                panel.pendingAnchor = captureAnchor(panel);
                const tab = panel.tabController;
                panel.finishWork(signal);
                await panel.reloadFiles({ keepDetails: Boolean(refresh) });
                if (refresh && panel.tabController === tab) await refresh();
                if (panel.tabController === tab) panel.fileActions.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
                if (panel.tabController !== tab || !panel.dialog) return;
            }
            if (panel.tabController && !signal.aborted) renderResults(panel, result, false);
        } finally { if (box.isConnected) update(); }
    }, { writing: true, onError: error => { feedback.hidden = false; feedback.textContent = error.message; } }));
    function update() {
        for (const { item, control } of selected.values()) {
            if (item.linkedCards) {
                control.disabled = !item.linkedCards.some(key => selected.get(key)?.control.checked);
                if (control.disabled) control.checked = false;
            }
        }
        const entries = files();
        const counted = [...entries];
        const chosen = new Set(entries.map(entryKey));
        for (const [key, control] of embedded) {
            control.disabled = !chosen.has(key);
            if (control.disabled) control.checked = false;
        }
        for (const [key, { cache, control }] of caches) {
            control.disabled = !chosen.has(key);
            if (control.checked && !control.disabled) counted.push(cache);
        }
        const vectors = entries.some(item => item.risk === 'vector');
        vectorLabel.hidden = !vectors;
        deleteButton.disabled = !entries.length || vectors && !verifyVector.checked;
        const allocated = counted.every(item => item.allocated != null) ? counted.reduce((sum, item) => sum + item.allocated, 0) : null;
        totals.textContent = `选中 ${counted.length} 项 · 逻辑大小 ${size(counted.reduce((sum, item) => sum + item.size, 0))} · 分配块 ${size(allocated)}`;
    }
    verifyVector.addEventListener('change', update);
    const origin = document.activeElement;
    const cancel = button('取消', () => {
        if (panel.work?.writing) return;
        panel.removeConfirmation();
        if (origin?.isConnected) origin.focus({ preventScroll: true });
        panel.report('已取消删除');
    });
    deleteButton.classList.add('cla-resource-danger');
    box.append(title, note(manual && data.entries.some(item => item.native || ['backup', 'user-image', 'archived-chat'].includes(item.risk))
        ? '勾选的用户数据将永久删除，可先下载备份。'
            : '可重建缓存下次访问可能重新生成。历史备份和上传图片删除后需要从备份恢复。'),
        list, totals, vectorLabel, feedback, toolbar(cancel, deleteButton));
    update();
    if (panel.fileWorkspace) {
        panel.fileWorkspace.inert = true;
        box.setAttribute('aria-labelledby', 'cla-resource-confirm-title');
        box.setAttribute('role', 'dialog');
        title.id = 'cla-resource-confirm-title';
        panel.main.append(box);
        cancel.focus({ preventScroll: true });
        box.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancel.click();
            }
        });
    } else {
        target.before(box);
        box.scrollIntoView({ block: 'nearest' });
    }
    panel.report(data.progress?.partial ? '部分扫描结果。请核对本批文件。' : '请核对所选文件及影响。');
}

export function renderResults(panel, result, browser, target = panel.main) {
    const issue = result.issues[0]?.reason;
    panel.report(`删除成功 ${result.success} · 失败 ${result.failed} · 跳过 ${result.skipped} · ${browser ? '已知响应长度' : '已删除逻辑大小'} ${size(result.size)}${issue ? ' · ' + issue : ''}`);
    const summary = element('div', null, 'cla-resource-clean-results');
    if (result.allocated !== undefined) summary.append(note(`已删除文件的分配块 ${size(result.allocated)}。`));
    for (const name of new Set(result.savedEmbeddedWorlds ?? [])) summary.append(note(`已在世界书目录另存「${name}」。`));
    for (const item of result.issues) summary.append(note(`${item.path} · ${item.reason}`));
    panel.main.querySelector('.cla-resource-clean-results')?.remove();
    if (target === panel.main && panel.fileResult) panel.fileResult.replaceChildren(summary);
    else target.append(summary);
}
