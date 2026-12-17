# CloudMoon 2.8.1 后台生成通知

本地通知和提示音可继续独立使用。Web Push 默认关闭，需管理员先部署，再由每台设备主动订阅。Web Push 只能通知服务器已经确认的回复。锁屏或切换应用导致连接中断时，酒馆仍可能停止生成。

## 支持范围

| 条件 | 2.8.1 的处理 |
| --- | --- |
| 酒馆 1.19.1，`82b64a45c`，安装下方补丁 | 支持 Chat Completions 的 OpenAI、Custom、OpenRouter，要求标准单选文本响应 |
| 普通回复、Swipe、重新生成、继续 | 只接受有实际正文、正常 stop 的回复，流式还须有完整的 SSE 结束事件 |
| quiet、impersonate、first_message、dryRun、多候选、结构化输出、工具调用、空回、长度截断或错误 | 不发送服务端成功通知 |
| Text Completions、其他厂商专用路由、其他酒馆版本、无补丁 | 未支持服务端完成判断。保留原有本地通知条件 |
| 设备 | HTTPS 下的 Chrome/FCM、Firefox 推送、Apple Web Push。推送地址只允许 fcm.googleapis.com、updates.push.services.mozilla.com 和 web.push.apple.com |
| 账户 | 必须启用酒馆账户并登录，保留 CSRF。仅反向代理密码或共用默认用户不能识别不同使用者 |

同一代回复只选用一种系统通知。本机已订阅且请求匹配时，保留提示音，由推送 Worker 显示系统通知，前台也可能看到这一条。未订阅的设备在页面还运行且失焦或隐藏时可用本地通知。已交给推送的回复即使投递失败也不会补发本地通知，以免重复。服务器确认上游完成不代表聊天已保存。

## 一键安装或更新

只需要普通通知的用户无需执行以下命令。服务器管理员需先确认酒馆 1.19.1 已成功启动过，有 Git、Node.js 20+ 和 npm，已配置 HTTPS、酒馆账户（`enableUserAccounts: true`）、登录密码和原生 CSRF 保护。使用单个酒馆进程，备份并停服后用运行酒馆的系统用户执行。脚本不会改变登录方式或自动重启服务。

进入酒馆根目录。把 `admin@example.org` 换成管理员的联系邮箱或公开的 HTTPS 联系地址，供推送服务商联系使用。不要填写密码、API Key 或含查询参数的地址。

**Linux、macOS、Termux、1Panel / Docker 容器内**

```bash
curl -fsSL https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.sh | bash -s -- --web-push admin@example.org
```

**Windows PowerShell**

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator/main/scripts/install.ps1'))) -WebPush 'admin@example.org'
```

安装器沿用原来的前后端更新和配置备份流程。仅指定推送选项时，才校验酒馆版本和原生文件摘要、在服务端插件中安装锁定的生产依赖、创建或复用推送密钥，并自动备份和应用补丁。相同补丁不会重复应用。版本不匹配、路由已自行修改或旧密钥损坏时停止，不会强制覆盖。原版路由备份位于 `.cloud-lounge-accelerator/backups/chat-completions.1.19.1.original.js`。

脚本从酒馆根目录的 `config.yaml` 读取 `dataRoot`，默认使用 `./data`，优先使用 `SILLYTAVERN_DATAROOT`。如果启动时传了 `--dataRoot`，请在运行安装器时用该环境变量指定同一绝对路径。自定义配置文件或全局模式请用下方手动步骤。容器重建须保留数据卷，重新安装丢失的插件和补丁。原有环境变量 `CLA_PUSH_SUBJECT` 优先于安装器保存的联系方式。

**重启酒馆后，每台设备只需在小功能里打开「生成完成系统通知」，点击「启用本机后台推送」并允许系统通知。** iPhone 请从主屏幕 Web App 进入。

## 手动部署（已一键安装可跳过）

1. 更新 UI 扩展和 `plugins/cloud-lounge-accelerator` 两份代码到 2.8.1。
2. 确认 Node.js 20+、HTTPS、酒馆 `enableServerPlugins: true`、`enableUserAccounts: true` 和原生 CSRF 保护。请在酒馆账户管理中妥善设置登录密码。使用单个酒馆服务进程。先备份配置和数据，停止服务。
3. 在酒馆根目录执行以下命令。把 `$PWD/data` 换成当前服务实际使用的私有 DATA_ROOT 绝对路径。用运行酒馆的系统用户执行，不要指向 public、扩展目录或 Git 仓库。部署脚本只需在服务端插件目录安装生产依赖。

```sh
PLUGIN=plugins/cloud-lounge-accelerator
npm ci --prefix "$PLUGIN" --omit=dev --ignore-scripts
node "$PLUGIN/scripts/init-web-push.mjs" "$PWD/data"
```

初始化只运行一次，已有密钥会拒绝覆盖。将 `CLA_PUSH_SUBJECT=mailto:admin@example.org` 中的地址换成管理员真实联系方式，写入酒馆服务的环境变量。使用容器时，把该变量加入容器配置，将 DATA_ROOT 挂载到持久卷，重建镜像时重新安装服务端依赖和匹配的补丁。只更新前端不会完成这些步骤。

4. 确认酒馆源码版本和工作区状态。仅在指定版本上手工应用补丁。若检查失败，请停下并核对版本和本地改动。

```sh
git rev-parse --short=9 HEAD
git status --short
PATCH=plugins/cloud-lounge-accelerator/patches/sillytavern/1.19.1-web-push.patch
git apply --check "$PATCH" && git apply "$PATCH"
```

5. 启动服务，重新登录并刷新页面。已登录会话可查看 `/api/plugins/cloud-lounge-accelerator/health` 的 `webPush.available` 和 `error`。旧服务端、依赖缺失、密钥错误或缺少补丁时按界面提示处理。无需给服务器增加入站推送端口，服务器要能通过 HTTPS 访问对应推送服务。

### 数据和密钥

- `DATA_ROOT/_cloudmoon-push/` 权限 0700，内含 `vapid.json`、`subscriptions.json` 和一键安装的 `contact.json`，文件权限 0600。Windows 通过 NTFS 访问控制保护新目录，已有目录权限过宽时停止。目录和文件不能是符号链接。请使用支持权限、硬链接和原子重命名的私有文件系统。密钥和订阅以私有文件保存，备份须加密并限制访问。不要把它们提交或粘贴进诊断信息。
- 升级、迁移和重建时保留整个目录。丢失密钥先从备份恢复。确需轮换时，先注销设备，停服，把旧密钥移到安全的离线备份位置，再运行初始化命令并重启。旧公钥对应的设备不会收到新推送，每台设备要重新点启用。
- 订阅按登录账户绑定，最多 16 台。接口仅返回设备摘要、绑定时间、失败状态和 VAPID 公钥。请勿在反代或调试工具记录订阅请求体。不要让多个实例并发写同一份文件。

## 设备操作

在「小功能 → 生成完成系统通知」打开总开关。点击「启用本机后台推送」，允许通知。只有显示「服务端可用」和「本机已订阅」才完成注册。「测试通知」只测试本地显示，「测试后台推送」经服务器发送。服务商接受请求后，专注模式、网络和系统权限仍可能影响横幅。

iPhone／iPad 需要 iOS／iPadOS 16.4 或更新版本。用 Safari 打开 HTTPS 酒馆，添加到主屏幕，从主屏幕启动 Web App 并在里面授权。普通 Safari 标签页不具备同样条件。详见 [Apple Web Push 说明](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)。

- 「取消本机订阅」删除本机服务端记录并取消浏览器订阅。「管理设备」可按设备摘要和日期逐台注销或确认注销全部设备。远程注销只删除服务端记录。切换共用浏览器的酒馆账户前先取消本机订阅。
- 权限撤销时在系统或站点设置恢复，再返回面板。若设备显示失效、密钥轮换、Worker 过旧或 404/410 清理后，更新扩展、刷新页面并重新启用。发生 429、网络超时或 5xx 时，在有效期内最多重试两次，长时间限流则停止。失败状态在面板同步时显示。
- 关闭通知总开关后，本页面的新生成不再请求推送。已发出的请求、其他仍开启的页面和已排队的系统通知可能继续送达。要彻底停收，请先注销设备。卸载前先注销全部设备，再关闭开关，移除下面的补丁和环境变量，最后按原教程卸载两端插件。可在浏览器站点设置中移除独立的 `dist/cloudmoon-notifications/` 注册，保留其他 Worker。

### 回退

需要彻底停收时先在设备管理中注销。停止酒馆，在酒馆根目录执行下方命令。它会校验并移除匹配的补丁，保留密钥、订阅和联系方式。升级酒馆前也应先回退。

```sh
node plugins/cloud-lounge-accelerator/scripts/setup-web-push.mjs --undo
```

使用旧版手动部署时也可以按下方方式回退。检查失败时保留现场，避免覆盖其他修改。

```sh
PATCH=plugins/cloud-lounge-accelerator/patches/sillytavern/1.19.1-web-push.patch
git apply -R --check "$PATCH" && git apply -R "$PATCH"
```

移除补丁后重启即可仅用本地通知，单独删除环境变量不会清除已保存的联系方式。如需回退插件，两端一起恢复到原版 2.7.2。保留私有目录以便恢复，无需清除酒馆数据。

## 确认机制与验证边界

在 [1.19.1 原生生成路由](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c/src/endpoints/backends/chat-completions.js) 中，流式请求通过 [forwardFetchResponse](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c/src/util.js) 直接转发。客户端断开也可能触发响应结束。官方插件 Router 没有对应的上游成功回调。

云月复用生成监听器，在原生 CHAT_COMPLETION_SETTINGS_READY 时随请求附上 ID 和时间，不上报完成。补丁仅向同进程插件提供已认证请求、原响应、取消信号及上游结果。非流式验证 JSON，流式增量检查正文、stop、[DONE]、上游 end 和解码完整性，两者都要求响应正常 finish。手动停止和断线在原生服务端可能都表现为 socket 中止，任一发生在确认之前都放弃成功推送。已确认之后的停止动作不能撤回已经发出的通知。

服务器在响应完成后异步处理，以账户和 ID 串行原子登记，1 小时有效，最多保留 4096 条有效记录，超限停止新增推送。只向仍有效的设备发送。推送有效期 120 秒，Worker 通过 IndexedDB 和通知 tag 去重，只打开同源酒馆根路径。这里没有持久投递队列，服务器在登记后、送达前崩溃可能漏发，重启不重播旧通知。非标准 SSE、单事件超过 65536 个字符、超过一小时的任务均可能不提醒。

### 2.8.0 测试记录

- 通过构建与产物检查、Node 测试和 Chrome 桌面及移动尺寸的模拟酒馆测试。未提供原生消息深度和 v1.35 预设的可选夹具时，对应两项跳过。
- 在 1.19.1 `82b64a45c` 源码副本上应用补丁、检查语法并反向移除。测试覆盖上游异常、客户端中止、空回、手动取消、SSE 拆包、重复及并发完成，以及密钥持久化、模拟登录与 CSRF、设备隔离、过期、失败和回退。
- `node scripts/check-web-push.mjs` 使用真实回环 HTTP、VAPID 签名加密、Chrome Service Worker、IndexedDB 和通知 API。模拟酒馆会话、模型流、设备订阅和推送服务投递，验证响应原样返回、显示调用成功、过期和重复消息不再显示。
- 未在实际部署的酒馆接入付费模型、真实推送网关或系统横幅。**真实 iPhone 主屏幕 PWA、Android 和桌面远程投递均未实测**。未做吞吐压测。真机验收需分别测试前台、切换应用、锁屏、主动停止和断网，确认每次成功最多一条、失败不报成功、点击回到酒馆。
