# CloudMoon 工程架构与回归基线

## 2.8.11 预设切换与设置传输

分组缓存只留当前和上一次的布局。每次读取都对照预设与角色、分组配置、条目标识和顺序、名称、标记及正文是否为空。搜索与编辑仍取当前正文。普通输入仅刷新正在编辑的草稿，重绘、切换模型和未完成的整表刷新优先。预览只在同一预设数组和模型内复用角色与文本完全匹配的短文本计数，过期任务不能更新界面。

与 2.8.10 对照，180 组合成布局输出一致。Node.js 24.15.0 下两份 1200 条的合成预设预先各计算一次，再交替查询布局 20 次，7 轮中位数由 16.92 ms 降至 0.39 ms，仅计布局缓存查询和必要的重建。模拟 100 条已跟踪的长文本占位行时，一次草稿编辑调用计数函数由 100 次降至 1 次。该数字不代表网络请求次数。

Chrome 触屏模拟使用 1.19.1 的原生列表代码和 600 条合成数据。四次交替切换保留四次原生列表渲染，云月重建分组一次，旧列表与行可回收。另用本机 HTTP 服务发送两份合成预设，验证 16 MiB 窗口的 Brotli 正文一致、仅读取一次、编码与模拟计时可见，320 px 宽度无横向溢出。

首次启动后沿用健康检查协商设置压缩，版本匹配且支持时才在注册地址启用。Worker 只记录首页导航产生的客户端标识，不响应导航。每个新页面最多分流一次符合原生格式的设置 POST。服务端在现有会话和 CSRF 中间件之后，仅把已验证的读取请求交给酒馆设置路由。沿用宿主的压缩依赖，Brotli 质量 4、窗口 16 MiB。完整响应流式返回，不存入缓存。静态缓存可独立交给浏览器。详情见[使用教程](docs/完整使用教程.md#启动设置自动压缩)。

独立接口异常后，Worker 暂停分流一分钟，有更长的 Retry-After 时按其要求等待。云月的元数据缓存只额外保存恢复时间戳，Worker 重启后仍可沿用。写入失败时保留内存中的等待时间。原生请求不排队。收到 401、403、407、429 或 Retry-After 时不重试。缺失路由、版本标识不符或取响应失败时最多回退一次。开始消费响应流后无法无损重放。静态 HEAD 探测遇到认证拒绝、限流或网络异常时跳过本次 Worker 更新。

隔离验证使用两版原生设置读取函数、Express 4.21.2 和压缩依赖 1.8.1，登录和 CSRF 由本机模拟。1.15.0 与 1.19.1 的合成完整响应均逐字节一致。Chrome 和 WebKit 分别验证首次原生、刷新分流、账户切换、同页再次读取、接口缺失回退及失败后直连原生。模拟 429 时检查压缩接口只收到一次请求，下一次刷新走原生，同时比对登录、生成、单聊和群聊保存、设置和预设保存的路径与请求体。未连接在线酒馆或真实账号。

在 1.15.0 和 1.19.1 的预设读取函数中用内存文件模拟同名等长编辑、删除和改名。名称和长度不变时正文可以不同。宿主没有在下载前提供覆盖当前账号、完整顺序和每份内容的版本清单。下载后再算摘要无法减少本次传输。复用旧响应还可能让未选中预设的后续写入覆盖新字段，因此不缓存设置响应。隔离切换与扩展字段保存检查均使用合成数据。

Node.js 24.15.0 下用 `--compare-windows` 测试 10 份合成预设，正文和名称共 10,486,476 B。五段各 1 MiB 的伪随机 Base64 内容依序重复一轮，质量 4 下窗口从 4 MiB 增至 16 MiB，压缩结果从 7,885,023 B 变为 3,942,572 B。改成相同内容紧邻排列则从 3,942,599 B 变为 3,942,619 B。两组均通过解压摘要核对。该对比只衡量模拟正文体积，未测线上反代或实际启动提速。

## 历史版本记录

2.8.10 移除预热与 Worker 对扩展管理写入的转发。旧页面的 WARM 消息只收到跳过回执。静态缓存未命中时使用原请求，后台按解压后的大小记账，小文件共享原来两份 16 MiB 响应的写入预算。启动优化直接返回登录、生成和聊天保存的原生请求结果。ChatGuard 保留事件快照，只有用户手动比较时才读取服务端聊天，不改写 getContext 或 saveChat。

本版构建检查、115 项针对性测试、Chrome 模拟桌面及移动启动、IndexedDB 合成聊天检查通过。隔离 Chrome 的本机 HTTP 服务在 Worker 接管后并发读取 12 个不同的 64 KiB 脚本，等缓存写入后重复读取。一次对照中 2.8.9 第二轮有 3 次网络请求，2.8.10 为 0 次。该样本未测完整酒馆启动耗时，不能推断线上 429 已解决。

2.8.9 的 onUpdate 取消旧页面待执行的预热。CacheController 收到 VERSION_SIGNATURE 回传的匹配版本后才允许预热。Worker 串行处理 WARM，最多发出 12 次请求，间隔至少 1 秒，遇到限流时把冷却截止时间保存在元数据缓存中。修复保留冷却记录，停用仍可清理。第三方扩展的 update 不再清空内置资源，版本签名变化仍会失效。按需请求独立于预热。

2.8.8 的启动采集仍由 StartupDiagnostics 管理。资源明细最多保留 1200 条本页路径，入口、语言文件与 APP_READY 区间在查看或复制时才计算。Worker 按客户端统计本次运行的静态命中，最多保留 24 个客户端。资源面板内的 ui/preset-archive 复用 ResourceClient。server/preset-archive 只处理当前账号 OpenAI 目录和独立归档子目录，复用资源路由的账号校验、单次计划与写入互斥，归档计划不能转用于删除。详见[启动与预设归档](docs/启动与预设归档-2.8.8.md)。

2.8.7 复用 StartupDiagnostics 的资源计时采集与生命周期。启动时只保留本次页面所需的入口路径、弱引用加载边界与设置保存线索，名称不写入报告。extension-timing、settings-footprint 和 ui/startup-details 随 memory-diagnostics 按需加载，复制与本机视图分离。使用说明和限制见[本机启动与体积排行](docs/本机启动排行-2.8.7.md)。

Node.js 24.15.0 中，64 个合成预设各有 160 万 ASCII 字符和 1,000 个数字字段，一次遍历计入全部 64 项，估算 102,583,408 字节，用时约 291 毫秒，期间 1 毫秒间隔的计时器执行 47 次。此测量仅代表本地按需统计，不能用于推断手机启动提速。首屏插件 JS 仍为两个文件，合计从 51,032 增至 51,271 字节。原生样本 1.15.0、1.19.1 的 OpenAI 索引构建和预设管理器方法在隔离环境通过合成名称映射验证。构建与产物检查、695 项 Node 测试、移动启动专项、生产包 Chrome 40 轮及 WebKit 10 轮启停通过，覆盖本机名称显示与复制脱敏。未在完整酒馆实例和手机真机上验证。

2.8.6 的启动诊断分为 fetch 响应头、Resource Timing 已完成传输和宿主事件区间。设置体积估算随 memory-diagnostics 按需加载。StartupOptimizer 只共享并发读取，CacheController 与 PerformanceConfigController 共享只读超时策略，服务端只合并正在进行的元数据读取。详细边界见[云端启动诊断与兼容性验证](docs/云端启动诊断-2.8.6.md)。分阶段回退时按需撤销对应源码和测试，运行构建重新生成 dist，保持版本标识一致。

2.8.5 移除服务端推送。Basic Auth 环境跳过自动缓存预热，预热遇到 401、403、429 时丢弃剩余队列。完整安装器调用 `scripts/restore-generation-route.mjs`，仅在酒馆 1.19.1 生成路由匹配旧补丁摘要时隔离反向应用补丁，校验原版摘要后原子还原。旧补丁文件只用于回退。密钥与订阅不再读取。iOS 角色替换兼容由 MobileInteractionGuard 绑定和清理。`empty-reply-retry` 取消本轮自动重试，不中止宿主生成。

2.8.1 验证通过构建检查与 688 项 Node 测试。Chrome 与 WebKit 2336 模拟桌面及触屏，使用替身 toast 检查取消和开关保留。移动测试页使用设备宽度，避免缩放导致触点偏离。Chrome 40 轮启停采样均为 14 个 JS 监听器、27 个节点，WebKit 10 轮通过。隔离环境使用 1.19.1 原版生成路由验证 Bash 一键安装、重复执行、冲突保护和回退。推送服务由本地模拟，Windows 和手机真机未验证。

以下为 2.8.0 基线。审查从默认分支 `main` 的 `d0f19cd` 开始，运行时代码截至 `dd82147`。开始时已跟踪文件无修改。此次没有改服务器协议、数据库结构、配置版本、依赖或发布版本。构建结果随各阶段提交，回退时按依赖逆序撤销并重新检查构建。

## 边界与数据流

`manifest.json` 让酒馆加载 `dist/index.js`。修改入口源码 `index.js` 后由 `scripts/build-client.mjs` 打包。浏览器依赖由入口注入，页面操作使用酒馆事件、上下文和原生 API。资源接口、推送确认和 Worker 脚本由独立服务端组件提供。下表的文件名通常省略 .js。

| 职责 | 原有耦合或风险 | 现在的入口、依赖和所有权 |
| --- | --- | --- |
| 激活与更新 | 启动事件可能重叠，停用未等待写盘 | `index` 持有运行实例、设置、调度和停用 Promise。`modules/deferred-runtime` 在 APP_READY 后装配依赖。`mini-features` 按配置和 `mini-feature-regions` 按需创建实例 |
| 聊天 | 分页、定位、Swipe、代码扫描共用优化器内部逻辑 | `chat-optimizer` 负责宿主事件、聊天标识和高亮队列。`chat-pagination` 管分页及原值恢复，`chat-swipe-guard` 管误触，`chat-generation-code` 管生成期高亮，`chat-code-scanner` 管扫描游标和分批执行 |
| 滚动 | 进入聊天与尺寸变化的条件相反，流式渲染单独监听手势 | `client-core` 提供 blocked / canFollow。`chat-scroll-activity` 提供手势和阅读器状态。`chat-positioning` 管初始定位与历史锚点，`chat-entry-layout` 观察晚到尺寸变化，`streaming-render-optimizer` 复用活动状态 |
| 资源 | 单一面板同时维护网络、列表、选择和弹窗 | `ui/resource-panel` 持有面板生命周期和当前操作。子视图只使用传入的状态与回调，网络边界在 `modules/resource-client`、`resource-native`、`resource-cache` |
| 生成反馈 | 声音实现与完成判断、通知交织 | `generation-feedback` 使用一个 `generation-completion-watcher` 会话，组合 `generation-sound`、`generation-notification`。`ios-generation-audio` 管受信手势解锁与前台恢复 |
| 存储 | 停用期间异步初始化或写入可能尚未结束 | `chat-guard` 协调 `chat-save-observer`、`chat-guard-core`、`chat-snapshot-model` 和 `chat-snapshot-store`。先让启动失效，再等待待写快照，最后关闭存储 |
| 设置和弹窗 | 开关默认值、显示逻辑分散，延迟弹窗可能在关闭后重新出现 | `settings` 归一化，`ui/mini-settings` 声明常用控件，`ui/panel` 管挂载和异步范围。`ui/advanced-panel`、诊断和手册保持延迟加载 |
| 交互和工具 | 通用拖动实现残留，局部异常会干扰同批启动 | `interaction-optimizer` 隔离各适配器。预设使用宿主排序、`preset-drag-guard`、`preset-entry-groups` 和 `preset-grouped-drag`。正则由 `regex-ui-adapter` / `regex-refresh` 维护。世界书保留原生交互与 `worldinfo-page-size` |
| 缓存及服务端 | 修复、注册和卸载可能交错 | `cache-controller` 串行改变 Worker 并通过 `worker-ownership` 核验归属。`repair` 协调停止和恢复。`server/index` 仍拥有路由装配，`server/worker-template`、`server/resource-*` 负责各自协议 |

其余独立能力包括 `auto-connect`、`connection-tools`、`transfer-tools`、`content-transfer`、`export-optimizer`、`empty-reply-retry`、`chat-history-batch`、`secret-key-batch`、`sent-prompt-total` 和预设 Token 预览。它们的启用条件由原有设置决定。不要让便利功能强制依赖三个性能开关。

## 启停和并发

1. SETTINGS_LOADED 后尽早设置原生聊天分页与代码高亮保护。APP_READY 后才按帧装配可选交互、扫描、流式、正则、小功能、缓存和面板。启动中复用同一个任务，更新后由新页面检查版本签名。
2. 工厂按需创建，配置变更调用 `configure`，首次启用调用 `start`。`MiniFeatures.apply` 串行处理目标配置，按 CONFIG_KEYS 比较相关值。正在关闭的同一功能需先等待释放。失败记录功能名并清理部分启动的实例。
3. 关闭时先废弃旧一代任务，撤销 DOM 注册和调度，等待同步及异步 `stop`，最后销毁调度器、释放运行实例。重复停用共享清理任务。无需等待无关下载，迟到的导入不能启动功能。模块有永久资源时由其所有者释放。
4. ChatGuard 普通历史仍按每个聊天保留最近两份。保护记录、草稿和恢复链遵循原有规则。页面突然被系统终止时不能保证异步任务全部完成。
5. 保留 `enabled`、`takeoverEnabled`、`adaptivePreviousChatTruncation`、`previousChatTruncation` 等历史输入的迁移逻辑。区分默认开启项与显式 true 才开启的功能。仅版本变化无需上传完整设置。保留 iOS Basic Auth 环境的缓存降级。

## 谁能改变聊天位置

| 场景 | 处理 |
| --- | --- |
| 原生自动滚动开启或状态未知 | 云月不主动跟随到底，保留宿主控制。历史分页只维护原消息相对位置 |
| 原生明确关闭 | 云月独立跟随允许、非 waifuMode、无用户操作且番茄阅读器未接管时才跟随 |
| 手动阅读、触摸惯性及阅读器接管 | 从共享活动源取消待执行定位。手指仍按住时 scrollend 不能提前解除保护。读取宿主的 `data-fq-scroll-owner` |
| 打开或切换聊天 | 先确认聊天标识、容器、期望尾消息和实际 DOM。进入时分次定位，支持尺寸观察时最多 3 秒，否则 1.1 秒。用户操作可提前取消 |
| 图片、富文本重排和视口变化 | 仅在有限窗口内观察容器和尾部最多 50 条消息。按动画帧合并，执行前复核权限和身份。键盘、地址栏变化沿用平台输入与视口处理 |
| 加载更早消息 | 开始分页时撤销初始定位，记录首条可见列表消息节点与坐标，按偏移差校正。兼容宿主延迟媒体加载，最长 1.4 秒释放。切换聊天、阅读器接管或节点脱离即放弃 |
| 生成、Swipe、停止 | 流式路径复用活动源，独立使用时保留监听回退。Swipe 保护只过滤短时间内符合误触特征的按钮事件。生成期间推迟代码处理，结束后分批恢复 |

## 资源面板的操作边界

- `resource-overview` 和 `resource-catalog` 提供总览及分类，`resource-files` 组织文件列表。`resource-selection` 维护批量选择，`resource-scroll` 保存锚点和无键回退，`resource-thumbnails` 限制缩略图并发为 2。
- `resource-details`、`resource-chat-reader`、`resource-diagnostics` 和 `resource-elements` 分别提供详情、聊天阅读、诊断和共用视图元素。
- `resource-operations` 负责文件操作与清理确认，`resource-cache-panel` 展示缓存操作。切页、关闭或替换操作后应取消请求或忽略过期结果。原生预检返回后还要检查当前操作是否有效。
- 预览、用户确认、计划校验、路径限制、身份及 CSRF 校验继续走原有链路。取消视图无法撤回服务端已经执行的操作。前端选择状态不构成删除授权。

## 声音与通知

完成识别和去重只在客户端共享会话内执行一次。通知与声音按独立开关执行，单个渠道异常单独记录。独立通知 Worker 仅处理本地通知点击。通知设置面板只读取本地权限，无需访问服务端。

## 已复现缺陷与处理

| 证据或触发条件 | 修复 |
| --- | --- |
| 原生关闭且云月跟随开启时，旧观察器注册成功，尺寸变化后的回调却要求原生开启。回归用例预期滚动 1 次，原实现为 0 次 | 注册与帧回调共用 canFollow。新增同长度聊天切换和旧帧失效用例 |
| 停用未等待 ChatGuard.stop，账户查询在停用后返回仍可能挂载钩子，已排队写入可能晚于关库 | 启动标记失效、等待快照队列和外层清理，快速重启复用停用屏障 |
| 延迟弹窗、资源总览请求和旧聊天的定位任务可能写回新视图 | 在异步返回处重新核实面板、请求及聊天归属 |
| 缓存修复失败可能跳过独立工具恢复，注册与卸载交错 | 串行处理 Worker 变更，在 finally 按当前启用状态恢复一次 |
| 正则集合投放区覆盖顶部排序目标 | 根据拖动来源安排投放区域，使用真实指针路径回归 |
| 过时的恢复按钮选择器及旧版嵌套预设断言与现有 UI 不符 | 测试使用可访问名称及当前平铺分组结构，保留顺序、内容和拖动行为断言 |

删除了入口不可达的抽屉动画、旧拖动适配器、sortable-bridge 和通用 drag-engine。替换仅覆盖废弃实现的测试，补测实际 Swipe 保护。保留原生排序、原生触摸和输入焦点处理。静态扫描遍历 Git 跟踪的 JS/MJS 文件，排除 dist，包含测试和脚本。按相对路径字面量导入去重，基线为 220 个文件、289 条边，现为 232 个文件、332 条边，两次均未发现环。该方法无法发现宿主事件、全局变量和运行时拼接的依赖。

## 性能证据

以下按各构建入口递归去重静态 JS 引用，计算磁盘字节，排除动态加载、样式和网络压缩。各行可能共享文件，不能相加推算网络耗时。

| 入口 | 基线文件数 / 字节 | 当前文件数 / 字节 |
| --- | ---: | ---: |
| index | 2 / 51,323 | 2 / 50,167 |
| deferred-runtime | 6 / 128,952 | 6 / 126,118 |
| resource-panel | 4 / 128,882 | 4 / 127,197 |

流式模块在共享活动源存在时省去一组 6 个手势监听。相同聊天的元数据事件避免重复扫描，列表实际重建仍重新处理。预设布局命中缓存时逐项比较相关字段，只序列化小型元数据，1200 行用例检查键长度。布局比较仍为线性操作。没有由包大小外推耗时或电量收益。

## 回归记录与功能清单

基线 `npm test` 通过 662 项，有 2 项缺少原生样本而跳过。补齐环境后，最终 `npm run build`、`npm run check:build` 和 `npm test` 通过，682 项通过，0 跳过。主浏览器归档测试和所有 `scripts/check-*.mjs` 专项均已执行，按脚本名共 23 个，包含 Node 行为验证和浏览器场景。不同引擎重复执行同一个脚本仅计一次。

| 保留能力 | 实际检查与边界 |
| --- | --- |
| 激活、更新、停用、快速开关、可选模块失败、旧配置迁移、缓存修复 | 单元测试及 client-bundle、mobile-startup、global-lifecycle。验证登录前后加载顺序、重复启停、停用中再激活、Worker 归属和修复失败恢复 |
| 角色、头像、聊天与历史 | character-flow 在 Chromium 和 WebKit 上运行原生函数及 EventEmitter，周边请求使用替身。另在临时酒馆用 Chromium 桌面与触屏视口各导入两张合成 JSON 角色卡，验证无需刷新即进入原生列表，通过点击或触摸切换两位角色并加载各自开场白。client-bundle 覆盖头像优先级、分页、编辑与重排。chat-history-batch 和 secret-key-batch 只使用测试数据 |
| 生成、异常重试、阅读及触摸 | native-streaming 使用上游源码验证正常、继续、Swipe，完成或停止以及普通或繁忙帧共 12 组。chat-interaction 覆盖复制、选择、流式扫描。ios-scroll 覆盖惯性、晚加载媒体、键盘与地址栏模拟。输入、阅读器接管和空回复重试另有单元测试 |
| 声音、通知、手册 | manual 检查原生弹窗、声音选项和停用。声音解锁、会话去重、本地通知和后台显示回退有单元测试 |
| 资源、正则、预设、世界书、迁移导出 | resource-management 用原生弹窗和隔离接口测试选择、权限、预览和删除流程。regex-collections、regex-operations、transfer-tools、export-optimization 与世界书分页单元测试覆盖各自功能 |
| 预设管理与大列表 | preset-entry-actions、preset-drag、preset-flat-layout、preset-grouped-drag、preset-performance 和 preset-entry-groups。600 / 1200 条目、20 轮生命周期，检查替换后的列表和分组可被回收。本地临时酒馆桌面和触屏导入 237 行，保留原生顺序与内容、15 个默认平铺分组 |
| 快照、冲突、失败与恢复 | chat-guard-storage 在 Chromium 与移动视口 WebKit 测试 IndexedDB、并发页面及 2000 条消息。单元测试模拟网络错误、断网、写入失败、保护与恢复。主脚本检查后台保存、逐字比对、预览及停用后快照保留 |

Chrome 159 的隔离页面重复激活、更新和停用 40 轮，每轮结束时测试跟踪的宿主监听、Observer 和面板均为零。CDP 在第 1、5、10、20、30、40 轮回收后采样，整页 JS 监听器均为 14，DOM 节点均为 26。V8 已用堆从 2,078,624 字节升至第 30 轮的 2,880,744 字节，第 40 轮为 2,880,856 字节。WebKit 主脚本通过 10 轮，未采集 CDP 堆数据。短期采样无法排除长会话泄漏。

### 环境和复现

- Node 24.15.0、仓库锁定的 esbuild 与 Playwright。主测试用 `CLA_RESTART_CYCLES=40 npm run test:browser` 和 `CLA_BROWSER=webkit npm run test:browser`。`CLA_BROWSER_EXECUTABLE` 如指定，必须匹配正在运行的引擎。manual 和 export-optimization 分别使用 `CLA_BROWSER_EXECUTABLE` 和 `CLA_WEBKIT_EXECUTABLE` 选择两个浏览器。
- 复测时 WebKit 2388 在无插件的单按钮页面也出现鼠标坐标偏移。通过 WebKit 2336 重跑主脚本、资源、分组拖动、手册和导出。主脚本按上游 Popup.show 的实际生命周期等待关闭，停用后验证弹窗消失。仅 DOMRect 高度比较允许小于 0.001 CSS 像素的浮点误差，阅读位置保持精确断言。手册的隔离页有资源 404 控制台输出，交互断言通过。
- 原生样本来自 SillyTavern 1.19.1。`CLA_NATIVE_PUBLIC` 和 `CLA_SILLYTAVERN_PUBLIC` 指向干净的 public 目录，`CLA_NATIVE_SCRIPT` 与 `CLA_SILLYTAVERN_SCRIPT` 指向其中的 script.js。依脚本要求提供 utils、openai、secrets、PromptManager 与样式路径。`CLOUDMOON_NATIVE_ROOT` 指向上游根目录，`CLOUDMOON_TEST_DEPENDENCIES` 提供隔离的格式解析依赖。
- `CLA_PRESET_LIFECYCLE=1 CLA_PRESET_EXPECT_OPTIMIZED=1 node scripts/check-preset-performance.mjs` 执行大列表检查。`check-preset-entry-groups.mjs` 需要 `CLA_TAVERN_URL` 指向可丢弃的本地实例，并通过 `CLA_PRESET_FIXTURE` 提供匹配分组的本地样本。临时实例使用 1.19.1 源码和已有 1.18.0 环境的依赖，未使用真实数据目录，浏览器外部请求被拦截。
- 仍需真机验证 iPhone Safari 与主屏 Web App 的键盘、前后台音频和系统内存回收。未接入真实推送供应商或生产云服务，未实测真实弱网、长期存储压力、全部主题及第三方扩展组合。WebKit 视口和触摸模拟不代表 iOS 真机。
