# 剧情选项交互调查与原生兼容检查

## 已确认的范围

本次检查用户提供的剧情选项脚本、工作区 `剧情选项-修复版.txt`，以及酒馆助手以下固定源码提交。

- `fed115be39bad0f033823c890dd4e9744f479783`，manifest 标记 4.12.2。
- `f6fe2e78ca1b7c07268834edcadb1232e3c59a09`，manifest 标记 4.12.3。

助手源码位于 [JS-Slash-Runner](https://github.com/N0VI028/JS-Slash-Runner)。用户实际安装的构建提交尚待确认。

## 剧情选项调用链

- `stPickChoiceDark` 从当前文档或可访问的父文档查找输入框，仅在文本变化且输入框可写时赋值，通过输入框所属文档的 Event 构造器派发一次 input。当前代码没有强制聚焦及重复 jQuery 派发。
- `stCopyChoiceDark` 优先使用当前 iframe 的 Clipboard API，失败后同步安装 copy 监听并执行 execCommand。finally 会移除监听，当前实现没有临时输入框。反馈定时器按按钮存放于 WeakMap，重复操作会清除前一次定时器。
- 主题函数只读取父页面计算样式，写入 iframe 内部组件变量。每个消息 iframe 会各自观察父页面 html 和 body 的主题属性，观察范围没有 subtree。多个 iframe 会增加主题变化时的读取工作量，源码本身不足以证明出现无限循环或点击后的长任务。
- 新提供的 HTML 在非 BFCache pagehide 时 disconnect 主题 Observer。是否存在移除 iframe 后仍被父页面 Observer 引用的情况，需要实际销毁路径的堆快照确认。不能据此断言整个页面失去交互的根因。

助手 `src/panel/render/Iframe.vue` 创建 `TH-message--` iframe，使用 Vue 生命周期管理 resize 监听、Blob URL 回收和代码块显示恢复。`src/iframe/predefine.js` 在 iframe pagehide 调用 eventClearAll。高度脚本使用 ResizeObserver 和 rAF 合并高度写入。上述路径未提供本次故障发生时的运行记录。

助手 `src/panel/component/Popup.vue` 使用 VueFinalModal，把 `.TH-popup` 全屏容器挂到 body，z-index 为 10000，内部为 role=dialog，关闭函数将 visible 设为 false。剧情选项的两个处理函数均没有创建或关闭该组件的调用。仅发现全屏容器，无法证明不可见残留，也无法证明 focus trap 未释放。

隔离 Chromium 中运行工作区 HTML 的三个同源 iframe，填写、execCommand 复制回退后父页面按钮仍可点击，未出现页面脚本异常。该夹具没有加载完整酒馆助手，不能替代实际故障环境验证。新提供 HTML 的样式及 pagehide 清理差异未在此夹具中实测。

## 独立补丁与适用范围

用户已排查确认故障与酒馆助手有关。已提供独立的 `modules/tavern-helper-choice-guard.js`，通过「小功能 → 酒馆助手正则美化交互修复」主动开启，默认关闭。

该模块只处理 `.TH-popup` 中存在 `role=dialog`、`aria-modal=true`，且整个根容器计算 opacity 严格为 0 的情况。间隔 900ms 二次核验，并排除运行中的动画后，为该容器及其后代暂时禁用 pointer-events。它保留原 DOM 和助手自身关闭、焦点管理流程。恢复可见或开始动画时撤回覆盖。正常可见弹窗、其他插件弹窗和 opacity 接近 0 的弹窗均不会被解除。

这是针对透明残留点击层的有限补丁。用户环境中的具体阻塞机制仍未通过运行记录确认，不能承诺解决所有助手交互故障。补丁没有改写剧情选项函数、父页面主题 Observer、Clipboard API 或助手内部事件。

模块复用 MiniFeatures 按需加载与停用机制。自身仅初次查找助手弹窗、观察 body 直接子节点和已识别助手容器的属性，没有持续轮询、全页面 subtree 扫描、全局事件拦截或 iframe 引用。关闭开关同步 stop，移除自身样式、标记、Observer、监听和待执行定时器。stop、destroy 可重复执行，插件停用／卸载自动 stop。

独立 Chromium 补丁夹具已验证透明层后代的点击穿透、可见弹窗恢复、延迟开场动画保护、重复启动、关闭后原始 pointer-events 恢复、重启及移除容器后的引用清理。真实用户酒馆中的复制／填入后交互仍需实测。

## 关闭和彻底卸载

关闭「酒馆助手正则美化交互修复」即可恢复原始行为。彻底删除源码时，先关闭开关，再删除模块文件、`modules/deferred-runtime.js` 中同名 factory、`settings.js` 中默认值及规范化项、`ui/panel.js` 开关、`ui/manual.js` 和 README 说明。清理 `test/mini-features.test.js`、`test/client-core.test.js`、`test/client-bundle.test.js` 的对应引用及 `scripts/check-tavern-helper-choice.mjs`，最后运行 `npm run build` 清除旧发布分块。无需删除共用生命周期或其他功能。旧设置会在规范化时自然丢弃，没有自动删除文件机制。

## 待补运行证据

继续定位需要故障发生时的助手版本、浏览器控制台异常，以及 `.TH-popup`、原生 open dialog 和 inert 元素的实际 DOM 状态。若怀疑长任务，还需要覆盖点击前后的短时 Performance 记录。优先检查点击命中元素、弹窗可见状态、焦点所在文档和主线程调用栈，再决定修复位置。

## SillyTavern 兼容修改

入口 `index.js` 将可选辅助函数 refreshSwipeButtons、scrollChatToBottom 从具名导入改为命名空间读取与函数检测。缺失时向 ChatOptimizer 传 null，其已有可选调用继续工作，避免因缺少单个导出而使整个扩展在模块链接阶段失败。现有 API 可用时传入原函数。

核对 1.19.0 与 1.19.1 标签的 public/script.js、scripts/world-info.js、scripts/extensions.js、scripts/power-user.js 和 scripts/events.js，所查五个文件在两个标签中逐字节相同。世界书已有分页与批量追加，扩展加载已有 Promise.allSettled；CloudMoon 没有在本次检查中发现可据此安全取消的重复实现，所以没有仅凭版本号停用现有优化，也没有应用仓库里的原生可选补丁。

验证范围为启动生命周期 13 项、1.18.0／1.19.0／1.19.1 原生 StreamingProcessor 各 12 种夹具组合。流式夹具统一使用 1.19.1 utils.js 的 Stopwatch，覆盖 normal、continue、swipe、完成、停止和忙帧下的最终数据及方法恢复。以上均为隔离验证，尚未实测三个版本完整酒馆安装环境，不能据此宣称全部功能已兼容。

## 本轮涉及文件

- `index.js`，可选 API 检测。
- `test/startup-lifecycle.test.js`，缺少辅助导出时的启动与停用检查。
- `dist/`，通过既有构建脚本生成的客户端产物。
- `CHANGELOG.md` 和本文，记录实际结论及验证范围。

后端、助手本体、剧情选项 HTML、聊天及角色等用户数据没有修改。
