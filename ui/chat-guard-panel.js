function node(tag, text, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
}
function button(label, action, className = '', description = label) {
    const element = node('button', label, `menu_button ${className}`.trim());
    element.type = 'button';
    element.title = description;
    element.setAttribute('aria-label', description);
    element.addEventListener('click', async () => {
        element.disabled = true;
        try { await action(); } catch (error) { globalThis.toastr?.error?.(error.message, 'CloudMoon · ChatGuard'); }
        finally { if (element.isConnected) element.disabled = false; }
    });
    return element;
}
function bytes(value) {
    if (!Number.isFinite(value)) return '未知';
    const units = ['B', 'KiB', 'MiB']; let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
    return `${value.toFixed(index ? 1 : 0)} ${units[index]}`;
}
function download(snapshot, guard, unverified = false) {
    const blob = new Blob([guard.exportSnapshot(snapshot)], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `CloudMoon-${snapshot.identity.kind === 'group' ? 'group' : snapshot.identity.avatar}-${snapshot.identity.chatId}-${unverified ? 'UNVERIFIED-' : ''}${snapshot.recordId}.jsonl`
        .replace(/[^\w.\-\u4e00-\u9fff]+/g, '_');
    anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function openChatGuardPanel(guard, scope) {
    if (scope?.signal.aborted) return;
    if (!guard?.started) { globalThis.toastr?.info?.('请先开启「聊天安全保护」。', 'CloudMoon · ChatGuard'); return; }
    const { Popup, POPUP_TYPE } = await import('../../../../popup.js');
    if (scope?.signal.aborted) return;
    const body = node('div', null, 'cla-chat-guard-panel');
    body.append(node('h3', '聊天安全与恢复'),
        node('p', '备份只保存在当前浏览器、当前酒馆站点的 IndexedDB 中，不上传到第三方。其他浏览器或设备无法看到这些副本。停用功能不会删除备份；清理浏览器站点数据会删除。'),
        node('p', '每个聊天最多保留最近 2 个普通备份，受保护副本另存。更早的普通备份在不再用于恢复时自动清理，不影响聊天正文。'));
    const status = node('p', null, 'cla-chat-guard-storage');
    const list = node('div', null, 'cla-chat-guard-list');
    const refresh = async () => {
        const records = await guard.listSnapshots();
        if (scope?.signal.aborted || !guard.started) return;
        const current = guard.getStatus();
        const persistence = current.persistence === 'granted' ? '持久存储已授权' : '浏览器可能清理存储，请导出重要副本';
        const retention = current.pruneDegraded ? '已暂停自动清理以保护其他页面版本'
            : current.bytes > current.retentionBytes ? '已保留各聊天最新版、受保护副本及恢复所需记录' : '自动清理普通历史';
        status.textContent = `${current.label} · 本地占用 ${bytes(current.bytes)} · 清理目标 ${bytes(current.retentionBytes)} · ${retention} · ${persistence}${current.storageError ? ` · ${current.storageError}` : ''}`;
        list.replaceChildren();
        if (!records.length) { list.append(node('p', '暂无可恢复备份。')); return; }
        for (const record of records.slice(0, 80)) {
            const row = node('section', null, 'cla-chat-guard-record');
            const title = node('strong', `${record.identity.name || record.identity.characterName || record.identity.groupId} · ${record.identity.chatId}`);
            const detail = node('small', `${new Date(record.createdAt).toLocaleString()} · ${record.length} 条 · ${record.checkpoint ? '完整检查点' : '增量版本'} · ${bytes(record.bytes)}${record.protected ? ' · 受保护' : ''}${record.confirmedAt ? ' · 已确认保存' : ''}`);
            const preview = node('pre', null, 'cla-chat-guard-preview'); preview.hidden = true;
            const actions = node('div', null, 'cla-chat-guard-actions');
            actions.append(button('预览', async () => {
                if (!preview.hidden) { preview.hidden = true; return; }
                const snapshot = await guard.readSnapshot(record.id);
                if (scope?.signal.aborted || !guard.started) return;
                preview.textContent = JSON.stringify({ chat_metadata: snapshot.header.chat_metadata,
                    messages: snapshot.messages.slice(0, 3), omittedMessages: Math.max(0, snapshot.messages.length - 3) }, null, 2);
                preview.hidden = false;
            }), button('下载', async () => {
                const snapshot = await guard.readSnapshot(record.id);
                if (!scope?.signal.aborted && guard.started) download(snapshot, guard);
            }, '', '下载 JSONL'), button('对比', async () => {
                const result = await guard.compareSnapshot(record.id);
                if (scope?.signal.aborted || !guard.started) return;
                preview.textContent = JSON.stringify({ result: result.state, detail: result.detail,
                    localHash: result.localHash, serverHash: result.remoteHash,
                    localMessages: record.length, serverMessages: result.remote?.messages.length }, null, 2);
                preview.hidden = false;
                await refresh();
            }, 'cla-feature-action', '对比服务器'));
            row.append(title, detail, actions, preview); list.append(row);
        }
    };
    const toolbar = node('div', null, 'cla-chat-guard-actions');
    toolbar.append(button('导出当前', async () => {
        const { snapshot, warnings } = await guard.assessCurrentSnapshot();
        if (scope?.signal.aborted || !guard.started) return;
        if (!snapshot) throw new Error('当前没有可导出的聊天');
        if (warnings.length) {
            const confirmed = await Popup.show.confirm('当前内存可能不完整', `${warnings.join('；')}。导出文件将标记 UNVERIFIED，不能视为完整备份。仍要导出吗？`);
            if (!confirmed || scope?.signal.aborted || !guard.started) return;
        }
        download(snapshot, guard, warnings.length > 0);
    }, '', '导出当前内存'), button('检查保存', async () => {
        const result = await guard.checkNow();
        if (scope?.signal.aborted || !guard.started) return;
        globalThis.toastr?.[result.state === 'saved' ? 'success' : 'warning']?.(result.detail ?? (result.state === 'saved' ? '服务器内容已与本地逐字比对一致。' : '未能确认保存，请检查版本或网络。'), 'CloudMoon · ChatGuard');
        await refresh();
    }, '', '检查当前聊天保存状态'), button('清理历史', async () => {
        const confirmed = await Popup.show.confirm('清理普通历史快照', '保留每个聊天最新版本及所有受保护的冲突、失败副本。此操作只清理本浏览器内的普通历史，不删除服务器聊天。确定继续？');
        if (!confirmed || scope?.signal.aborted || !guard.started) return;
        const removed = await guard.clearOrdinary();
        if (scope?.signal.aborted || !guard.started) return;
        globalThis.toastr?.success?.(`已清理 ${removed} 份普通历史快照。`, 'CloudMoon · ChatGuard');
        await refresh();
    }, '', '清理普通历史快照'));
    body.append(status, toolbar, list);
    await refresh();
    if (scope?.signal.aborted || !guard.started) return;
    const popup = new Popup(body, POPUP_TYPE.TEXT, '', { okButton: '关闭', leftAlign: true, allowVerticalScrolling: true, wide: true });
    popup.dlg.classList.add('cla-chat-guard-popup');
    return scope ? scope.show(popup) : popup.show();
}
