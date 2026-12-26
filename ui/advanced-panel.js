import { CLIENT_VERSION } from '../client-core.js';

export function startupSummary(report) {
    if (!report) return '等待启动数据';
    const readyMs = report.markers?.APP_READY;
    const ready = Number.isFinite(readyMs) ? `APP_READY ${(readyMs / 1000).toFixed(1)}s` : '采集中';
    const requests = report.slowRequests?.length || 0;
    const settingsCount = report.coverage?.settingsRequestCountLowerBound ?? report.requestStats?.['/api/settings/get']?.count;
    const longest = report.longestLongTaskMs || 0;
    const settings = settingsCount ? ` · 设置请求至少 ${settingsCount}次` : '';
    const longTasks = report.longTaskSupport === 'observed'
        ? `最长主线程任务 ${longest}ms`
        : `Long Task ${report.longTaskSupport || '不可用'}`;
    return `${ready} · 慢请求 ${requests}${settings} · ${longTasks}`;
}

function row(label, key) {
    const element = document.createElement('div');
    element.className = 'cla-advanced-row';
    const name = document.createElement('span');
    name.className = 'cla-advanced-label';
    name.textContent = label;
    const value = document.createElement('span');
    value.dataset.claAdvanced = key;
    value.textContent = '检测中…';
    element.append(name, value);
    return element;
}

export function createAdvancedPanel({ onCopyDiagnostics = null, onInspectStartup, performanceDiagnostics } = {}) {
    const details = document.createElement('details');
    details.className = 'cla-advanced';
    const summary = document.createElement('summary');
    summary.textContent = '高级信息';
    let body;
    let status = {};
    details.append(summary);
    details.addEventListener('toggle', () => {
        if (!details.open || body) return;
        body = document.createElement('div');
        body.className = 'cla-advanced-body';
        body.append(
            row('插件版本', 'version'),
            row('页面缓存', 'cache'),
            row('运行环境', 'compatibility'),
            row('服务端插件', 'server'),
            row('已缓存资源', 'entries'),
            row('聊天优化', 'chat'),
            row('界面操作', 'interaction'),
            row('启动诊断', 'startupDiagnostic'),
            row('交互诊断', 'interactionDiagnostic'),
        );
        if (performanceDiagnostics) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button cla-copy-diagnostics';
            button.textContent = '记录 30 秒性能数据';
            button.addEventListener('click', async () => {
                if (performanceDiagnostics.active) {
                    performanceDiagnostics.stop();
                    return;
                }
                button.disabled = true;
                try {
                    if (await performanceDiagnostics.start(() => {
                        button.textContent = '重新记录 30 秒性能数据';
                    }, { canStart: () => button.isConnected })) button.textContent = '结束性能记录';
                } catch (error) {
                    if (button.isConnected) globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速');
                } finally {
                    button.disabled = false;
                }
            });
            body.append(button);
        }
        if (onInspectStartup) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'menu_button cla-copy-diagnostics';
            let target;
            const close = () => {
                target?.remove();
                target = null;
                toggle.textContent = '本机启动与体积排行';
                toggle.setAttribute('aria-expanded', 'false');
            };
            close();
            toggle.addEventListener('click', async () => {
                if (target) return close();
                const view = document.createElement('div');
                view.className = 'cla-startup-details';
                target = view;
                toggle.textContent = '收起本机排行';
                toggle.setAttribute('aria-expanded', 'true');
                toggle.after(view);
                view.textContent = '正在读取本机统计…';
                try { await onInspectStartup(view); }
                catch { if (view.isConnected) view.textContent = '本机统计暂不可用，请收起后重试。'; }
            });
            details.addEventListener('toggle', () => { if (!details.open) close(); });
            body.append(toggle);
        }
        if (typeof onCopyDiagnostics === 'function') {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button cla-copy-diagnostics';
            button.textContent = '复制完整诊断';
            button.addEventListener('click', async () => {
                button.disabled = true;
                try {
                    await onCopyDiagnostics();
                    globalThis.toastr?.success?.('诊断已复制，不包含消息正文、剪贴板内容或敏感 URL', 'CloudMoon · 云月 · 加速');
                } catch (error) {
                    globalThis.toastr?.error?.(error instanceof Error ? error.message : String(error), 'CloudMoon · 云月 · 加速');
                } finally {
                    button.disabled = false;
                }
            });
            body.append(button);
        }
        details.append(body);
        updateRows();
    });

    function updateRows() {
        if (!body) return;
        const values = {
            version: CLIENT_VERSION,
            cache: status.cache || '检测中…',
            compatibility: status.compatibility || '正常',
            server: status.server || '检测中…',
            entries: Number.isFinite(status.entries) ? String(status.entries) : '—',
            chat: status.chat || '自动',
            interaction: status.interaction || '自动',
            startupDiagnostic: status.startupDiagnostic || '等待启动数据',
            interactionDiagnostic: status.interactionDiagnostic || '等待异常证据',
        };
        for (const [key, value] of Object.entries(values)) {
            const target = body.querySelector(`[data-cla-advanced="${key}"]`);
            if (target) target.textContent = value;
        }
    }

    return {
        element: details,
        update(value = {}) {
            status = value;
            updateRows();
        },
    };
}
