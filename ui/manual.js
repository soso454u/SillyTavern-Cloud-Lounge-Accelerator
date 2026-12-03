export const MANUAL = [
    ['想调哪里，点哪里', '「常用」里是页面、聊天和界面优化；「聊天显示」调整每页消息数；「小功能」里是分类、多选、连接、资源管理和条目转移。每个开关都可以单独关。'],
    ['角色卡快速导出', '先在原生角色编辑器保存，等保存完成，再开「小功能 → 导出性能优化 → 快速导出」。选 PNG 或 JSON 就好。这里导出服务器已保存的版本，不包含还没保存或还在保存的修改；需要带上当前修改时，请用酒馆原来的导出。'],
    ['世界书导出', '普通酒馆继续用世界书编辑器的原生导出，隐藏条目和其他分页也会带上。只有安装了可选的编辑器数据兼容补丁，云月才会优化当前完整数据；大文件按需交给 Worker，小文件直接导出。'],
    ['手机没有弹出下载？', '导出完成后点窗口里的「点这里下载」。iPhone 或内置浏览器有时需要再点一次，文件也可能在「文件 → 下载项」里哦。下载链接会保留一分钟，过期后重新准备即可。'],
    ['页面返回保护要不要开', '默认关着就好。它只兼容已验证的酒馆助手 4.12.2，不匹配会跳过，不会接管其他插件。'],
    ['生成完成提示音', '在「小功能」开启后，点一次「试听提示音」允许当前页面播放声音。正文结束、当前消息页面渲染稳定后会提示一次；停止、失败或切换聊天不提示。手机静音、后台休眠或浏览器限制可能导致无声；自定义页面里的异步任务不一定有完成事件。'],
    ['遇到卡顿或显示不对', '可以先关掉刚开的功能，再点「常用 → 修复插件」。需要排查时，用「高级信息」记录一次操作并复制诊断。请不要把密钥发出来呀。'],
];

export async function openManual() {
    const { Popup, POPUP_TYPE } = await import('../../../../popup.js');
    const body = document.createElement('div');
    body.className = 'cla-manual-content';
    const title = document.createElement('h3'); title.textContent = '简单说明书';
    const brand = document.createElement('small'); brand.textContent = 'CloudMoon · 云月 · 加速';
    body.append(title, brand);
    for (const [title, text] of MANUAL) {
        const heading = document.createElement('h4'); heading.textContent = title;
        const paragraph = document.createElement('p'); paragraph.textContent = text;
        body.append(heading, paragraph);
    }
    // Popup.show.text interpolates its second argument into a string. Pass
    // the actual DOM content through the native constructor instead.
    const popup = new Popup(body, POPUP_TYPE.TEXT, '', {
        okButton: '知道啦', leftAlign: true, allowVerticalScrolling: true,
    });
    popup.dlg.classList.add('cla-manual-popup');
    return popup.show();
}
