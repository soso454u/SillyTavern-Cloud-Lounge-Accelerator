# ChatGuard 原生补丁审查区

这些文件**不会由 CloudMoon 安装器自动应用**，当前也未修改任何 SillyTavern 原生源码或用户生产环境。

## `sillytavern-1.19.1-integrity.patch`

- 适用基线：SillyTavern 1.19.1 release `82b64a45c` 的 `src/endpoints/chats.js`。
- 作用：已有聊天带 integrity，而传入保存头意外丢失 integrity 时，不再跳过校验。
- 保留行为：新文件、空文件、真正没有 integrity 的旧聊天仍由原生 `checkChatIntegrity()` 放行；不改变 `force` 参数，不绕过权限、CSRF 或路径校验。
- 边界：只关闭缺失 integrity 的绕过，不解决加载中保存、HTTP 200 `{}`、多设备修订冲突，也不等于完整 ChatGuard。
- 设计参考：官方 [PR #6274](https://github.com/SillyTavern/SillyTavern/pull/6274)，审查时未合并。

如管理员审查后决定手动应用，必须先备份并在隔离副本试跑：

```bash
cd /path/to/SillyTavern
git apply --check /path/to/cloud-lounge-accelerator/patches/chat-guard/sillytavern-1.19.1-integrity.patch
git apply /path/to/cloud-lounge-accelerator/patches/chat-guard/sillytavern-1.19.1-integrity.patch
```

回退：

```bash
git apply -R /path/to/cloud-lounge-accelerator/patches/chat-guard/sillytavern-1.19.1-integrity.patch
```

其他版本不得强行套用；优先使用酒馆官方已合并修复。应用或回退原生补丁后按管理员原有流程重启，并先用虚构聊天验证。

## 为什么没有其他“服务端防覆盖”代码

CloudMoon 服务端 `init(router)` 只注册 `/api/plugins/cloud-lounge-accelerator/*` 自有路由。它不能可靠拦截原生 `/api/chats/save` 和 `/api/chats/group/save`。在此架构下另写一套自动保存、强制覆盖或全局 Express 劫持，可能绕过原生完整性、权限与合法删楼，因此不实施。

读取失败和加载中保存需要前后端一起 fail-closed。官方 [PR #5975](https://github.com/SillyTavern/SillyTavern/pull/5975)、[PR #6103](https://github.com/SillyTavern/SillyTavern/pull/6103)、[PR #6078](https://github.com/SillyTavern/SillyTavern/pull/6078) 是审查起点，但彼此有重叠且审查时均未合并，本仓库不把多个冲突补丁拼成未经验证的组合。CloudMoon 当前提供本地恢复副本、保存后读取校验和冲突提示，不宣称替代这些原生修复。
