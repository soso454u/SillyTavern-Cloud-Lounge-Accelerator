import { entryKey } from '../modules/resource-client.js';
import { button, element, number } from './resource-elements.js';
import { confirmFiles } from './resource-operations.js';

const CAN_DELETE = new Set(['safe', 'rebuild', 'backup', 'user-image']);

export function selectable(panel, item) {
    return !item.directory && (CAN_DELETE.has(item.risk) || panel.relations && item.root === 'user'
        && (Boolean(item.native) || ['archived-chat', 'vector'].includes(item.risk)));
}

export function hideInspector(panel, hidden) {
    panel.fileWorkspace.classList.toggle('hide-inspector', hidden);
    if (hidden) panel.fileWorkspace.classList.remove('focus-inspector');
}

function selectFolder(panel) {
    const { root, path, sort, direction } = panel.fileState;
    return panel.run(async (signal, current) => {
        panel.client.checkIdle();
        panel.report('正在核对当前文件夹的可选文件…');
        const result = await panel.client.request('/list', { query: { root, path, sort, direction, wholeFolder: 1 }, signal });
        if (!current()) return;
        if (!panel.selecting) { panel.report(''); return; }
        if (result.wholeFolder !== true) throw new Error('全选当前文件夹需要更新服务端插件');
        if (result.partial) throw new Error('文件夹超出全选扫描范围，请分批选择');
        const files = result.rows.filter(item => selectable(panel, item));
        panel.selection = new Map(files.map(item => [entryKey(item), item]));
        updateFileSelection(panel);
        panel.report(files.length ? `已选当前文件夹内 ${number(files.length)} 个可管理文件` : '当前文件夹没有可管理文件');
    }, { replace: true });
}

export function renderBatch(panel) {
    if (!panel.fileBatch) return;
    const total = panel.selection.size;
    panel.fileBatch.hidden = !panel.selecting;
    const selectPage = button('全选本页', () => {
        for (const item of panel.fileResultData.rows) {
            if (selectable(panel, item)) panel.selection.set(entryKey(item), item);
        }
        updateFileSelection(panel);
    });
    selectPage.disabled = !panel.fileResultData?.rows.some(item => selectable(panel, item) && !panel.selection.has(entryKey(item)));
    const folderButton = button('全选当前文件夹', () => selectFolder(panel));
    folderButton.disabled = !panel.fileResultData?.files;
    const remove = button('删除选中', () => confirmFiles(panel, [...panel.selection.values()], panel.fileBatch));
    remove.classList.add('cla-resource-danger');
    remove.disabled = !total;
    panel.fileBatch.replaceChildren(element('strong', `已选 ${total} 项`), selectPage, folderButton, remove);
}

export function toggleSelection(panel, item) {
    const key = entryKey(item);
    if (!panel.selection.delete(key)) panel.selection.set(key, item);
    updateFileSelection(panel);
}

export function updateFileSelection(panel) {
    panel.fileRows.classList.toggle('is-selecting', panel.selecting);
    for (const row of panel.fileRows.children) {
        if (!row.dataset.path) continue;
        const key = entryKey({ root: panel.fileState.root, path: row.dataset.path });
        const inspected = panel.details.item && entryKey(panel.details.item) === key;
        const checkbox = row.querySelector('input');
        checkbox.checked = panel.selection.has(key);
        row.classList.toggle('is-selected', Boolean(inspected || checkbox.checked));
        if (!row.classList.contains('is-folder')) row.querySelector('button').setAttribute('aria-pressed', String(Boolean(inspected || checkbox.checked)));
    }
    renderBatch(panel);
}
