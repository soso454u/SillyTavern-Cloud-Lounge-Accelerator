// Keep labels and icons off the activation path. Order is the existing grid order.
export const MINI_SETTINGS = [
    ['emptyReplyRetry', '空回自动 Roll', '默认关闭；空回、截断、字数不足或自定义异常尾部自动重试，次数可填写', 'refresh'],
    ['chatGuard', '聊天安全保护', '默认关闭；本地快照与恢复'],
    ['regexCollections', '正则分类与多选', '直接在合集里勾选、按住名称划选和拖动归组', 'presets'],
    ['presetEntryActions', '预设条目分类与操作', '多层文件夹、长按多选与原始顺序，以及行内新建与复制', 'presets'],
    ['presetTokenPreview', '预设实时 token', '编辑条目时即时统计原文 token', 'storage'],
    ['secretKeyBatch', '密钥批量删除', '在密钥管理弹窗里多选删除', 'backups'],
    ['chatHistoryBatch', '聊天批量操作', '在聊天记录中多选删除，保护当前聊天', 'chats'],
    ['autoConnect', '自动连接 API', '进入酒馆或切换密钥后连接一次；手动取消后不自动重试', 'transfer'],
    ['separatePresetConnection', '预设与 API 连接分离', '使用酒馆原生开关，切换普通预设时保留当前来源、URL 和模型；连接配置仍可主动切换密钥', 'settings'],
    ['modelListPreview', '可用模型快速回显', '按端点和密钥分别短暂缓存最近列表；后台仍用原生连接刷新，首次访问需等待接口', 'memory'],
    ['exportOptimization', '导出性能优化', '默认关闭；独立导出已保存角色卡，世界书须有当前编辑器完整数据入口'],
    ['generationNotification', '生成完成系统通知', '切换到其他页面或应用后，角色正文生成结束就发送系统通知，不等待页面渲染。'],
    ['generationSound', '生成完成提示音', '正文结束、空回复或意外截断会响，手动停止静音。前台可用，日常点击可解锁声音'],
];

export function mountSoundControls(controls, { settings, onSettingChange, resourceOptions }, createButton) {
    const select = document.createElement('select');
    select.className = 'cla-sound-select'; select.setAttribute('aria-label', '提示音类型');
    for (const [value, label] of [['soft', '柔和双音'], ['bell', '清铃'], ['short', '短提示'], ['chime', '轻快三音']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
    }
    select.value = settings.generationSoundPreset ?? 'soft';
    select.addEventListener('change', async () => {
        const previous = settings.generationSoundPreset ?? 'soft'; select.disabled = true;
        try { await onSettingChange('generationSoundPreset', select.value); }
        catch (error) { select.value = previous; globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速'); }
        finally { select.disabled = false; }
    });
    const preview = createButton('试听', 'fa-solid fa-volume-low', async () => {
        if (settings.generationSound !== true) {
            globalThis.toastr?.info?.('请先开启「生成完成提示音」。', 'CloudMoon · 云月 · 加速');
            return;
        }
        const ready = await resourceOptions.previewGenerationSound();
        if (!ready) globalThis.toastr?.info?.('浏览器暂时未允许声音，请在当前页面再点一次试听；静音或后台限制也可能影响播放。', 'CloudMoon · 云月 · 加速');
    }, 'cla-feature-action');
    preview.setAttribute('aria-label', '试听提示音');
    const volumeLabel = document.createElement('label'); volumeLabel.className = 'cla-sound-volume';
    const volume = document.createElement('input'); volume.type = 'range';
    volume.min = '0'; volume.max = '100'; volume.step = '1';
    volume.value = String(settings.generationSoundVolume ?? 100);
    volume.setAttribute('aria-label', '提示音音量');
    const value = document.createElement('output');
    const updateVolume = () => { value.textContent = `${volume.value}%`; volume.setAttribute('aria-valuetext', `${volume.value}%`); };
    updateVolume(); volume.addEventListener('input', updateVolume);
    volume.addEventListener('change', async () => {
        const previous = settings.generationSoundVolume ?? 100; volume.disabled = true;
        try { await onSettingChange('generationSoundVolume', Number(volume.value)); }
        catch (error) { volume.value = String(previous); updateVolume(); globalThis.toastr?.error?.(error.message, 'CloudMoon · 云月 · 加速'); }
        finally { volume.disabled = false; }
    });
    volumeLabel.append(document.createTextNode('音量'), volume, value);
    controls.append(select, preview, volumeLabel);
}
