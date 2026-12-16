# 18. AI 执行引擎抽象（Engines）、微信双向收发闭环、全面去硬编码与 UI 美学升级规范

> **背景**：在 `docs/17` 跑通 `channels`、`memory`、`task-board` Actions 与 `loom-bot` 端到端链路后，真实使用中暴露出四个核心短板：
> 1. **模型选择割裂**：任务看板能动态下拉选模型，`loom-bot` 却退化为手写模型文本框；且 `loom-bot` 覆写 `DSH_HOME` 遮蔽了宿主机 `~/.dsh` 已配好的真实凭据；
> 2. **微信选上却收不到消息**：`channels` 新建微信默认 `receive: false`，却在内核里硬编码谎报 `capabilities.receive: true` 与 `status: "ready"`，导致 `loom-bot` 勾选微信后后台根本没启动 `getupdates` 轮询，且异常被静默吞掉；
> 3. **多处硬编码违背 Loom 设计美学**：`loom-bot` 硬编码 `["weixin", "qq"]`、硬编码 `["codex", "dsh"]`、硬编码 4 个协作插件徽章、偷偷用私有 `channel-defaults` 服务耦合 `channels`；`notification-center` 硬编码固定分类与 UTC 时区；
> 4. **UI 仍不够统一、优雅、合理**：多插件拿 `.lm-btn-primary` 充当 Tab 栏与操作按钮打架；`channels` 悬浮按钮割裂页面骨架；`loom-bot` 聊天区锁死在 `58vh` 小卡片里、不支持回车发送与 Markdown 排版、存在正文误翻译 Bug；`memory` 大文本框垂直傻堆且充斥内联 `style="..."`。
>
> 本规范从**微内核契约 → 插件解耦 → 设计系统原语 → 全插件界面**一次性治本，彻底落实 Loom「**万物皆插件 + 底层透明 + 克制优雅**」的架构与视觉美学。

---

## 一、微内核契约升级（`Tsutomu-miku/loom`）

### 1.1 新增一等公民：`engines`（AI 执行引擎与模型目录注册表）

与 `channels` 注册表完全同构（多插件可并行注册不同 AI 引擎，微内核零具体引擎实现，插件 `dispose` 自动注销），彻底消除各业务插件（`loom-bot`、`task-board`、未来插件）各自硬编码 Codex / DSH 与重复写模型发现逻辑的问题。

#### 类型定义（`control-plane/src/kernel/types.ts`）

```ts
export interface EngineReasoningOption {
  id: string;
  name: string;
}

export interface EngineModelDescriptor {
  id: string;                      // 如 "gpt-5.4"、"deepseek-official/deepseek-flash"
  name: string;                    // 人类可读展示名
  provider?: string;               // 可选分组/Provider，如 "openai"、"deepseek-official"
  isDefault?: boolean;
  efforts?: EngineReasoningOption[];
}

export interface EngineDescriptor {
  id: string;                      // 全局唯一引擎 ID，如 "codex"、"dsh"
  pluginId: string;                // 所属插件 ID（内核自动填充）
  name: string;                    // 如 "Codex"、"DSH"
  description?: string;
  status: "ready" | "unconfigured" | "unavailable" | "error";
  statusDetail?: string;
  defaultModel?: string;
  supportsResume?: boolean;
  supportsMcp?: boolean;
}

export interface EngineToolCallSummary {
  tool: string;
  action?: string;
  status?: string;
  runId?: string;
}

export interface EngineRunRequest {
  prompt: string;
  workdir: string;
  model?: string;
  reasoningEffort?: string;
  nativeSessionId?: string | null;
  mcpBridge?: McpBridgeConfig;     // 由调用方通过 ctx.createMcpBridge() 传入
  sandbox?: "read-only" | "workspace-write";
  // 仅限本机引擎。一次回调对应一条命令，只有明确返回 true 才允许执行。
  // 包含需脱敏内容、请求被取消或该轮已经结束时拒绝。远端总线不转发此回调。
  onCommandApproval?(
    request: { command: string; cwd: string },
    signal: AbortSignal,
  ): boolean | Promise<boolean>;
  signal: AbortSignal;
}

export interface EngineRunResult {
  ok: boolean;
  text: string;
  nativeSessionId?: string | null;
  tools?: EngineToolCallSummary[];
  errorCode?: string;
  errorMessage?: string;
}

export interface EngineRegistration {
  id: string;                      // /^[a-z][a-z0-9._-]{1,31}$/
  name: string;
  description?: string;
  supportsResume?: boolean;
  supportsMcp?: boolean;
  getStatus(): Pick<EngineDescriptor, "status" | "statusDetail" | "defaultModel">;
  listModels(options?: { refresh?: boolean; signal?: AbortSignal }): Promise<EngineModelDescriptor[]>;
  run(request: EngineRunRequest): Promise<EngineRunResult>;
  secrets?: readonly string[];
}

export interface Engines {
  list(): EngineDescriptor[];
  get(id: string): EngineDescriptor | undefined;
  listModels(id: string, options?: { refresh?: boolean; signal?: AbortSignal }): Promise<EngineModelDescriptor[]>;
  run(id: string, request: EngineRunRequest): Promise<EngineRunResult>;
}
```

#### `PluginContext` 新增贡献点
- `readonly engines: Engines;`
- `registerEngine(registration: EngineRegistration): () => void;`
- 生命周期与安全规则与 `ChannelRegistry` 保持 100% 一致：
  - 严格校验 `id` 格式与全局唯一性；
  - 插件 `dispose` 时自动清理其注册的所有引擎；
  - `engines.run()` 与 `engines.listModels()` 统一做输出与错误脱敏（结合所属插件 secrets 及 `mcpBridge?.env?.LOOM_TOKEN`），绝不泄露任何密钥。

### 1.2 补齐 `channels` 标准契约（消灭私有 `channel-defaults` 耦合与谎报 `receive`）

在 `control-plane/src/kernel/types.ts` 与 `control-plane/src/kernel/channels.ts` 中做向后兼容增强：

1. **`ChannelDescriptor` 增加可选 `receiveEnabled?: boolean`**（或通过 `capabilities.receive` 区分“平台支持接收”与“当前已开启入站监听”）：
   - 明确约定：
     - `capabilities.receive`: 表示该渠道类型**具备**双向接收能力（如微信 iLink、QQ Bot、OneBot 为 `true`，单向 Webhook 为 `false`）；
     - `receiveEnabled`: 实时反映该渠道账号当前**是否已开启入站监听**（由 `getStatus()` 返回 `{ status, statusDetail, receiveEnabled?: boolean }`，内核透传到 `ChannelDescriptor`）。
   - 同时保留 `emitInbound` 的安全校验：仅允许 `capabilities.receive === true` 且归属当前插件的渠道发射入站事件。
2. **`ChannelInboundMessage` 增加可选标准字段 `isDefaultConversation?: boolean`**：
   - 由渠道插件在 `emitInbound()` 时如实标注「该入站消息是否来自本渠道已绑定的默认私聊对象」（例如微信 iLink 扫码本人、QQ Bot 配对绑定的默认目标）；
   - `ChannelRegistry.emitInbound()` 校验并透传该布尔字段到 `channel.message.received` 事件负载；
   - **彻底废除 `channel-defaults` 私有服务**——任何渠道插件与任何消费者插件仅靠微内核标准事件契约即可协作！

---

## 二、新增独立插件：`ai-engines`（`loom-plugins/plugins/ai-engines/`）

将本机 AI 引擎发现、模型目录拉取与执行统一沉淀为独立基础设施插件，让 `loom-bot`、未来的工作流/自动化插件都能即插即用。

### 2.1 元信息与导航
- **`id`**：`ai-engines`
- **`name`**：`AI 引擎`（`en`: `AI Engines`）
- **侧栏入口**：`/p/ai-engines`（分组：`AI 协作`，`order: 35`，icon：`Cpu`）
- **定位**：
  - 自动探测本机已安装的 CLI 引擎（首批内置 **`codex`** 与 **`dsh`** 两个注册器，通过 `ctx.registerEngine()` 动态注册到微内核）；
  - 暴露标准 Actions：`ai-engines.list`（`read`）、`ai-engines.list_models`（`read`）；
  - 提供简洁直观的只读/配置状态页（展示每个引擎的就绪状态、CLI 版本、实时拉取到的模型列表与「刷新模型目录」按钮，以及可选的自定义额外模型补充）。

### 2.2 Codex 引擎实现细节
- **真实模型发现**：复用已验证的 `codex app-server --listen stdio://` JSON-RPC 协议（`initialize` → `initialized` → `model/list` 分页），带 15 秒内存缓存与强制 `refresh` 支持，返回全部非隐藏模型的 `id`、`name`（`displayName`）和 `efforts`（`supportedReasoningEfforts`）；
- **安全隔离执行**：保留 `loom-bot` 已验证通过的 `codex exec [--json] --sandbox read-only --skip-git-repo-check --ignore-user-config` + `-c mcp_servers.loom.*` 隔离挂载逻辑（绝不修改 `~/.codex/config.toml`），正确传递 `--model <id>` 与可选推理强度参数。

### 2.3 DSH 引擎实现细节（彻底修复 `DSH_HOME` 与默认 Provider Bug）
- **绝不覆盖用户真实 `DSH_HOME`**：
  - 保留宿主机环境中的 `HOME` 与 `DSH_HOME`（当未显式设 `DSH_HOME` 时，DSH 自动读取 `~/.dsh/.credentials.yaml` 与 `~/.dsh/profiles`）；
  - **禁止再写 `env.DSH_HOME = join(root, "dsh-state")`**！MCP 挂载与工具受限依然通过临时 `--patch <temp.json>` 覆写，运行结束即删临时文件，**零污染 `~/.dsh/` 原有配置**；
- **真实模型与默认 Provider 发现**：
  - 通过只读调用 `dsh --profile headless --dump-config`（及可选回退解析 `dsh --profile web --dump-config` / `~/.dsh/profiles/*/cordis*.yml` 中非密钥配置项）动态解析：
    1. 当前 `agent-default-model` 配置的真实默认 `provider`（如 `deepseek-official`）与 `model`（如 `deepseek-flash`）；
    2. Profile 中声明的其他可用 provider / model（若 Profile 仅声明默认模型，也至少返回该真实默认模型并标 `isDefault: true`，绝不再错误硬编码不存在的 `"deepseek"` provider）；
  - 按真实发现的 `provider` + `model` 构造 `agent-default-model` patch；
  - 严格隔离宿主 `LOOM_*` / `NASHUB_*` / `MULTICA_*` 环境变量（仅通过 `mcp-loom` patch 里的 `env` 传入受控 MCP 令牌）；
  - 在 QNAP 实机上验证 DSH 能真正读取 `~/.dsh/.credentials.yaml` 并产出真实回复！

---

## 三、彻底修通 `channels` 微信双向闭环与清理残留（`loom-plugins/plugins/channels/`）

1. **微信默认开启入站接收**：
   - 新建微信 iLink 渠道时默认 `receive: true`；
   - 微信扫码确认（`status === "confirmed"`）或完成激活消息（`activate`）时，若 `receive` 为 `false`，自动将其置为 `true` 并立即调用 `synchronize()` + `updateWorker()` 启动 `getupdates` 长轮询；
2. **如实上报入站监听状态**：
   - `getStatus()` 返回 `{ status, statusDetail, receiveEnabled: Boolean(account.receive) }`；
   - `channels` UI 卡片上**直接展示「入站接收」状态徽标与一键切换开关**（不用点进编辑弹窗翻找），并清晰显示「连接中 / 正在监听入站 / 未开启入站」及最近收/发时间；
3. **发射标准 `isDefaultConversation` 并移除私有 `channel-defaults` 服务**：
   - 微信 iLink：`isDefaultConversation: message.from_user_id === current.config.userId`；
   - QQ Bot / OneBot：匹配渠道已绑定的默认目标 openid / target 时 `isDefaultConversation: true`；
   - 删除 `ctx.provideService("channel-defaults", ...)`，并同步新增标准路由或 Action 供管理员/UI 一键启用指定渠道的入站监听（如 `POST /api/v1/p/channels/weixin/channels/:id` 或 `channels.set_receive`）；
4. **修复 `channels` 页面骨架**：
   - 改为标准统一结构：**顶部固定主标题 `通信渠道` + 副标题 → 标准 `.lm-tabs` 下划线 Tab（微信 / QQ / Webhook）→ 对应平台内容区（右上角放「+ 添加渠道」按钮）**，彻底消除悬浮无头按钮与跳变标题；
5. **QNAP 实机清理**：
   - 升级验证时，确认用户已绑定的「微信」渠道开启 `receive: true` 且实测长轮询处于活跃状态；清理之前验收残留的未绑定「临时二维码验收」条目。

---

## 四、全面去硬编码：`loom-bot` 与 `notification-center`

### 4.1 `loom-bot` 彻底去硬编码 + 满高现代对话体验（`loom-plugins/plugins/loom-bot/`）

1. **引擎与模型全部来自 `ctx.engines`（零硬编码）**：
   - 删除 `loom-bot/engine.mjs` 里重复造轮子的 Codex / DSH 启动代码与 `["codex", "dsh"]` 硬编码；
   - 运行时动态调用 `ctx.engines.list()` 获取所有可用引擎，调用 `ctx.engines.listModels(engineId)` 获取真实模型目录；
   - 若用户尚未安装 `ai-engines` 插件，页面给出清晰友好的引导提示（不崩溃）；
   - 会话设置与对话顶栏同时支持**下拉选择引擎 + 下拉选择真实模型**（带「刷新模型」按钮，支持「使用引擎默认模型」选项），彻底告别手写模型名；
   - `/engine <id>` 与 `/model <id>` 快捷指令动态校验已注册引擎列表。
2. **渠道接管彻底去平台硬编码 + 零黑盒诊断**：
   - 监听 `channel.message.received` 时，**彻底删除 `["weixin", "qq"].includes(event.platform)` 硬编码**，只要 `config.enabledChannels.includes(event.channelId)` 即可响应任意双向渠道；
   - 鉴权直接使用标准事件字段 `event.isDefaultConversation === true && config.allowDefault.includes(event.channelId)`（或命中 `allowedSenders`），**彻底删除 `ctx.getService("channel-defaults")`**；
   - 前端勾选启用某个渠道时：
     - 自动同步勾选「允许该渠道已绑定默认私聊」（可取消），避免用户漏勾；
     - 若该渠道 `receiveEnabled === false`，在行内醒目提示「该渠道尚未开启入站监听，微信/QQ 发消息不会触发 Bot」并提供直达 `/p/channels` 的按钮；
   - **彻底告别静默吞错**：
     - 入站消息处理失败（引擎报错、队列满、被白名单拦截、回发失败）全部记录结构化诊断状态（最近入站时间、最近被拒计数/原因、最近回复成功/失败时间与可读错误码），并在「渠道与安全」Tab 直观展示；
     - 当微信/QQ 收到消息但引擎执行失败时，向用户微信/QQ 回复一条简明可读的错误提示（脱敏，绝不沉默装死）。
3. **动态能力透明展示 + 本地化默认文案 + 修复正文误翻译 Bug**：
   - 「渠道与安全」页删除写死的 4 个“协作插件”徽章，改为动态展示「**已透明接入的 Loom 插件能力**」（实时从 Loom 目录读取全部已启用插件名 + Action 数量，一眼可见底层透明生效状态）；
   - 新建会话默认标题（`新对话` / `New conversation`）与默认 `SOUL` 人设根据界面语言合理适配（且保留用户自定义）；
   - **修复 `loom-bot/ui/entry.js` 中 `record.content.split("\n").map(t)` 会误翻译正文行的 Bug**（仅对已知错误码做本地化映射，绝不对正常回复正文逐行查翻译表！）。
4. **满高双栏现代对话工作区（`layout: "full"`）**：
   - `plugin.yaml` 中 `loom-bot.page` 声明 `layout: "full"`，彻底利用视口全部高度，告别 `max-height: 58vh` 逼仄小框；
   - 顶部紧凑工具条：页面标题 + 标准 `.lm-tabs` 下划线切换（`对话` / `人设与指令` / `渠道与安全`），在对话 Tab 保持满高无多余留白；
   - 左侧会话栏（固定宽度 `248px`，清爽列表 + 来源小徽标 + `[+ 新建对话]`）；
   - 右侧满高消息流：
     - 顶栏：会话标题 + **引擎下拉 + 模型下拉** + `[归档记忆并新开]` + `[删除]`；
     - 消息气泡采用 `.lm-prose` **安全轻量 Markdown 渲染**（支持标题、加粗、行内代码、围栏代码块、无序/有序列表、链接，严格防 XSS，绝不注入未转义 HTML）；
     - 折叠显示本次调用的 Loom MCP Actions 胶囊与醒目的待审批卡片；
     - 底部一体化输入栏：**`Enter` 发送、`Shift+Enter` 换行**，输入时自动撑高（限最大高度）。

### 4.2 `notification-center` 去硬编码（`loom-plugins/plugins/notification-center/`）
- **动态分类**：收件箱筛选与路由规则不再把分类写死为 5 个，默认内置常用分类（运维 / AI 协作 / 账单 / 审批 / 系统）的同时，自动纳入实际收到的任意自定义 `category`；
- **本地时区静默时段**：静默时段默认按**宿主机/浏览器本地时区**（如 `Asia/Shanghai`，UI 明确显示当前时区）起止并持久化时区标识，不再强迫用户自己心算减 8 小时换算 UTC（向后兼容旧配置）。

---

## 五、统一、克制、优雅的 UI 设计系统升级（`docs/15` 扩展落地）

### 5.1 宿主 `web/src/styles/primitives.css` 补齐核心原语（`Tsutomu-miku/loom`）

所有插件必须使用宿主以下标准原语，**禁止手写杂乱的内联 `style="..."`，禁止再拿 `.lm-btn-primary` 当 Tab 导航**：

1. **`.lm-tabs` & `.lm-tab`（统一底边框下划线 Tab 栏）**：
   - 底部 `1px solid var(--border-subtle)` 贯穿基线，Tab 项文字 `13px`，未选中 `--text-secondary`、悬浮 `--text-primary`、选中态（`aria-selected="true"` / `aria-pressed="true"` / `.is-active`）为 `--text-primary` + `font-weight: 600` + `2px solid var(--text-primary)` 底线；
   - 视觉上彻底区别于操作按钮（`.lm-btn` / `.lm-btn-primary`）。
2. **`.lm-segmented`（轻量分段筛选器）**：
   - 用于收件箱「未读 / 全部 / 已归档」等过滤切换，圆角浅底容器内嵌紧凑段项。
3. **`.lm-grid-2` / `.lm-grid-auto`（标准响应式两栏/自适应栅格）**：
   - 宽屏（`>= 860px`）自动两栏对齐（`gap: 16px`），窄屏自动折叠为单栏；用于 `memory` 的 `USER.md` / `MEMORY.md` 并排编辑、`loom-bot` 设置分组等。
4. **`.lm-banner`（统一页内反馈横幅）**：
   - 替代各插件裸奔无样式的 `<div role="status">`，统一圆角、内边距、图标/边框语义色（`.is-ok` / `.is-info` / `.is-warn` / `.is-error`）。
5. **`.lm-prose`（安全轻量 Markdown 排版样式）**：
   - 统一段落行高（`1.58`）、标题层级、列表缩进、行内 `code` 药丸底色、围栏 `pre > code` 等宽代码块容器（深/浅双主题高对比度、横向滚动不撑破布局）。
6. **`.lm-workspace`（标准满高双栏工作区原语）**：
   - 配合 `layout: "full"` 槽位，直接占满视口高度（`height: 100%; display: flex; flex-direction: column; min-height: 0`），消除无意义外层卡片套娃与底部黑块。

### 5.2 全插件视觉一致性统一清单（`loom-plugins`）

| 插件 | 必做视觉升级 |
|---|---|
| **`loom-bot`** | `layout: "full"` 满高双栏工作区；`.lm-tabs` 下划线导航；对话顶栏直接选引擎+模型；`.lm-prose` 安全 Markdown 渲染；`Enter` 发送 / `Shift+Enter` 换行；彻底修复正文误翻译 Bug |
| **`channels`** | 统一页面骨架（固定主标题「通信渠道」→ `.lm-tabs` 下划线 Tab：微信/QQ/Webhook → 内容区）；列表直接露出「入站接收」开关与状态；清除冗余 inline style |
| **`memory`** | `.lm-tabs` 下划线导航；核心记忆页在宽屏下用 `.lm-grid-2` 并排展示 `USER.md` 与 `MEMORY.md`；清除全部散落 `style="..."` 内联样式；状态提示改用 `.lm-banner` |
| **`notification-center`** | 迁移到 `.lm-tabs` 下划线主 Tab + `.lm-segmented` 筛选条；静默时段显示本地时区；状态提示改用 `.lm-banner` |
| **`docker-manager` / `subscriptions`** | 核对并对齐 `.lm-tabs` / `.lm-banner` / `.lm-grid-2` 间距与暗/浅双主题对比度，消除视觉割裂感 |

---

## 六、强制验收门禁（三仓自动化 + QNAP 实机闭环）

1. **自动化测试全绿**（`loom`、`loom-plugins`，以及 `dsh-task-board` 如联动微调则同步验证）：
   - `loom`：`EngineRegistry` 单测（注册/唯一性/列表/模型拉取/执行脱敏/`dispose` 自动注销）、`ChannelRegistry` 新增 `receiveEnabled` 与 `isDefaultConversation` 校验透传测试；
   - `loom-plugins`：
     - `ai-engines`：Codex `model/list` 发现测试、DSH `--dump-config` 解析测试与不覆写 `DSH_HOME` 断言；
     - `channels`：微信激活自动开启 `receive: true`、`getStatus().receiveEnabled` 如实反映、`emitInbound` 带 `isDefaultConversation`、无 `channel-defaults` 私有服务；
     - `loom-bot`：通过 `ctx.engines` 动态选引擎与模型、任意新平台（如自定义 `telegram` mock 渠道）入站触发（证明零平台硬编码）、入站未开启提示与错误诊断记录、Markdown 渲染防 XSS 且不误翻译正文；
     - `notification-center`：自定义分类与本地时区静默时段测试。
2. **QNAP 实机闭环验收（`http://192.0.2.10:3081/`，严守 `nas-ops` 红线不动 `media`/`music`/`mihomo`）**：
   - **模型选择实测**：在 `loom-bot` 下拉列表中真实拉出本机 Codex 模型列表与 DSH 默认/可用模型，**且真实跑通 Codex 与 DSH 两个基座各至少 1 条回复**（验证修复 `DSH_HOME` 后本机 `~/.dsh` 凭据实机生效！）；
   - **微信双向闭环实测**：用户已绑定的「微信」渠道开启 `receive: true`、清理「临时二维码验收」残留项、确认 `channels` 微信长轮询处于 `ready` 活跃监听状态且 `loom-bot` 显示该渠道为「已开启入站监听」；通过受控入站事件端到端验证 Bot 收到消息 → 生成回复 → 原路触发渠道发送并写入诊断状态；
   - **视觉美学门禁（Chromium 1440×900 & 1024×768 暗/浅双主题）**：
     - 全站零「拿实心主按钮当 Tab」、零 `channels` 悬浮无头按钮、零 `loom-bot` 底部黑洞/逼仄滚动箱、零裸文本状态条、零内联样式错位；
     - 附 **5~6 张 Chromium 实机截图**（满高 `loom-bot` 对话页含引擎/模型下拉与 Markdown 回复、`loom-bot` 渠道与安全页含动态已接入能力列表与入站诊断、重构后的 `channels` 下划线 Tab 页含入站开关、并排两栏的 `memory` 页、以及浅色主题抽检）。
