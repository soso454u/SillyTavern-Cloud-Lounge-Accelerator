# CloudMoon · 云月 · 加速

给 SillyTavern 用的加载与操作优化插件。长聊天少一点卡顿，预设和正则更好整理，也能管理角色卡、世界书和聊天文件。云端、本地和手机都能用。

## 安装

在 **酒馆 → 扩展 → 安装扩展** 粘贴下面的地址，安装后刷新页面。

```text
https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator
```

有服务器权限、想使用页面静态缓存和服务器资源管理时，按[完整安装教程](docs/完整使用教程.md#二一键安装完整增强)安装服务端，再重启酒馆。页面缓存需要 HTTPS 或 localhost。

[下载仓库 ZIP](https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/archive/refs/heads/main.zip) · ZIP 用于手动部署，平时推荐上面的扩展安装方式。

## 开始使用

1. 打开 **扩展设置 → CloudMoon · 云月 · 加速**，在「常用」查看优化开关。
2. 在「聊天显示」调整每页聊天和世界书条目数量。旧消息点「显示更多」查看，不会删掉历史，也不减少发给模型的上下文。
3. 在「小功能」选择需要的工具；角色卡、世界书、资源管理和条目转移入口都在底部折叠分组里。

## 主要功能

- **页面与聊天优化** · 缓存程序资源、分页显示长聊天，减少复杂消息和流式渲染带来的卡顿；页面静态缓存需完整安装。
- **预设管理** · 分类折叠、搜索、长按多选、批量移动与开关，也能切回原始顺序。
- **正则管理** · 分组、筛选、多选与批量操作，分类不改变执行顺序。
- **连接小工具** · 自动连接 API、切预设保留连接，回显用过的模型列表。
- **条目转移** · 双栏查看、复制和移动世界书、正则与预设条目。
- **资源管理** · 预览角色卡、阅读聊天，搜索和整理文件；服务器资源需完整安装，并受账号权限限制。
- **可选小功能** · 生成完成提示音、系统通知、快速导出等，按需开启。通知需要浏览器授权，页面休眠或关闭后不保证送达。

## 页面导览

当前插件面板的本地演示，每张可单独用于发帖。[下载全套介绍图](assets/cloudmoon-feature-guide.zip)

![页面与聊天优化](assets/feature-guide/01-performance.png)

![聊天显示](assets/feature-guide/02-chat-display.png)

![预设、正则与连接工具](assets/feature-guide/03-tools.png)

![资源管理与条目转移入口](assets/feature-guide/04-management.png)

## 更新与更多说明

在酒馆扩展管理器中更新，完成后刷新页面。完整安装用户重新执行安装命令，再重启酒馆；全局扩展需要管理员账号更新。

更多用法见插件面板「说明书」。遇到显示异常可先点「常用 → 修复插件」。页面缓存不改变 AI 本身的生成速度，删除文件或移动条目前请核对目标。

[完整使用教程](docs/完整使用教程.md) · [历史长版 README](https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/blob/a07db18c15984723ed85a644a1da0b77ebbd0591/README.md) · [导出兼容说明](docs/导出优化兼容说明.md) · [更新记录](CHANGELOG.md)

作者：Selene海莉 · Discord @beauty_co

许可证：[AGPL-3.0-only](LICENSE)
