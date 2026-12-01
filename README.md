# 云酒馆加速器 2.3.10

用于云端和本地 SillyTavern，优化页面加载、长聊天和日常操作。安装后大部分功能自动运行。

## 有哪些功能

- **页面加速**：缓存程序资源，减少部分重复加载。
- **聊天优化**：消息分页、代码按需高亮，减少生成和滚动时的卡顿。
- **界面优化**：改善手机点按、拖拽和弹窗操作。
- **预设与正则管理**：分类折叠、搜索、多选和批量操作，支持 Token 预览。
- **实用工具**：自动连接 API、切换预设时保留连接、最近模型列表回显，以及聊天和密钥批量管理。
- **条目与文件管理**：转移世界书、正则和预设条目，查看文件、清理缓存和采集性能诊断。

## 安装

### 只安装扩展

在 SillyTavern「扩展 → 安装扩展」中粘贴：

```text
https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator
```

无需服务器权限，即可使用聊天、界面和小工具功能。

### 完整安装（扩展 + 服务端）

Linux / VPS / 1Panel / Mac / Android Termux：在 **SillyTavern 根目录**打开终端，执行：

```bash
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash
```

Windows PowerShell：修改下面的酒馆路径后执行：

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.ps1'))) -SillyTavernRoot 'D:\SillyTavern\SillyTavern'
```

安装完成后重启 SillyTavern。完整安装默认开启聊天保存上传压缩；页面静态缓存需要 HTTPS 或 localhost。

## 怎么用

打开「扩展设置 → 云酒馆加速器」：

- **常用**：开关主要优化功能，遇到显示异常可点击「修复插件」。
- **聊天显示**：调整每页消息和世界书条目数量。
- **小功能**：按需开启预设、正则、连接等工具，底部可打开资源管理。
- **条目转移**：在魔法棒菜单中打开，选择两侧内容后复制或移动。
- **高级信息**：遇到卡顿时记录 30 秒性能数据，再复制诊断。

页面缓存主要改善重复访问，不会缩短 AI 本身的生成时间。删除或批量操作前请核对所选内容。

## 更新与帮助

仅安装扩展时，在酒馆扩展管理器中更新；完整安装可重新执行上面的命令，再重启酒馆。多用户环境中的全局扩展需要管理员账号更新。

- [完整使用教程](docs/完整使用教程.md)：各平台安装、更新、卸载和常见问题。
- [更新记录](CHANGELOG.md)
- [开发与维护文档](docs/)

许可证：[AGPL-3.0-only](LICENSE)。
