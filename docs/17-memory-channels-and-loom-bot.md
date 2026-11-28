# 17. 插件底层透明、独立长期记忆（Memory）、统一渠道（Channels）与 Loom Bot 架构规范

> **设计背景**：Loom 的核心设计理念之一是**「插件底层透明」**——任何已安装的插件，其核心能力都应通过统一契约暴露给全平台与 AI Agent，而不是被锁死在各自的 Web 页面里。
>
> 在 `docs/16` 完成通信渠道与通知中心解耦的基础上，本规范完成四项关键收敛与跃升：
> 1. **微内核极薄增强**：新增可选的 `MemoryService` 契约，以及面向本机插件的**受控 MCP 桥接能力（`ctx.createMcpBridge`）**，并优化 `loom mcp` 的 `invoke_action` 短等待体验，让 AI 基座零配置、安全透明地调用全平台所有插件；
> 2. **渠道收敛（`channels`）**：将 `channel-weixin`、`channel-qq`、`channel-webhook` 合并为 **1 个统一的 `channels`（通信渠道）插件**，减少侧栏噪音，同时完全保留 `ctx.channels` 与 `channel.message.received` 解耦架构；
> 3. **独立长期记忆（`memory`）**：将长期记忆做成独立插件（`USER.md` / `MEMORY.md` / 每日情景日志 + SQLite FTS5 中文友好检索），既通过 `MemoryService` 服务于 `loom-bot` 与 `task-board`，又通过 `memory.*` Actions 对全平台与外部 MCP 客户端透明开放；
> 4. **能力透明 + 个人 AI 伴侣（`task-board` 补齐 Actions + `loom-bot`）**：为 `dsh-task-board` 补齐标准 Loom Actions；新增 **`loom-bot`** 插件，串联微信/QQ/网页多端连续对话、Codex/DSH 双基座、`memory` 长期记忆以及全平台 Loom MCP 插件调用。

---

## 一、总体架构（四大正交基础插件 + 插件底层透明）

```mermaid
flowchart LR
  subgraph Entry["多端对话入口"]
    Web["Loom 网页端"]
    Ch["channels 插件：微信 / QQ / Webhook"]
  end

  subgraph Bot["loom-bot 插件（对话编排器）"]
    Orch["会话编排器：多端会话 · SOUL 人设 · 指令"]
    Eng["Codex / DSH 双基座（隔离沙箱）"]
    Orch <--> Eng
  end

  subgraph Kernel["Loom 微内核（插件底层透明层）"]
    Bus["服务与事件总线：channels · notify · memory"]
    MCP["内置 Loom MCP：catalog / describe / invoke"]
  end

  subgraph Plugins["所有能力插件（即装即用）"]
    Mem["memory 插件：USER · MEMORY · Daily · FTS5"]
    TB["task-board：任务看板 Actions"]
    NC["notification-center：收件箱 · 铃铛 · 路由"]
    Ops["docker-manager · subscriptions · 未来插件"]
  end

  Web & Ch <--> Orch
  Orch -. "自动召回 & 提炼" .-> Bus
  Bus <--> Mem
  Eng -- "自动挂载受控 loom mcp" --> MCP
  MCP -- "统一校验 · 脱敏 · 审计 · confirm 审批" --> Mem & TB & NC & Ops
```

### 双平面透明原则

| 平面 | 机制 | 适用场景 | 安全与解耦保证 |
|---|---|---|---|
| **Action / MCP 平面**（通用一等公民） | `ctx.registerAction()` + `loom mcp` | AI Agent（`loom-bot`、外部 Claude Code / Codex / DSH）与自动化工作流动态发现并调用**任意已安装插件** | 固定 5~6 元工具不撑爆上下文；统一 JSON Schema 校验、密钥脱敏、运行审计；`confirm` 高危动作强制走人工审批 |
| **Service / Event 平面**（高内聚协作） | `ctx.provideService()` / `ctx.getService()` / `ctx.channels` / `ctx.events` | 高频、强结构化的进程内协同（如 `notify`、`channels`、`memory`） | 微内核只保存极薄 TS 接口，零业务实现；调用方通过 `getService` 可选依赖、优雅降级 |

---

## 二、微内核增强（`Tsutomu-miku/loom`）

### 2.1 极薄 `MemoryService` 契约（`control-plane/src/kernel/types.ts`）

与 `NotifyService` 平级，微内核只定义契约类型，不内置存储实现：

```ts
export interface MemoryCoreDocs {
  user: string;
  memory: string;
  updatedAt: string;
}

export interface MemorySearchItem {
  id: string;
  kind: "core" | "daily" | "fact";
  title?: string;
  content: string;
  source?: string;
  tags?: string[];
  date?: string;        // YYYY-MM-DD（daily 场景）
  score?: number;
  createdAt: string;
}

export interface MemoryWriteInput {
  content: string;
  kind?: "daily" | "fact";
  target?: "daily" | "memory" | "user"; // 默认 "daily"
  title?: string;
  source?: string;      // 如 "loom-bot" | "task-board" | "manual"
  tags?: string[];
  dedupKey?: string;
}

export interface MemoryService {
  readCore(): Promise<MemoryCoreDocs>;
  search(
    query: string,
    options?: { limit?: number; tags?: string[]; source?: string },
  ): Promise<MemorySearchItem[]>;
  remember(
    input: MemoryWriteInput,
  ): Promise<{ id: string; deduplicated?: boolean }>;
  recentDaily(days?: number, limit?: number): Promise<MemorySearchItem[]>;
}
```

### 2.2 本机受控 MCP 桥接能力（`ctx.createMcpBridge`）

为支持 `loom-bot`（以及未来其他需要透明调用全平台能力的插件）**零手工配置**挂载本机 `loom mcp`，在 `PluginContext` 新增 `createMcpBridge` 方法：

```ts
export interface McpBridgeOptions {
  /** 是否允许调用 risk="write" 的动作；默认 true。risk="confirm" 永远走人工审批。 */
  allowWrite?: boolean;
  /** 可选按 tag 限权 */
  tags?: string[];
  /** 可选按 tool/plugin ID 白名单限权 */
  tools?: string[];
}

export interface McpBridgeConfig {
  command: string;              // 本机 Node 可执行文件（process.execPath）
  args: string[];               // [loomCliPath, "mcp"]
  env: Record<string, string>;  // { LOOM_API_URL, LOOM_TOKEN }
  dispose(): void;              // 主动吊销该临时 agent token
}

// PluginContext 新增：
createMcpBridge(options?: McpBridgeOptions): McpBridgeConfig;
```

#### 强制安全不变量
1. **永不提权（核心安全边界）**：`createMcpBridge` 签发的临时令牌身份固定为 `{ role: "agent", actor: "agent:plugin:<pluginId>", allow_write: options?.allowWrite ?? true, tags, tools }`，**绝不允许为 `human_admin`**。
   - `risk: "read"`：直接放行；
   - `risk: "write"`：当 `allowWrite: true`（默认）时放行；当 `allowWrite: false` 时 `hub.invoke()` 返回 `403`；
   - `risk: "confirm"`：在 `hub.ts` 中因 `role !== "human_admin"`，**即使请求携带 `confirmed: true` 也必然落入 `pending_approval`**，并触发 `core.approval.requested` 事件通知管理员审批。
2. **仅限运行期内存/Store 临时凭据 + 自动脱敏与自动吊销**：
   - `Store` 新增运行期临时令牌注册与吊销方法（如 `registerEphemeralToken(token, identity)` / `revokeEphemeralToken(token)`，支持重启后自动失效，不写入 `profile.yaml`）；
   - 每个临时令牌创建瞬间加入 `Hub` 共享 `Redactor`（确保该令牌绝不会出现在运行日志、错误信息、MCP 输出或聊天记录中）；
   - 调用 `bridge.dispose()` 或插件被 `dispose` / 重载时，内核自动吊销所有该插件名下的临时令牌。
3. **动态回环地址解析**：
   - `api.ts` / `index.ts` 在 Fastify 监听成功后将实际本机回环地址写入 `Hub`（例如监听 `0.0.0.0:3081` 或 `127.0.0.1:0` 实际端口 `P` 时，回环 URL 统一规范为 `http://127.0.0.1:<P>`），不依赖猜测 `config.port`，保证测试与生产一致可用。
   - `loomCliPath` 指向当前控制面已编译入口（`control-plane/dist/cli.js`，或在 tsx/源码测试环境下能可靠解析到可执行的 CLI 入口）。

### 2.3 `loom mcp` 的 `invoke_action` 短等待优化（`control-plane/src/protocol.ts` & `mcp.ts`）

- 当前 `POST /api/v1/actions/:fqn/invoke` 返回 `202` 与 `status: "queued"`，导致 LLM 每次调用毫秒级快动作（如 `memory.search`、`subscriptions.summary`、`task-board.list_cards`）都必须再多发一次 `get_run`；
- 优化方案（100% 向后兼容）：
  - 在 `invokeSchema` 增加可选字段 `wait_ms: z.number().int().min(0).max(30000).optional()`；
  - 在 `control-plane/src/mcp.ts` 处理 `invoke_action` 时：默认 `waitMs = args.wait_ms ?? 10000`；发往 HTTP API 前剥离 `wait_ms`（不破坏现有 HTTP 严格 schema）；
  - 若返回的 `run.status` 为 `"queued"` 或 `"running"` 且 `waitMs > 0`，MCP Server 在内部以轻量退避（如 `80ms → 150ms → 300ms`）轮询 `get_run` 直到：
    - 进入终态（`succeeded` / `failed` / `timed_out` / `rejected`）→ 直接返回完整 `run`（含 `result`）；
    - 进入 `pending_approval` → **立即返回**，不空等；
    - 超过 `waitMs` → 返回当前最新 `run`（LLM 可继续调用 `get_run` 跟踪长任务）。

---

## 三、插件一：统一通信渠道插件 `channels`（`loom-plugins/plugins/channels/`）

将原拆散的 `channel-weixin`、`channel-qq`、`channel-webhook` 合并为 **1 个插件**，兼顾侧栏简洁与架构解耦。

### 3.1 元信息与导航
- **`id`**：`channels`
- **`name`**：`通信渠道`（`en`: `Channels`）
- **侧栏入口**：仅占 **1 个入口** `/p/channels`（分组：`工具与集成` 或 `系统集成`，icon：`Radio` 或 `MessageSquare`）
- **页面结构（一屏三 Tab，严格遵守 `docs/15` `.lm-*` 原语）**：
  - **微信 Tab**：微信 iLink 扫码登录绑定（保留已验证的白底安静区 Canvas 二维码与过期刷新）、解绑、账号状态、入站 `getupdates` 长轮询开关、`[发送测试消息]`；
  - **QQ Tab**：管理多个 QQ 实例（官方 QQ Bot API 与 OneBot v11 / NapCatQQ）、OneBot 签名 Webhook 入站与 QQ Bot 接入、`[发送测试消息]`；
  - **Webhook Tab**：管理单向 HTTP 推送目标（WxPusher / PushPlus / Server酱³、企业微信应用含自定义 `baseUrl`、飞书 Webhook、通用 JSON Webhook）、`[发送测试消息]`。

### 3.2 渠道 ID 兼容性与 Actions
- **渠道 ID 前缀保持完全不变**：`weixin:<id>`、`qq:<id>`、`webhook:<id>`，确保 `notification-center` 已保存的路由规则零修改无缝衔接。
- **保留双向契约**：微信与 QQ 启用入站后调用 `ctx.channels.emitInbound(...)` 发射标准事件 `channel.message.received`，供 `loom-bot` 直接消费。
- **标准 Actions**：
  - `channels.list`（`read`）：列出已配置渠道及其状态与收发能力；
  - `channels.send`（`write`）：向指定 `channelId` 发送文本/标题消息（支持可选 `conversationId` / `replyTo`）；
  - `channels.test`（`write`）：向指定渠道发送一条测试消息并返回延迟与结果。

### 3.3 废弃旧插件与数据迁移
- 从 `loom-plugins/plugins/` 移除旧的 `channel-weixin/`、`channel-qq/`、`channel-webhook/` 三个目录，并更新 `loom-plugins/README.md`；
- 在 `channels` 插件首次启动（或通过迁移辅助逻辑）时，支持安全读取/导入从旧 3 个插件导出的配置 JSON（或在 QNAP 升级脚本中把旧 `dataDir` 下的渠道账号与凭据无损迁移到 `channels` 的 `dataDir`，确保已绑定的账号与 Webhook 零丢失）。

---

## 四、插件二：独立长期记忆插件 `memory`（`loom-plugins/plugins/memory/`）

### 4.1 元信息与定位
- **`id`**：`memory`
- **`name`**：`长期记忆`（`en`: `Memory`）
- **`provides`**：`["memory"]`
- **侧栏入口**：`/p/memory`，分组：`AI 协作`（与 `loom-bot`、`task-board` 并列），icon：`Brain`

### 4.2 透明文件 + SQLite FTS5 混合存储（零向量库负担，中文友好）

所有数据保存在 `<dataDir>/`，人类可直接打开 Markdown 文件阅读和备份，绝不黑盒：

```text
<dataDir>/
├── USER.md                # 用户画像、偏好、常用设备、红线约定（每轮核心注入）
├── MEMORY.md              # 长期事实、持续关注的项目与重要决策（每轮核心注入）
├── daily/
│   ├── 2026-11-28.md      # 按天情景日志（Markdown 条目，含时间 / source / tags）
│   └── 2026-11-29.md
└── memory.sqlite          # Node 24 原生 node:sqlite：条目元数据 + FTS5 检索索引
```

#### 中文检索准确率保证（关键要求）
SQLite FTS5 默认 `unicode61` 分词器按空白/标点切词，对无空格的中文短语（如查「容器」匹配「不要重启线上容器」）召回率极差。因此 `memory.sqlite` 必须采用**中文友好混合检索策略**：
1. 主索引使用 FTS5 `trigram` 分词器（或自动双字切分 / CJK bigram 辅助索引列）处理 ≥ 2~3 字中文及英文子串；
2. 对 1~2 字超短中文词或 FTS5 未命中项，自动回退 SQL `LIKE` + 词元命中权重打分（结合时间衰减，越近期权重略高）；
3. 当 `USER.md` / `MEMORY.md` 通过页面编辑保存，或通过 `remember` / `forget` 变更条目时，同步更新 Markdown 文件与 SQLite 索引，保证文件与检索索引强一致。

#### 写入防重与安全约束
- `remember({ content, target, title, source, tags, dedupKey })`：
  - 严格清洗内容（去除控制字符、限制单条长度如 ≤ 4000 字符）；
  - 支持 `dedupKey` 与近期相同内容去重，避免 Bot 自动提炼反复刷屏；
  - `target: "daily"`（默认）：写入当天的 `daily/YYYY-MM-DD.md` 与 SQLite 条目表；
  - `target: "memory"` / `"user"`：在 `MEMORY.md` 或 `USER.md` 末尾安全追加一条带时间戳/来源的 Markdown bullet，并同步 SQLite 索引（绝不覆写已有内容）。
- `forget({ id })`：按条目标识删除（若条目在 daily 文件中，同步移除或重写对应日期的 daily 文件），返回操作结果。

### 4.3 双平面能力暴露

1. **Service 平面**：`ctx.provideService("memory", memoryService)`，完整实现 2.1 节定义的 `MemoryService`。
2. **Action 平面（全平台 MCP 透明）**：
   - `memory.read_core`（`read`）：读取 `USER.md` 与 `MEMORY.md`（支持可选 `maxChars` 截断）；
   - `memory.search`（`read`）：按 `query`、`tags`、`source`、`limit`（默认 8，最大 30）检索长期记忆与情景日志；
   - `memory.remember`（`write`）：写入一条新记忆（支持 `target: "daily" | "memory" | "user"`、`title`、`source`、`tags`、`dedupKey`）；
   - `memory.list_daily`（`read`）：列出近期按天日志（`days` 默认 7，`limit` 默认 50）；
   - `memory.forget`（`write`）：删除指定 `id` 的记忆条目。

### 4.4 Web UI（一屏三 Tab，遵循 `docs/15` `.lm-*` 原语 + 中英文）
- **核心记忆 Tab**：清晰展示并直接编辑 `USER.md` 与 `MEMORY.md`（独立保存按钮、字符数统计、默认引导模板、一键快速追加条目）；
- **情景日志 Tab**：按日期浏览记录，展示来源徽标（如 `loom-bot`、`task-board`、`manual`）与标签，支持顶部快速记录新条目与单条删除；
- **检索测试 Tab**：提供实时检索框（支持按来源/标签筛选），直观看见命中片段与相关度得分，让用户随时校验“Agent 检索记忆时实际召回的内容”。

---

## 五、插件三：`task-board` 补齐标准 Loom Actions（`Tsutomu-miku/dsh-task-board`）

保持原有 DSH 插件入口、现有测试与 Loom Web 看板界面 100% 零回归，在 `hub-host.mjs` 中新增薄 Action 适配与可选记忆联动：

### 5.1 新增 5 个标准 Actions（纳入 `catalog_list` 与 `loom mcp`）

| Action ID | Risk | 说明 | 关键输入 / 输出 |
|---|---|---|---|
| `task-board.list_cards` | `read` | 列出看板任务卡片摘要 | 输入：`{ column?, query?, limit? }`；输出：卡片数组（`id`, `title`, `column`, `executor`, `latestRunStatus`, `updatedAt`） |
| `task-board.get_card` | `read` | 查看单张卡片详情、最近运行与交付摘要 | 输入：`{ cardId }`；输出：卡片详情 + 最近运行摘要 + `delivery(cardId, null, true)` |
| `task-board.create_card` | `write` | 在看板创建一张新任务卡片 | 输入：`{ title, prompt?, column?, workdir?, executor?: "codex" | "dsh" }`；输出：`{ cardId, card }` |
| `task-board.run_card` | `write` | 启动卡片执行（或追加一条任务消息并运行） | 输入：`{ cardId, message?, executor? }`；输出：`{ cardId, runId, status }` |
| `task-board.get_run` | `read` | 查询卡片运行的最新状态与输出摘要 | 输入：`{ cardId, runId }`；输出：运行状态、错误（如有）、最新交付/输出文本摘要 |

> 实现原则：全部直接复用 `getBoard().read()`、`getBoard().act(...)`、`getBoard().delivery(...)`、`getBoard().conversation(...)`，不重复造轮子，并严格校验 `cardId` / `runId` UUID 格式与输入长度。

### 5.2 可选共享记忆联动
- 在 `plugin.yaml` 的 `config_schema` 增加可选布尔项 `injectMemoryContext`（默认 `true`）；
- 当派发新卡片任务且 `ctx.getService("memory")` 可用时，读取核心记忆（`readCore()`）并截取精简摘要（总长 ≤ 2000 字符，包裹在明确的 `<loom-shared-memory>` 区块中）附加到执行上下文（仅在有非空内容时注入，且 `memory` 未安装时静默跳过）。

---

## 六、插件四：个人 AI 伴侣插件 `loom-bot`（`loom-plugins/plugins/loom-bot/`）

### 6.1 元信息与导航
- **`id`**：`loom-bot`
- **`name`**：`Loom Bot`
- **侧栏入口**：`/p/loom-bot`，分组：`AI 协作`（排在顶部 `order: 10`），icon：`Bot`
- **UI 风格**：遵循 `docs/15` `.lm-*` 原语与暗/浅双主题 Token（中英文同步），采用清爽的双栏对话布局。

### 6.2 核心架构与功能

#### ① 多入口连续对话（网页 + `channels` 微信/QQ 互通）
- 持久化在 `<dataDir>/bot.sqlite`（`node:sqlite`）：
  - `sessions` 表：`id`、`title`、`source`（`"web"` | `"channel"`）、`channel_id`、`conversation_id`、`sender_id`、`sender_name`、`engine`（`"codex"` | `"dsh"`）、`engine_session_id`、`last_context_token`、`created_at`、`updated_at`；
  - `messages` 表：`id`、`session_id`、`role`（`"user"` | `"assistant"` | `"system"`）、`content`、`engine`、`tool_summary_json`（记录本次调用了哪些 Loom Action/审批状态）、`created_at`。
- **入站消息接入**：
  - 在 `apply` 阶段监听 `ctx.events.on("channel.message.received", ...)`；
  - 校验消息来源的 `channelId` 是否在已勾选接管的渠道列表中；
  - 校验 **发送者白名单（`allowedSenders`）**：
    - 支持配置按渠道或全局允许的 `senderId` / `conversationId` 列表（以及一个显式确认的「允许该渠道已绑定默认对话」选项，避免微信 iLink 本人扫码后还要手抄长 ID，同时依然拒绝未知陌生人！）；
    - 未命中白名单时静默丢弃并记一条脱敏审计记录，绝不消耗模型额度或泄露数据。
  - 同一 `(channelId, conversationId)` 自动复用同一条连续会话，按会话 ID 串行排队处理，回复通过 `ctx.channels.send(channelId, { text, conversationId, replyTo: messageId, contextToken })` 原路送回。
- **网页端完全互通**：所有来自网页、微信、QQ 的会话在 Web 端统一列表可见、可直接续聊，也可在 Web 端随时新建纯网页对话。

#### ② Codex / DSH 双基座 + 自动挂载 Loom MCP（底层透明核心）
- **双基座支持**：
  - **`codex`（默认，开箱即用）**：调用本机 `codex exec`（首次）与 `codex exec resume <sessionId>`（续聊），`--json` 流式解析输出与原生会话 ID；
  - **`dsh`（配置好 DeepSeek 凭据后随时热切）**：复用 `dsh-task-board` 已跑通的 `dsh --profile headless --json --permission-mode read-only --approval-policy never [--session-id <id>] -` 调度方式；
  - 每次调用基座前清理敏感宿主环境变量（`LOOM_*` / `NASHUB_*` / `HUB_SOURCE_TOKEN` / `MULTICA_*`），仅通过隔离 MCP 配置向基座注入受控的 `loom` MCP Server。
- **零配置挂载 `loom` MCP（隔离，不污染用户全局配置）**：
  - `loom-bot` 启动或执行轮次时调用 `ctx.createMcpBridge({ allowWrite: config.mcpAllowWrite ?? true })` 获取 `{ command, args, env }`；
  - **Codex 挂载方式**：优先通过 `codex exec` 的 `-c` 运行期覆写参数（如 `-c 'mcp_servers.loom.command=...'` 等，具体按本机 `codex --help` 实测验证；若 CLI 版本需要配置文件，则在 `<dataDir>/codex-tmp/` 临时生成最小配置并自动清理），**严禁修改用户 `~/.codex/config.toml`**；
  - **DSH 挂载方式**：按本机 `dsh --help` 实测支持的 `--patch` / MCP 配置参数以临时文件注入，运行完毕立即清理临时目录，**严禁修改用户 `~/.dsh/` 全局配置**；
  - 若某一基座（如当前环境未配 DSH 凭据或某版 CLI 不支持某参数）出现明确错误，清晰提示用户原因，并支持在测试中注入可替换 runner 覆盖完整链路。
- **隔离沙箱与安全边界**：
  - 两个基座的工作目录固定为 `<dataDir>/sandbox/`（受限只读文件沙箱），绝不暴露宿主机工作目录；
  - 所有跨插件能力通过 `loom` MCP 调用：
    - 默认 `mcpAllowWrite: true` → **`read` 与 `write` 自动放行，`confirm` 级高危动作强制落入 `pending_approval`**；
    - 当 `invoke_action` 返回 `status: "pending_approval"` 时，Bot 在回复中明确告知用户「该高危操作已提交 Loom 审批（`run_id`）」，并在 Web 端展示醒目的审批提示与直达链接；
    - 用户也可在设置页一键切换为「仅只读模式（`mcpAllowWrite: false`）」。
- **基座热切不丢上下文**：
  - 当会话从 `codex` 切换到 `dsh`（或反之）时，清空旧基座的 `engine_session_id`，自动将本会话最近 N 轮（如最近 8 条消息）的精简对话摘要 + 当前长期记忆作为新基座的首轮上下文注入，做到切换无缝。

#### ③ 与独立 `memory` 插件自动联动 + 快捷指令
- **每轮自动召回（Prompt 构造）**：
  1. `SOUL` 人设与指令规范（教导 Bot：回答简洁自然；需要查/操作 NAS、订阅、通知、任务看板或记忆时优先通过 `loom` MCP 的 `catalog_list` → `describe_action` → `invoke_action` 透明调用；遇到 `pending_approval` 明确说明需人工审批）；
  2. 若 `ctx.getService("memory")` 可用：
     - 加载精简 `USER.md` + `MEMORY.md`（总长限 ≤ 3000 字符）；
     - 以当前用户消息调用 `memory.search(userText, { limit: 5 })`，将命中的情景记忆片段注入 `<recalled-memory>` 区块；
  3. 仅在首轮或切换基座后注入完整背景，续跑原生 session 时仅在命中新相关情景记忆时做轻量增量提示，节省 Token。
- **快捷指令（网页 / 微信 / QQ 全部原生拦截，毫秒级响应，不耗模型）**：
  - `/remember <内容>`：直接调 `memory.remember({ content, target: "memory", source: "loom-bot" })` 并回复确认（未装 `memory` 时友好提示）；
  - `/memory [关键词]`：无参数时展示 `USER.md` / `MEMORY.md` 摘要；带关键词时调 `memory.search()` 返回前 5 条；
  - `/new`：若开启自动提炼且 `memory` 可用，先将当前会话关键结论提炼写入 `memory`（`target: "daily"`, `source: "loom-bot"`），再开启干净新会话；
  - `/engine codex|dsh`：切换当前会话基座并确认；
  - `/tools`：通过本机 MCP 桥或目录列出当前已安装的 Loom 插件能力摘要；
  - `/help`：返回全部指令说明。
- **自动记忆提炼（可开关，默认开启）**：
  - 当用户发 `/new`、点页面「归档记忆并新开会话」、或单会话累计消息达到配置阈值（如每 16 条）时，调用当前基座执行一次轻量结构化提炼（或基于规则兜底），将值得长期保留的结论写入 `memory` 插件的 `daily` 日志（带 `source: "loom-bot"` 与 `dedupKey` 防重），绝不静默覆盖用户手写的 `USER.md` / `MEMORY.md`。
- **标准 Actions**：
  - `loom-bot.list_sessions`（`read`）：列出近期会话；
  - `loom-bot.send_message`（`write`）：以程序化方式向指定会话（或新建会话）发送一条消息并获取回复（可用于自动化或定时任务触发 Bot 总结）。

#### ④ 一屏三 Tab Web UI（遵循 `docs/15` `.lm-*` 原语，中英文同步）
1. **对话 Tab**：
   - 左侧会话栏：来源徽标（网页 / 微信 / QQ）、会话标题与更新时间、`[+ 新建对话]`、删除会话；
   - 右侧主对话区：消息流（支持展示本次调用过的 Loom MCP Action 折叠胶囊与 `pending_approval` 审批卡片提示）、顶部基座切换（`Codex` / `DSH`）与 `[归档记忆并开新会话]`、底部输入框与发送/停止按钮。
2. **人设与指令 Tab**：
   - 编辑 `SOUL`（Bot 人设、语气、回复偏好，带重置默认按钮）；
   - 快捷指令速查表（`/remember`、`/memory`、`/new`、`/engine`、`/tools`、`/help`）。
3. **渠道与安全 Tab**：
   - **双向渠道接管**：自动列出 `ctx.channels.list()` 中 `capabilities.receive === true` 的渠道，支持勾选启用与查看连接状态；
   - **访问控制**：发送者白名单与「允许微信/QQ 已绑定默认对话」开关；
   - **基座与能力安全**：默认基座（`codex` / `dsh`）、可选模型名、MCP 权限模式（默认「`read + write` 放行，`confirm` 需审批」 / 可切「仅 `read` 只读」）、自动记忆提炼开关；
   - **依赖状态卡片**：直观显示 `channels`、`memory`、`notification-center`、`task-board` 的实时在线状态（未安装时给出引导）。

---

## 七、验收门禁与非破坏性 QNAP 升级纪律

1. **三仓自动化测试全部通过**（`typecheck / lint / test / build`）：
   - **`Tsutomu-miku/loom`**：
     - `MemoryService` 契约与插件注册测试；
     - `ctx.createMcpBridge` 单测与集成测试：验证临时 token 认证生效、`allowWrite: true` 放行 `read/write`、`allowWrite: false` 拒绝 `write`、**`risk: "confirm"` 即使传 `confirmed: true` 也必然进入 `pending_approval` 且触发 `core.approval.requested`**、令牌脱敏不泄露、插件 `dispose` 后令牌立即失效（返回 `401`）；
     - `loom mcp` `invoke_action` 短等待测试：快动作一次返回 `succeeded` 结果，`pending_approval` 立即返回不等待。
   - **`Tsutomu-miku/dsh-task-board`**：
     - 原有 DSH 入口与 Loom Web UI 测试 100% 零回归；
     - 新增 5 个 `task-board.*` Actions 端到端测试（建卡、列卡、派发、查运行与交付摘要）及可选 `memory` 注入测试。
   - **`Tsutomu-miku/loom-plugins`**：
     - `channels` 合并插件测试（微信 / QQ / Webhook 注册、ID 兼容、`emitInbound` 事件、旧渠道数据迁移、`notification-center` 路由联动无回归）；
     - `memory` 独立插件测试（`USER.md` / `MEMORY.md` / `daily` 读写、**中文关键词 FTS5/混合检索准确命中**、`dedupKey` 去重、`forget` 删除、`MemoryService` 与 5 个 Actions 一致性）；
     - `loom-bot` 测试（网页对话、微信/QQ `channel.message.received` 串行回复、白名单拦截陌生发送者、`/remember` `/memory` `/new` `/engine` `/tools` 指令、基座热切保持上下文、通过真实 `loom mcp` 调用 `memory` 与其他插件 Actions、触发 `confirm` 动作落入 `pending_approval`、在无 `memory` 插件时优雅降级）。
2. **QNAP 实机上线与零损校验（`http://192.168.31.82:3081/`）**：
   - 严格遵守 `nas-ops` 红线：**绝不动线上 `media`、`music`、`mihomo` 容器**；
   - 升级前备份常驻工作台 `profile.yaml`、SQLite 与旧 3 个渠道插件数据目录；
   - 升级 `loom` → 更新 `task-board` → 卸载旧 3 个渠道插件并平滑迁移已存渠道配置至统一 `channels` → 安装 `channels`、`memory`、`loom-bot`；
   - 实机验证：
     - 在 `memory` 页面写入一条个人偏好/事实，并用中文关键词检索命中；
     - 在 `loom-bot` 用真实 Codex 基座发一条跨插件指令（例如「帮我查一下我的订阅摘要和任务看板当前卡片」或「帮我在任务看板建一张只读测试卡并记住一条偏好」），**实证 Bot 通过 `loom mcp` 真实调用了其他插件**；
     - 验证 `loom-bot` 尝试触发一个 `confirm` 级动作（或用受控测试确认）不会直接执行，而是落入待审批并出现在审批流/通知中心；
     - 核对已有 `docker-manager`、`subscriptions`、`notification-center`、`task-board` 数据无损，`media`、`music`、`mihomo` 容器 ID 与启动时间完全一致。
