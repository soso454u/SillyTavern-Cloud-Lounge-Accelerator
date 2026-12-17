# CloudMoon · 云月 · 加速

给 SillyTavern 用的加载与操作优化插件。长聊天少一点卡顿，预设和正则更好整理，也能管理角色卡、世界书和聊天文件。云端、本地和手机都能用。

## 安装

### 方式一：只安装扩展

在 **酒馆 → 扩展 → 安装扩展** 粘贴下面的地址，安装后刷新页面。

```text
https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator
```

### 方式二：一键完整安装（扩展 + 服务端）

有酒馆目录或服务器操作权限时，选择完整安装，可使用页面静态缓存、服务端性能选项和服务器资源管理。**已经安装扩展也可以执行，无需先卸载。**

先确认酒馆能正常运行，环境中已安装 **Git 和 Node.js 20+**。下面的路径都是示例，请改成自己的**酒馆根目录**，也就是直接包含 `server.js`、`package.json` 和 `config.yaml` 的文件夹。

#### Linux / VPS / 1Panel

在服务器终端执行：

```bash
cd /root/SillyTavern
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash
```

1Panel / Docker 用户请在**酒馆容器内的终端**执行，把第一行换成容器内的酒馆目录。安装完成后，按原来的部署方式重启酒馆服务或容器。

#### Android / Termux

在 **Termux** 中执行：

```bash
pkg install git curl -y
cd ~/SillyTavern
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash
```

安装完成后，停止原来的酒馆进程，再启动：

```bash
cd ~/SillyTavern
bash start.sh
```

#### Mac / 终端

打开「终端」执行：

```bash
cd ~/SillyTavern
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash
```

安装完成后，停止原来的酒馆进程，再启动：

```bash
cd ~/SillyTavern
./start.sh
```

#### Windows / PowerShell

打开 **PowerShell**，将最后的路径改成自己的酒馆根目录，然后执行：

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.ps1'))) -SillyTavernRoot 'D:\SillyTavern\SillyTavern'
```

安装完成后，关闭原来的酒馆运行窗口，再双击酒馆根目录里的 `Start.bat`。

#### 可选 · 连同后台推送一起安装

适用于已开通酒馆账户的 SillyTavern 1.19.1（`82b64a45c`）。在酒馆根目录执行，把 `admin@example.org` 换成管理员联系邮箱或 HTTPS 联系地址。脚本会安装推送依赖，生成或复用密钥，备份并修改匹配的原生生成路由。普通安装不执行这些步骤。

```bash
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash -s -- --web-push admin@example.org
```

Windows 在上面的 PowerShell 安装命令末尾加 `-WebPush 'admin@example.org'`。重启酒馆后从 HTTPS 页面登录，在「小功能 → 生成完成系统通知」打开开关，点击「启用本机后台推送」。[查看适用条件和一键回退](docs/web-push.md)。

#### 安装后确认

1. 安装器提示完成后，**手动重启酒馆，再刷新浏览器页面**；安装器不会替你重启。
2. 打开「扩展设置 → CloudMoon · 云月 · 加速」，在「常用 → 高级信息」查看版本与服务端状态。若仍显示「仅 UI 模式」，先确认重启的是刚安装插件的那个酒馆。
3. 页面静态缓存需要 **HTTPS 或 localhost**；没有这个条件，其他前端功能仍可使用。

一键安装会安装或更新扩展与服务端插件，自动启用服务端插件及聊天保存上传压缩；需要修改配置时先备份。HTTP Keep-Alive 和角色卡懒加载保持原值，可在面板按需调整。以后更新时重新执行对应平台的安装命令，再重启酒馆即可。

自定义路径、手动补装和卸载见[完整使用教程](docs/完整使用教程.md)。

[下载仓库 ZIP](https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/archive/refs/heads/main.zip) · ZIP 用于手动部署，平时推荐上面的扩展安装或一键完整安装方式。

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
- **可选小功能** · 空回自动 Roll（可填重试次数）、生成完成提示音、系统通知、快速导出等，按需开启。本地通知需要页面继续运行。可另行配置[Web Push 后台完成通知](docs/web-push.md)，需要酒馆 1.19.1 可选补丁、登录账户、持久化密钥和设备订阅。
- **ChatGuard 聊天安全保护** · 默认关闭的原始聊天本地快照、保存后读取校验、版本冲突保留和 JSONL 手动恢复；不自动覆盖服务器。查看[使用与回退说明](docs/chat-guard.md)及[原生风险边界](docs/chat-guard-audit.md)。

## 页面导览

当前插件面板的本地演示，每张可单独用于发帖。[下载全套介绍图](assets/cloudmoon-feature-guide.zip)

![页面与聊天优化](assets/feature-guide/01-performance.png)

![聊天显示](assets/feature-guide/02-chat-display.png)

![预设、正则与连接工具](assets/feature-guide/03-tools.png)

![资源管理与条目转移入口](assets/feature-guide/04-management.png)

## 本地测试

使用 Node.js 20 或更高版本，在仓库目录运行 `npm ci`。执行 `npm test` 可检查构建产物并运行 Node 测试。

浏览器测试使用本地模拟酒馆页面。首次运行前执行 `npx playwright install chromium`，或将环境变量 `CLA_BROWSER_EXECUTABLE` 设为已安装的 Chrome 可执行文件路径。随后运行 `npm run test:browser`，验证桌面和移动端模拟页面。

## 更新与更多说明

在酒馆扩展管理器中更新，完成后刷新页面。完整安装用户重新执行安装命令，再重启酒馆；全局扩展需要管理员账号更新。

更多用法见插件面板「说明书」。遇到显示异常可先点「常用 → 修复插件」。页面缓存不改变 AI 本身的生成速度，删除文件或移动条目前请核对目标。

[完整使用教程](docs/完整使用教程.md) · [历史长版 README](https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/blob/a07db18c15984723ed85a644a1da0b77ebbd0591/README.md) · [导出兼容说明](docs/导出优化兼容说明.md) · [更新记录](CHANGELOG.md)

作者：Selene海莉 · Discord @beauty_co

许可证：[AGPL-3.0-only](LICENSE)
