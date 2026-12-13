import { icon } from './resource-elements.js';
import { openManual } from './manual-entry.js';
import { createAdvancedPanel } from './advanced-panel.js';
import { createPerformancePanel } from './performance-panel.js';
import { CHAT_PAGE_SIZE_MAX, CHAT_PAGE_SIZE_MIN, normalizeChatPageSize } from '../client-core.js';
import { normalizeEmptyReplyRetryCount } from '../settings.js';

import { WorldInfoPageSize, WORLD_INFO_PAGE_SIZES, WORLD_INFO_DEFAULT_PAGE_SIZE, WORLD_INFO_PAGER_SELECTOR } from '../modules/worldinfo-page-size.js';

const ROOT_ID = 'cloud-lounge-accelerator-settings';

function createSwitch(key, title, description, checked, onChange) {
    const row = document.createElement('label');
    row.className = 'cla-switch';
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = title;
    const note = document.createElement('small');
    note.textContent = description;
    text.append(name, note);
    const glyph = icon(({emptyReplyRetry:'refresh',regexCollections:'presets',presetEntryActions:'presets',presetTokenPreview:'storage',secretKeyBatch:'backups',chatHistoryBatch:'chats',autoConnect:'transfer',separatePresetConnection:'settings',modelListPreview:'memory'})[key] ?? 'settings');
    row.prepend(glyph);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.dataset.claSetting = key;
    input.addEventListener('change', async () => {
        input.disabled = true;
        try {
            await onChange(key, input.checked);
        } catch (error) {
            input.checked = !input.checked;
            globalThis.toastr?.error?.(error instanceof Error ? error.message : String(error), 'CloudMoon · 云月 · 加速');
        } finally {
            input.disabled = false;
        }
    });
    row.append(text, input);
    return row;
}

function createButton(label, icon, onClick, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `menu_button ${className}`.trim();
    if (icon) {
        const iconNode = document.createElement('i');
        iconNode.className = icon;
        button.append(iconNode);
    }
    button.append(document.createTextNode(label));
    button.addEventListener('click', async () => {
        button.disabled = true;
        try {
            await onClick();
        } catch (error) {
            globalThis.toastr?.error?.(error instanceof Error ? error.message : String(error), 'CloudMoon · 云月 · 加速');
        } finally {
            button.disabled = button.dataset.claDisabled === 'true';
        }
    });
    return button;
}

function createTabs(pages, onActivate) {
    const tabs = document.createElement('div');
    tabs.className = 'cla-tabs';
    tabs.setAttribute('role', 'tablist');
    const activate = (key, notify = true) => {
        for (const item of pages) {
            const active = item.key === key;
            item.button.classList.toggle('active', active);
            item.button.setAttribute('aria-selected', String(active));
            item.page.hidden = !active;
        }
        if (notify) onActivate?.(key);
    };
    for (const item of pages) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button cla-tab';
        button.setAttribute('role', 'tab');
        button.textContent = item.label;
        button.addEventListener('click', () => activate(item.key));
        item.button = button;
        tabs.append(button);
    }
    activate(pages[0].key, false);
    return tabs;
}

function createLazyGroup(title, build, onClose = () => {}) {
    const element = document.createElement('details');
    element.className = 'cla-advanced';
    const summary = document.createElement('summary');
    const metadata = {
        '角色卡与世界书': ['characters', '直接进入资源列表，预览内容与关联记录'],
        '存储与资源管理': ['folder', '存储概览 · 文件管理 · 缓存清理 · 内存诊断'],
        '条目转移': ['transfer', '世界书、正则与预设的双栏复制和移动'],
    }[title];
    element.classList.add('cla-management-group');
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = title;
    const description = document.createElement('small');
    description.textContent = metadata?.[1] ?? '';
    text.append(name, description);
    summary.append(icon(metadata?.[0] ?? 'folder'), text);
    const arrow = document.createElement('span');
    arrow.className = 'cla-group-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    summary.append(arrow);
    element.append(summary);
    let body;
    element.addEventListener('toggle', () => {
        if (!element.open) { onClose(); return; }
        if (body) return;
        body = document.createElement('div');
        body.className = 'cla-advanced-body';
        build(body);
        element.append(body);
    });
    return { element, close: onClose };
}

function createResourceEntry(options) {
    let panel, generation = 0, compactHost;
    const close = () => { generation++; panel?.close(); };
    const open = async (opener, collection) => {
        const current = ++generation;
        const { ResourcePanel } = await import('./resource-panel.js');
        if (current !== generation || !opener.isConnected) return;
        panel ??= new ResourcePanel({ ...options });
        await panel.open(opener, { collection, compactHost: compactHost ?? opener.closest('.cla-advanced-body') ?? opener.parentElement });
    };
    const group = createLazyGroup('存储与资源管理', body => {
        compactHost = body;
        const openButton = createButton('打开资源管理', 'fa-solid fa-hard-drive', () => open(openButton));
        const note = document.createElement('small');
        note.textContent = '在一个窗口查看文件、角色卡、世界书与关联聊天，按需扫描和清理。';
        body.append(note, openButton);
    }, close);
    group.element.classList.add('cla-resource-entry');
    return { ...group, open };
}

function createCollectionManagementEntry(settings, onSettingChange, resources) {
    return createLazyGroup('角色卡与世界书', body => {
        for (const [key, kind, title, glyph] of [
            ['characterManagement', 'characters', '角色卡管理', 'characters'],
            ['worldBookManagement', 'worlds', '世界书管理', 'worlds'],
        ]) {
            const open = createButton(`打开${title}`, '', () => resources.open(open, kind));
            open.prepend(icon(glyph));
            open.disabled = settings[key] === false || !resources;
            const row = document.createElement('div');
            row.className = 'cla-management-row';
            row.append(createSwitch(key, title, '在资源管理中预览、查看关联记录及管理文件', settings[key] !== false, async (name, value) => {
                await onSettingChange(name, value);
                settings[name] = value;
                open.disabled = !value || !resources;
            }), open);
            body.append(row);
        }
    }, () => resources?.close());
}

function createTransferEntry(settings, onSettingChange, options) {
    const close = () => { options.closeTransfer?.(); };
    const group = createLazyGroup('条目转移', body => {
        const open = createButton('打开转移窗口', 'fa-solid fa-right-left', async () => {
            if (settings.transferTools === false || !group.element.open) return;
            await options.openTransfer?.();
        });
        open.disabled = settings.transferTools === false;
        body.append(createSwitch('transferTools', '启用条目转移', '保留世界书、正则和预设的双栏复制与移动', settings.transferTools !== false, async (key, value) => {
            await onSettingChange(key, value);
            settings[key] = value;
            open.disabled = !value;
            if (!value) close();
        }), open, createSwitch('transferWandShortcut', '魔法棒快捷入口', '可独立关闭，仍能从这里打开转移窗口', settings.transferWandShortcut === true, onSettingChange));
    }, close);
    return group;
}

function createPageSizeRow(title, description, control) {
    const row = document.createElement('label');
    row.className = 'cla-number-setting';
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = title;
    const note = document.createElement('small');
    note.textContent = description;
    text.append(name, note);
    control.className = 'text_pole cla-page-size-input';
    row.append(text, control);
    return { row, note };
}

function createWorldInfoPageSizeSetting(controller) {
    const select = document.createElement('select');
    const recommendation = '默认 25 条；大型世界书推荐 10–25 条。';
    const { row, note } = createPageSizeRow('每页渲染世界书条目', recommendation, select);
    select.dataset.claSetting = 'worldInfoPageSize';
    for (const size of WORLD_INFO_PAGE_SIZES) {
        const option = document.createElement('option');
        option.value = String(size);
        option.textContent = String(size);
        select.append(option);
    }
    select.value = String(WORLD_INFO_DEFAULT_PAGE_SIZE);
    select.disabled = true;

    let disposed = false, busy = false, revision = 0;
    const refresh = async () => {
        const request = ++revision;
        try {
            const value = await controller.read();
            if (disposed || busy || revision !== request) return;
            select.value = String(value);
            select.disabled = false;
            note.textContent = recommendation;
        } catch {
            if (disposed || busy || revision !== request) return;
            select.disabled = true;
            note.textContent = '当前酒馆不支持原生世界书分页设置';
        }
    };
    select.addEventListener('change', async () => {
        if (disposed || busy) return;
        busy = true;
        revision++;
        select.disabled = true;
        try {
            const value = Number(select.value);
            await controller.write(value);
            if (!disposed) globalThis.toastr?.success?.(`已改为每页渲染 ${value} 条世界书条目`, 'CloudMoon · 云月 · 加速');
        } catch (error) {
            if (!disposed) globalThis.toastr?.error?.(error instanceof Error ? error.message : String(error), 'CloudMoon · 云月 · 加速');
        } finally {
            busy = false;
            if (!disposed) await refresh();
        }
    });
    // Native page size changes are persisted in its delegated change handler.
    // Capture before that handler (which stops bubbling) and read afterwards.
    const nativeRoot = document.getElementById('world_info_pagination');
    const onNativeChange = event => {
        if (event.target?.matches?.(WORLD_INFO_PAGER_SELECTOR)) queueMicrotask(() => { if (!disposed && !busy) void refresh(); });
    };
    nativeRoot?.addEventListener('change', onNativeChange, true);

    return { element: row, refresh, dispose() {
        disposed = true;
        nativeRoot?.removeEventListener('change', onNativeChange, true);
    } };
}

function populateChatDisplayPage(page, settings, onSettingChange, worldInfoControl) {
    page.classList.add('cla-chat-display-page');

    const heading = document.createElement('div');
    heading.className = 'cla-page-heading';
    const title = document.createElement('strong');
    title.textContent = '聊天显示';
    const description = document.createElement('small');
    description.textContent = '单独调整聊天与世界书每页显示的数量';
    heading.append(title, description);

    const input = document.createElement('input');
    input.type = 'number';
    const { row: setting } = createPageSizeRow('每页渲染消息',
        `可选 ${CHAT_PAGE_SIZE_MIN}–${CHAT_PAGE_SIZE_MAX} 条；iPhone / iPad 推荐 3–5 条`, input);
    input.min = String(CHAT_PAGE_SIZE_MIN);
    input.max = String(CHAT_PAGE_SIZE_MAX);
    input.step = '1';
    input.inputMode = 'numeric';
    input.value = String(settings.chatPageSize);
    input.addEventListener('change', async () => {
        const previous = settings.chatPageSize;
        const value = normalizeChatPageSize(input.value, previous);
        input.value = String(value);
        input.disabled = true;
        try {
            await onSettingChange('chatPageSize', value);
            settings.chatPageSize = value;
            globalThis.toastr?.success?.(`已改为每页渲染 ${value} 条消息，下次打开聊天时生效`, 'CloudMoon · 云月 · 加速');
        } catch (error) {
            input.value = String(previous);
            globalThis.toastr?.error?.(error instanceof Error ? error.message : String(error), 'CloudMoon · 云月 · 加速');
        } finally {
            input.disabled = false;
        }
    });
    const boundary = document.createElement('p');
    boundary.className = 'cla-setting-note';
    boundary.textContent = '仅调整页面显示数量，不影响聊天上下文、世界书条目内容及触发规则。聊天分页在下次打开聊天时生效。';
    page.append(heading, setting, worldInfoControl.element, boundary);
}

export class SettingsPanel {
    constructor({ settings, onSettingChange, onPerformanceChange, onRerender, onRepair, onCopyDiagnostics, performanceDiagnostics, getStatus, resourceOptions, worldInfoPageSize = new WorldInfoPageSize() }) {
        this.settings = settings;
        this.onSettingChange = onSettingChange;
        this.onPerformanceChange = onPerformanceChange;
        this.onRerender = onRerender;
        this.onRepair = onRepair;
        this.onCopyDiagnostics = onCopyDiagnostics;
        this.performanceDiagnostics = performanceDiagnostics;
        this.getStatus = getStatus;
        this.resourceOptions = resourceOptions;
        this.worldInfoPageSize = worldInfoPageSize;
        this.worldInfoControl = null;
        this.root = null;
        this.advanced = null;
        this.performance = null;
        this.refreshPromise = null;
        this.activePage = 'main';
    }

    mount() {
        if (this.root?.isConnected) return true;
        if (this.root) this.remove();
        const host = document.querySelector('#extensions_settings2');
        if (!host) return false;
        document.getElementById(ROOT_ID)?.remove();
        const root = document.createElement('div');
        root.id = ROOT_ID;
        root.className = 'extension_container cla-panel';
        const header = document.createElement('div');
        header.className = 'inline-drawer';
        const title = document.createElement('div');
        title.className = 'inline-drawer-toggle inline-drawer-header';
        title.innerHTML = '<b>CloudMoon · 云月 · 加速</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>';
        this.drawerIcon = title.querySelector('.inline-drawer-icon');
        // SillyTavern toggles the icon in its delegated document click handler.
        title.addEventListener('click', () => {
            if (this.drawerIcon?.classList.contains('down')) {
                this.activatePage(this.activePage);
                void this.refresh({ opening: true });
            } else {
                this.closeEntries();
                this.stopChatDisplay();
            }
        });
        const body = document.createElement('div');
        body.className = 'inline-drawer-content';
        const content = document.createElement('div');
        content.className = 'cla-body';

        const status = document.createElement('div');
        status.className = 'cla-overall-status';
        const dot = document.createElement('span');
        dot.className = 'cla-status-dot';
        const statusText = document.createElement('span');
        statusText.dataset.claOverallStatus = '';
        statusText.textContent = '运行正常';
        status.append(dot, statusText);
        status.append(createButton('说明书', 'fa-solid fa-book-open', openManual, 'cla-manual-button'));

        const pages = [['main', '常用'], ['chat-display', '聊天显示'], ['mini-features', '小功能']].map(([key, label]) => {
            const page = document.createElement('section');
            page.className = 'cla-page';
            page.dataset.claPage = key;
            return { key, label, page };
        });
        this.pages = new Map(pages.map(({ key, page }) => [key, page]));
        this.activePage = 'main';
        const tabs = createTabs(pages, key => {
            this.activatePage(key);
            if (key === 'main') void this.refresh();
        });
        content.append(status, tabs, ...pages.map(item => item.page));
        body.append(content);
        header.append(title, body);
        root.append(header);
        host.append(root);
        this.root = root;
        return true;
    }

    activatePage(key) {
        if (this.activePage !== key) {
            this.activePage = key;
            if (key !== 'mini-features') this.closeEntries();
            if (key !== 'chat-display') this.stopChatDisplay();
        }
        const page = this.pages.get(key);
        if (page.firstChild) {
            if (key === 'mini-features') { this.startNotificationStatus(); this.startChatGuardStatus(); }
            return;
        }
        if (key === 'main') this.mountMainPage(page);
        else if (key === 'mini-features') this.mountMiniPage(page);
        else {
            this.worldInfoControl = createWorldInfoPageSizeSetting(this.worldInfoPageSize);
            populateChatDisplayPage(page, this.settings, this.onSettingChange, this.worldInfoControl);
            void this.worldInfoControl.refresh();
        }
    }

    mountMainPage(mainPage) {
        mainPage.append(
            createSwitch('pageAcceleration', '页面加载加速', '让酒馆第二次打开更快', this.settings.pageAcceleration, this.onSettingChange),
            createSwitch('chatOptimization', '聊天与重美化优化', '减少长聊天、人物面板和复杂正则造成的卡顿', this.settings.chatOptimization, this.onSettingChange),
            createSwitch('interactionOptimization', '界面操作优化', '让抽屉、弹窗、输入与拖动保持流畅可用', this.settings.interactionOptimization, this.onSettingChange),
            createSwitch('chatRendering', '长聊天渲染优化', '显示 30 条以上消息时，延后绘制远离屏幕的普通正文', this.settings.chatRendering, this.onSettingChange),
        );

        const actions = document.createElement('div');
        actions.className = 'cla-actions';
        actions.append(createButton('重新渲染当前聊天', 'fa-solid fa-wand-magic-sparkles', async () => {
            const result = await this.onRerender();
            if (result.unavailable) {
                globalThis.toastr?.warning?.('当前酒馆不支持局部刷新，已保留聊天；下次打开聊天时应用', 'CloudMoon · 云月 · 加速');
                return;
            }
            if (result.cancelled || result.skipped) {
                globalThis.toastr?.info?.('聊天状态已变化或正在生成，已停止本次刷新', 'CloudMoon · 云月 · 加速');
                return;
            }
            globalThis.toastr?.success?.(`已刷新 ${result.completed || 0} 条消息`, 'CloudMoon · 云月 · 加速');
        }));
        const repairBox = document.createElement('div');
        repairBox.className = 'cla-repair';
        const repairText = document.createElement('span');
        repairText.textContent = '遇到显示异常？';
        repairBox.append(repairText, createButton('修复插件', 'fa-solid fa-screwdriver-wrench', async () => {
            const result = await this.onRepair();
            globalThis.toastr?.success?.(`修复完成，已预热 ${result?.warmed || 0} 个资源`, 'CloudMoon · 云月 · 加速');
        }, 'cla-repair-button'));
        this.performance = createPerformancePanel(this.onPerformanceChange);
        this.advanced = createAdvancedPanel({
            onCopyDiagnostics: this.onCopyDiagnostics, performanceDiagnostics: this.performanceDiagnostics,
        });
        mainPage.append(this.performance.element, actions, repairBox, this.advanced.element);
    }

    mountMiniPage(miniPage) {
        const grid = document.createElement('div'); grid.className = 'cla-mini-grid';
        miniPage.append(grid);
        for (const [key, title, description] of [
            ['emptyReplyRetry', '空回自动 Roll', '默认关闭；空白或 ... 回复自动重试，没有收到角色回复时也会重试'],
            ['chatGuard', '聊天安全保护', '默认关闭；原始聊天本地快照、保存校验、版本对比与 JSONL 恢复备份'],
            ['regexCollections', '正则分类与多选', '直接在合集里勾选、按住名称划选和拖动归组'],
            ['presetEntryActions', '预设条目分类与操作', '多层文件夹、长按多选与原始顺序，以及行内新建与复制'],
            ['presetTokenPreview', '预设实时 token', '编辑条目时即时统计原文 token'],
            ['secretKeyBatch', '密钥批量删除', '在密钥管理弹窗里多选删除'],
            ['chatHistoryBatch', '聊天批量操作', '在聊天记录中多选删除，保护当前聊天'],
            ['autoConnect', '自动连接 API', '进入酒馆或切换密钥后连接一次；手动取消后不自动重试'],
            ['separatePresetConnection', '预设与 API 连接分离', '使用酒馆原生开关，切换普通预设时保留当前来源、URL 和模型；连接配置仍可主动切换密钥'],
            ['modelListPreview', '可用模型快速回显', '按端点和密钥分别短暂缓存最近列表；后台仍用原生连接刷新，首次访问需等待接口'],
            ['exportOptimization', '导出性能优化', '默认关闭；独立导出已保存角色卡，世界书须有当前编辑器完整数据入口'],
            ['generationNotification', '生成完成系统通知', '切换到其他页面或应用后，角色正文生成结束就发送系统通知，不等待页面渲染。'],
            ['generationSound', '生成完成提示音', '正文结束、空回复或意外截断会响，手动停止静音。前台可用，日常点击可解锁声音'],
        ]) {
            const toggle = createSwitch(key, title, description, this.settings[key], this.onSettingChange);
            const controls = this.createMiniControls(key);
            if (!controls) { grid.append(toggle); continue; }
            const item = document.createElement('div');
            item.className = 'cla-feature-item'; item.dataset.claFeature = key;
            item.append(toggle, controls); grid.append(item);
        }
        this.resourceEntry = this.resourceOptions ? createResourceEntry(this.resourceOptions) : null;
        this.nativeEntry = createCollectionManagementEntry(this.settings, this.onSettingChange, this.resourceEntry);
        this.transferEntry = this.resourceOptions ? createTransferEntry(this.settings, this.onSettingChange, this.resourceOptions) : null;
        this.startNotificationStatus();
        miniPage.append(this.nativeEntry.element);
        if (this.resourceEntry) miniPage.append(this.resourceEntry.element);
        if (this.transferEntry) miniPage.append(this.transferEntry.element);
    }

    createMiniControls(key) {
        const controls = document.createElement('div'); controls.className = 'cla-feature-controls';
        if (key === 'emptyReplyRetry') {
            const label = document.createElement('label'); label.className = 'cla-empty-retry-count';
            const input = document.createElement('input');
            input.type = 'number'; input.min = '1'; input.max = '10'; input.step = '1';
            input.value = String(this.settings.emptyReplyRetryCount ?? 3);
            input.dataset.claSetting = 'emptyReplyRetryCount'; input.setAttribute('aria-label', '空回自动重试次数');
            input.addEventListener('change', async () => {
                const previous = this.settings.emptyReplyRetryCount ?? 3;
                const value = normalizeEmptyReplyRetryCount(input.valueAsNumber);
                input.value = String(value); input.disabled = true;
                try { await this.onSettingChange('emptyReplyRetryCount', value); }
                catch (error) { input.value = String(previous); globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速'); }
                finally { input.disabled = false; }
            });
            label.append(document.createTextNode('重试次数'), input, document.createTextNode('次（1–10）'));
            controls.append(label);
        } else if (key === 'chatGuard') {
            const state = document.createElement('small'); state.className = 'cla-chat-guard-status'; state.setAttribute('role', 'status');
            this.chatGuardState = state;
            controls.append(state, createButton('检查保存状态', 'fa-solid fa-shield-halved', async () => {
                if (this.settings.chatGuard !== true) { globalThis.toastr?.info?.('请先开启「聊天安全保护」。', 'CloudMoon · ChatGuard'); return; }
                const result = await this.resourceOptions.checkChatGuard();
                globalThis.toastr?.[result?.state === 'saved' ? 'success' : 'warning']?.(result?.detail ?? (result?.state === 'saved' ? '服务器内容已与本地逐字比对一致。' : '无法确认保存结果'), 'CloudMoon · ChatGuard');
            }, 'cla-feature-action'), createButton('恢复备份', 'fa-solid fa-clock-rotate-left', async () => {
                if (this.settings.chatGuard !== true) { globalThis.toastr?.info?.('请先开启「聊天安全保护」。', 'CloudMoon · ChatGuard'); return; }
                await this.resourceOptions.openChatGuard();
            }, 'cla-feature-action'));
            this.updateChatGuardStatus();
        } else if (key === 'generationSound' && this.resourceOptions?.previewGenerationSound) {
            const select = document.createElement('select');
            select.className = 'cla-sound-select'; select.setAttribute('aria-label', '提示音类型');
            for (const [value, label] of [['soft', '柔和双音'], ['bell', '清铃'], ['short', '短提示'], ['chime', '轻快三音']]) {
                const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
            }
            select.value = this.settings.generationSoundPreset ?? 'soft';
            select.addEventListener('change', async () => {
                const previous = this.settings.generationSoundPreset ?? 'soft'; select.disabled = true;
                try { await this.onSettingChange('generationSoundPreset', select.value); }
                catch (error) { select.value = previous; globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速'); }
                finally { select.disabled = false; }
            });
            const preview = createButton('试听', 'fa-solid fa-volume-low', async () => {
                if (this.settings.generationSound !== true) {
                    globalThis.toastr?.info?.('请先开启「生成完成提示音」。', 'CloudMoon · 云月 · 加速');
                    return;
                }
                const ready = await this.resourceOptions.previewGenerationSound();
                if (!ready) globalThis.toastr?.info?.('浏览器暂时未允许声音，请在当前页面再点一次试听；静音或后台限制也可能影响播放。', 'CloudMoon · 云月 · 加速');
            }, 'cla-feature-action');
            preview.setAttribute('aria-label', '试听提示音');
            const volumeLabel = document.createElement('label'); volumeLabel.className = 'cla-sound-volume';
            const volume = document.createElement('input'); volume.type = 'range';
            volume.min = '0'; volume.max = '100'; volume.step = '1';
            volume.value = String(this.settings.generationSoundVolume ?? 100);
            volume.setAttribute('aria-label', '提示音音量');
            const value = document.createElement('output');
            const updateVolume = () => { value.textContent = `${volume.value}%`; volume.setAttribute('aria-valuetext', `${volume.value}%`); };
            updateVolume(); volume.addEventListener('input', updateVolume);
            volume.addEventListener('change', async () => {
                const previous = this.settings.generationSoundVolume ?? 100; volume.disabled = true;
                try { await this.onSettingChange('generationSoundVolume', Number(volume.value)); }
                catch (error) { volume.value = String(previous); updateVolume(); globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速'); }
                finally { volume.disabled = false; }
            });
            volumeLabel.append(document.createTextNode('音量'), volume, value);
            controls.append(select, preview, volumeLabel);
        } else if (key === 'generationNotification' && this.resourceOptions?.getNotificationStatus) {
            const state = document.createElement('small');
            state.className = 'cla-notification-status'; state.setAttribute('role', 'status');
            this.notificationState = state;
            this.notificationAuthorize = createButton('授权系统通知', 'fa-solid fa-bell', async () => {
                await this.resourceOptions.requestNotificationPermission();
                this.updateNotificationStatus();
            }, 'cla-feature-action');
            controls.append(this.notificationAuthorize, createButton('测试通知', 'fa-solid fa-paper-plane', async () => {
                const result = await this.resourceOptions.testGenerationNotification();
                this.updateNotificationStatus();
                if (!result.ok) globalThis.toastr?.info?.(result.detail, 'CloudMoon · 云月 · 加速');
            }, 'cla-feature-action'), state);
            this.updateNotificationStatus();
        } else if (key === 'exportOptimization' && this.resourceOptions?.openExport) {
            controls.append(createButton('快速导出', 'fa-solid fa-arrow-up-right-from-square', async () => {
                if (this.settings.exportOptimization !== true) {
                    globalThis.toastr?.info?.('先打开「导出性能优化」，再来这里导出哦。', 'CloudMoon · 云月 · 加速');
                    return;
                }
                await this.resourceOptions.openExport();
            }, 'cla-feature-action'));
        } else return null;
        return controls;
    }

    updateNotificationStatus() {
        if (!this.notificationState) return;
        const status = this.resourceOptions.getNotificationStatus();
        this.notificationState.textContent = `权限：${status.label}${status.detail ? ` · ${status.detail}` : ''}`;
        this.notificationAuthorize.disabled = status.state !== 'default';
        this.notificationAuthorize.dataset.claDisabled = String(status.state !== 'default');
    }

    startNotificationStatus() {
        this.updateNotificationStatus();
        if (!this.notificationState || this.notificationStatusListener) return;
        this.notificationStatusListener = () => { if (!document.hidden) this.updateNotificationStatus(); };
        window.addEventListener('focus', this.notificationStatusListener);
        document.addEventListener('visibilitychange', this.notificationStatusListener);
    }

    startChatGuardStatus() {
        this.updateChatGuardStatus();
        if (!this.resourceOptions?.subscribeChatGuardStatus || this.chatGuardStatusListener) return;
        this.chatGuardStatusListener = this.resourceOptions.subscribeChatGuardStatus(status => {
            this.chatGuardCurrentStatus = status; this.updateChatGuardStatus();
        });
    }

    updateChatGuardStatus() {
        if (!this.chatGuardState) return;
        const status = this.chatGuardCurrentStatus ?? this.resourceOptions?.getChatGuardStatus?.();
        if (!status) { this.chatGuardState.textContent = '本地保护未开启'; return; }
        const size = Number.isFinite(status.bytes) ? `${(status.bytes / 1048576).toFixed(1)} MiB` : '未知';
        const confirmed = status.confirmedAt ? ` · 最近确认 ${new Date(status.confirmedAt).toLocaleTimeString()}` : '';
        this.chatGuardState.textContent = `${status.label ?? '本地保护未开启'} · 备份 ${size}${confirmed}${status.storageError ? ` · ${status.storageError}` : ''}`;
    }

    stopChatGuardStatus() {
        this.chatGuardStatusListener?.();
        this.chatGuardStatusListener = null;
    }

    stopNotificationStatus() {
        if (!this.notificationStatusListener) return;
        window.removeEventListener('focus', this.notificationStatusListener);
        document.removeEventListener('visibilitychange', this.notificationStatusListener);
        this.notificationStatusListener = null;
    }

    stopChatDisplay() {
        if (!this.worldInfoControl) return;
        this.worldInfoControl.dispose();
        this.worldInfoControl = null;
        this.pages.get('chat-display').replaceChildren();
    }

    refresh({ opening = false } = {}) {
        if (this.activePage === 'mini-features') {
            this.updateNotificationStatus();
            this.stopChatGuardStatus(); this.startChatGuardStatus();
        }
        if (!this.root || this.activePage !== 'main' || (!opening && this.drawerIcon?.classList.contains('down'))) return;
        if (this.refreshPromise) return this.refreshPromise;
        const root = this.root;
        const promise = this.refreshStatus(root).finally(() => {
            if (this.refreshPromise === promise) this.refreshPromise = null;
        });
        this.refreshPromise = promise;
        return promise;
    }

    async refreshStatus(root) {
        const status = await this.getStatus();
        if (this.root !== root || !root.isConnected) return;
        this.performance?.update(status.performance);
        this.advanced?.update(status);
        const label = this.root.querySelector('[data-cla-overall-status]');
        const problem = status.warning === true || status.cache === '错误' || status.chat === '错误' || status.interaction === '错误';
        this.root.dataset.state = problem ? 'warning' : 'ok';
        if (label) label.textContent = status.overall || (problem ? '部分功能需要修复' : '运行正常');
    }

    closeEntries() {
        this.stopNotificationStatus();
        this.stopChatGuardStatus();
        this.resourceEntry?.close();
        this.transferEntry?.close();
    }

    remove() {
        this.closeEntries();
        this.resourceEntry = this.nativeEntry = this.transferEntry = null;
        this.performanceDiagnostics?.stop();
        this.stopChatDisplay();
        this.root?.remove();
        this.notificationState = this.notificationAuthorize = null;
        this.chatGuardState = null; this.chatGuardCurrentStatus = null;
        this.pages = null;
        this.refreshPromise = null;
        this.root = this.drawerIcon = this.advanced = this.performance = null;
    }
}
