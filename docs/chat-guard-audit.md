# ChatGuard 阶段一：原生风险与保护边界审查

审查基线：CloudMoon `2649c6a`，SillyTavern 1.19.1 release 提交 `82b64a45c`。官方问题与 PR 状态通过 GitHub API 于 2026-12-13 核实。本文只记录已检查的事实，不把其他版本或未执行的环境测试写成已复现。

## 已确认的原生风险

### 1. 读取失败会进入空聊天初始化

- `public/script.js#getChat()` 请求 `/api/chats/get`。非 2xx、JSON 解析异常会进入 `catch`，但 `catch` 仍调用 `getChatResult()`。
- HTTP 200 的 `{}` 或其他非数组值会清空 `chat` 和 `chat_metadata`，生成新的 `integrity`，随后同样进入 `getChatResult()`。
- `getChatResult()` 在 `chat.length === 0` 时加入角色初始问候并调用 `saveChatConditional()`。
- 因此读取失败并不只影响显示；在加载前已清空内存聊天的情况下，存在把问候写回目标文件的路径。

对应官方资料：[Issue #5941](https://github.com/SillyTavern/SillyTavern/issues/5941)、[PR #5975](https://github.com/SillyTavern/SillyTavern/pull/5975)。审查时 #5975 仍以 `staging` 为目标且未合并，不能假设所有兼容版本都已修复。

### 2. 加载期间存在危险保存窗口

- `openCharacterChat()` 先清空聊天、设置目标文件名和空元数据，再等待读取。
- `saveChat()` 从当前全局 `chat`、`chat_metadata` 和角色目标文件构造整份 JSONL。
- 原生 integrity 标识是聊天身份，不是“已经加载完成”的状态，也不是文件修订版本。

对应官方资料：[PR #6078](https://github.com/SillyTavern/SillyTavern/pull/6078) 和 [PR #6103](https://github.com/SillyTavern/SillyTavern/pull/6103)。两者审查时均未合并；其实现分别增加加载中保存防护、请求代次与目标校验。CloudMoon 不把这些补丁自动安装到用户酒馆。

### 3. 缺失 integrity 可绕过旧版服务端检查

1.19.1 `src/endpoints/chats.js#trySaveChat()` 使用 `if (chatIntegritySlug && !await checkChatIntegrity(...))`。传入头缺失 integrity 时，已有文件即使带 integrity，也不会进入比较。旧聊天本身没有 integrity 时，原生检查也明确视为可保存。

[PR #6274](https://github.com/SillyTavern/SillyTavern/pull/6274) 改为始终调用检查，同时保留新文件和真正的旧聊天兼容行为；审查时该 PR 未合并。

### 4. 多设备是旧版本整文件覆盖问题

[Issue #5864](https://github.com/SillyTavern/SillyTavern/issues/5864) 记录了同一聊天在两个窗口打开后，旧内存数组整文件覆盖新消息的 lost-update 风险。相同 integrity 不能检测这种冲突。CloudMoon 不以消息数量判断胜负，不自动合并或覆盖，发现差异时保留两个版本并提示。

### 5. 保存 Promise 正常结束不等于保存成功

1.19.1 `saveChat()` 在请求失败或读取非 2xx 响应错误时，在内部 `catch` 中记录并显示错误，但不会继续抛出。`saveChatConditional()` 也可能在等待锁超时后直接返回。因此 ChatGuard 只有重新读取目标聊天，并逐字比对原始消息与元数据哈希后，才显示“已确认保存”。网络失败分为明确失败和结果未知，不自动重放请求。

## 响应和故障分类

| 情况 | ChatGuard 处理 |
| --- | --- |
| 403、408、429、500、502、503、504 | 不当作有效聊天；读取/保存状态失败或未知 |
| 断网、请求取消、超时、JSON 截断 | 不初始化或上传替代版本；保留现有恢复记录 |
| HTTP 200 `{}` | 旧版歧义错误，不作为空聊天 |
| HTTP 200 `[]` | 只视为“服务器返回了空数组”；与已有本地版本不同时保留冲突，不据此判定应覆盖 |
| 非空 JSONL 数组 | 保留原始消息及头元数据；身份不匹配则丢弃结果 |
| 服务器已写入但响应丢失 | 标记结果未知，允许手动检查；不自动重放 |
| 本地与服务器哈希不同 | 保留双方，提示冲突；不按消息数量选胜者 |

## CloudMoon 能可靠实现的范围

- 使用原生 `chat` 与 `chatMetadata` 对象，而非 DOM，保存完整消息、swipe、reasoning、`extra` 和扩展字段；仅递归剔除明确命名的凭据字段。
- 使用账户 handle 的 SHA-256、角色 avatar 文件名或稳定群组 ID、聊天文件名隔离 IndexedDB 数据；不使用角色数组下标作为身份。
- 事件驱动的合并写入、增量消息记录、周期性完整检查点、冲突及失败副本保护、容量上限、手动导出与清理。
- 对经 CloudMoon 包装观察到的 `SillyTavern.getContext().saveChat` 调用进行保存后读取校验；提供手动检查。其他原生内部保存不伪称已观察。
- 停用只释放监听、定时器、数据库连接与运行时引用，不删除既有备份。

## 无法仅靠前端可靠阻止的范围

扩展无法拦截原生模块内部所有 `saveChat()` / `saveGroupChat()` 调用，也不能在旧版原生清空聊天的同一同步步骤前可靠插入写保护。CloudMoon 自有 Express 插件路由只挂载在插件命名空间，不能在不修改原生路由的情况下守住 `/api/chats/save`。

因此第一阶段不全局劫持 `fetch`、不伪造保存成功、不自动调用保存，也不宣称已经彻底阻止原生危险写入。真正关闭这些路径需要合入 SillyTavern 官方修复，或单独审查并手动应用与具体版本匹配的补丁。CloudMoon 不自动修改原生源码。

## 隔离验证约定

后续测试只使用内存事件源、虚拟 IndexedDB、临时目录和虚构 JSONL。破坏性覆盖、乱序响应、配额失败及并发测试不得指向真实酒馆聊天文件。浏览器测试明确区分 Chromium 移动模拟、桌面 WebKit 与真实 iPhone PWA；未执行项在交付报告中列出。
