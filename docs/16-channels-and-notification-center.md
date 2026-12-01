# 16. 通信渠道（Channels）与通知中心（Notification Center）解耦架构规范

> **背景**：早期 `notifier` 插件将「第三方通信渠道接入（微信/QQ/Webhook）」与「通知管理」混在了一起，导致两个结构性问题：
> 1. **渠道能力被锁死**：微信 iLink / QQ Bot 天然是双向通信连接器，未来还要服务于 **Agent 连续对话（在微信/QQ 直聊 DSH / Codex / 任务看板）**、远程审批回复等场景，绝不只是通知插件的私有发送器；
> 2. **通知中心定位失焦**：通知中心本应专注通知的**网页端收件箱、顶栏铃铛、浏览器桌面提醒、分类/分级、聚合折叠、去重免打扰与触发路由**，外部渠道只是命中路由规则后的一个可选下游触发器——即使不装任何外部渠道插件，通知中心也应完整可用。
>
> 本文档定义 Loom 微内核的 **`channels` 双向渠道契约**，并将原 `notifier` 彻底拆分为 **独立渠道插件（`channel-weixin` / `channel-qq` / `channel-webhook`）** 与 **专注消息本身的 `notification-center` 插件**。

---

## 一、三层解耦总览

```mermaid
flowchart LR
  subgraph Producers["业务通知来源"]
    P1["docker-manager"]
    P2["subscriptions"]
    P3["task-board"]
    P4["Loom 内核 / AI Agent"]
  end

  subgraph NC["通知中心：notification-center"]
    Inbox["网页收件箱 & 顶栏铃铛<br/>(未读/已读 · 分类 · 聚合折叠 · 桌面通知)"]
    Router["路由与免打扰引擎<br/>(按分类/级别决定触发哪些渠道)"]
    Inbox <--> Router
  end

  subgraph Kernel["Loom 微内核：channels 双向注册表"]
    Reg["ctx.registerChannel() / ctx.channels.list() & send()<br/>入站统一事件：channel.message.received"]
  end

  subgraph Channels["独立渠道插件（loom-plugins/plugins/）"]
    C1["channel-weixin (iLink · 双向)"]
    C2["channel-qq (QQ Bot / OneBot · 双向)"]
    C3["channel-webhook (飞书 / PushPlus / 企微 / Webhook)"]
  end

  subgraph Future["其他双向消费者（下一轮即插即用）"]
    Chat["Agent 连续对话桥接"]
    Approve["远程指令 / 审批回复"]
  end

  P1 & P2 & P3 & P4 -- "notify.send()" --> NC
  Router -- "ctx.channels.send()" --> Reg
  Reg <--> C1 & C2 & C3
  Reg <-- "双向：send() / channel.message.received" --> Chat & Cmd["远程审批"]
```

---

## 二、微内核层：`channels` 一等公民契约（`Tsutomu-miku/loom`）

由于 `provideService()` 强制单一服务名只能由一个插件提供，而通信渠道需要**多个独立插件并行注册各自渠道**，因此将渠道注册表作为微内核内置贡献点（与 `registerAction`、`registerRoute`、`registerUiSlot`、`events` 并列），由 `ContributionRegistry` 统一管理生命周期与自动注销。

### 2.1 类型定义（`control-plane/src/kernel/types.ts`）

```ts
export interface ChannelCapabilities {
  send: boolean;
  receive: boolean;
  interactive?: boolean;
}

export interface ChannelDescriptor {
  id: string;                     // 全局唯一渠道 ID，如 "weixin:main"、"qq:bot-1"、"webhook:feishu"
  pluginId: string;               // 所属插件 ID（由内核自动填充）
  platform: string;               // "weixin" | "qq" | "webhook" | ...
  name: string;                   // 人类可读名称
  capabilities: ChannelCapabilities;
  status: "ready" | "unconfigured" | "connecting" | "error";
  statusDetail?: string;
}

export interface ChannelOutboundMessage {
  title?: string;
  text: string;
  markdown?: string;
  conversationId?: string;        // 连续对话时指定会话；不传则发往该渠道默认绑定目标
  replyTo?: string;               // 可选回复目标消息 ID
  contextToken?: string;          // 可选会话上下文令牌（如微信 iLink）
  url?: string;                   // 可选跳转链接
}

export interface ChannelSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  latencyMs: number;
}

export interface ChannelInboundMessage {
  channelId: string;
  platform: string;
  senderId: string;
  senderName?: string;
  conversationId: string;
  messageId?: string;
  text: string;
  contextToken?: string;
  timestamp: string;
}

export interface ChannelRegistration {
  id: string;
  platform: string;
  name: string;
  capabilities: ChannelCapabilities;
  getStatus: () => { status: ChannelDescriptor["status"]; statusDetail?: string };
  send: (message: ChannelOutboundMessage) => Promise<ChannelSendResult>;
}
```

### 2.2 `PluginContext` 扩展与安全边界
1. **`ctx.registerChannel(registration: ChannelRegistration): () => void`**
   - 允许在 `apply(ctx)` 期间**及插件运行期动态调用**（例如用户在渠道插件页面新增/修改/删除账号后即时生效，无需重载整个工作台）；
   - 返回 `unregister()` 清理函数；插件停用/重载/卸载时，`ContributionRegistry.dispose(pluginId)` 自动注销该插件注册的全部渠道，杜绝僵尸渠道；
   - 校验 `id` 合法性（`/^[a-z][a-z0-9._:-]{1,64}$/`）与全局唯一性（严禁覆盖其他插件的渠道 ID）。
2. **`ctx.channels`（只读查询 + 受控收发）**：
   - `list(): ChannelDescriptor[]` — 返回所有实时已注册渠道及最新状态；
   - `get(channelId: string): ChannelDescriptor | undefined`；
   - `send(channelId: string, message: ChannelOutboundMessage): Promise<ChannelSendResult>` — 转发至目标渠道实现，统一记录耗时、捕获异常并用所属插件的 `Redactor` 脱敏错误文案；
   - `setTyping(channelId, { conversationId, contextToken?, active }): Promise<boolean>` — 调用支持 `capabilities.typing` 的渠道设置会话输入态。渠道可实现可选的 `setTyping(update)`，常规消息继续通过 `send`。
   - `emitInbound(message: ChannelInboundMessage): Promise<void>` — 校验 `message.channelId` 归属于当前插件后，统一向内核事件总线发射标准事件 **`channel.message.received`**（`payload` 即 `ChannelInboundMessage`）。
3. **升级 `NotifyMessage` 契约（100% 向后兼容）**：
   - 新增可选字段：`category?: string`（如 `"ops"` | `"ai"` | `"billing"` | `"approval"` | `"system"`，未传时兼容回退 `topic`）、`groupKey?: string`（用于收件箱聚合折叠）、`source?: string`；
   - 保留既有 `title`、`body`、`level`、`topic`、`channels`、`dedupKey`、`url`。

---

## 三、独立通信渠道插件（`loom-plugins/plugins/`）

全部遵守 [`docs/15-ui-design-system-and-plugin-styling.md`](15-ui-design-system-and-plugin-styling.md) 的 `.lm-*` 原语与双主题规范，侧栏统一归属 `通信渠道 / Channels` 分组。

### 3.1 `plugins/channel-weixin`（微信渠道 · OpenClaw iLink 双向通道）
- **职责**：专注微信 iLink（`ilinkai.weixin.qq.com`）连接、扫码绑定与双向收发，不掺杂任何通知中心规则。
- **核心能力**：
  1. 页面内发起微信扫码登录（Canvas 绘制清晰二维码 + 白色安静区留白 + 过期刷新），扫码确认后加密/脱敏保存登录凭据；
  2. 可选开启/维护轻量 `getupdates` 长轮询（带 `onDispose` 优雅中断与退避重连）：收到微信消息时，自动保存最新 `context_token` 与对话 ID（解锁主动推送），同时调用 `ctx.channels.emitInbound(...)` 发射 `channel.message.received`（为下一轮 Agent 连续对话就绪！）；
  3. 动态注册到 `ctx.registerChannel({ id: "weixin:<accountId>", platform: "weixin", capabilities: { send: true, receive: true }, ... })`；
  4. 提供 `[发送测试消息]`、绑定/解绑操作与最近入站/出站状态诊断，暴露 `channel-weixin.send` Action。

### 3.2 `plugins/channel-qq`（QQ 渠道 · 官方 QQ Bot & OneBot v11 双向通道）
- **职责**：专注 QQ 平台接入（支持在同一插件内配置多个实例，按类型选择 **官方 QQ Bot API** 或 **OneBot v11 / NapCatQQ**）。
- **核心能力**：
  1. **官方 QQ Bot**：配置 `AppID`、`AppSecret`、目标 `openid`（私聊/群聊）与配对引导；支持开启轻量 Gateway / 入站事件接收，收到消息自动捕获 `openid` 并发射 `channel.message.received`；清晰提示官方平台主动消息配额与互动前置说明；
  2. **OneBot v11**：配置内网 HTTP 地址、`accessToken` 与目标 QQ 号/群号，支持可选入站上报端点接收消息并发射 `channel.message.received`；
  3. 每个启用账号动态注册到 `ctx.registerChannel({ id: "qq:<id>", platform: "qq", capabilities: { send: true, receive: true }, ... })`，提供 `[发送测试消息]` 与 `channel-qq.send` Action。

### 3.3 `plugins/channel-webhook`（通用单向推送渠道）
- **职责**：聚合全部无状态纯 HTTP 单向推送渠道，每个目标独立动态注册到 `ctx.registerChannel({ id: "webhook:<id>", platform: "webhook", capabilities: { send: true, receive: false }, ... })`。
- **支持类型**：
  - 微信轻量推送网关（WxPusher / PushPlus / Server酱³）
  - 企业微信自建应用（`corpId` / `agentId` / `secret` + 可选反代 `baseUrl`）
  - 飞书机器人 Webhook（支持可选签名密钥）
  - 通用 JSON Webhook
- 提供一屏增删改查、密钥掩码保护、`[发送测试消息]` 与 `channel-webhook.send` Action。

---

## 四、全新「通知中心」插件：`plugins/notification-center`（替代旧 `notifier`）

彻底剥离所有第三方渠道账号表单，专注**通知收件箱、网页原生提醒、分类聚合与渠道路由触发器**。

### 4.1 核心数据模型与持久化
在 `ctx.dataDir` 中持久化（推荐独立 SQLite `notifications.sqlite` 或受控原子存储，保留最近 500 条通知与投递记录）：
- **通知条目（`NotificationItem`）**：`id`、`title`、`body`、`category`（`ops` | `ai` | `billing` | `approval` | `system`）、`level`（`info` | `warn` | `error`）、`groupKey?`、`source?`、`url?`、`status`（`unread` | `read` | `archived`）、`createdAt`、`deliveries[]`（本条通知触发各外部渠道的投递结果与耗时）。
- **聚合视图规则**：当多条通知共享相同 `groupKey` 且时间间隔在聚合窗口内（如 30 分钟），收件箱默认折叠为 1 条主卡片，展示最新摘要 + **`×N` 聚合计数徽标**，点击即可原地展开时间线查看每次明细。

### 4.2 网页端原生通知（零外部渠道也能完整使用）
1. **顶栏铃铛挂件（`topbar.widget`）**：
   - 紧凑铃铛图标 + 未读数角标（无未读时不显示红点）；
   - 点击弹出轻量通知浮层：展示最近 5 条未读通知、单条标已读、一键「全部标为已读」、点击通知直达 `url`（如 `/p/docker-manager`、`/p/task-board`），底部入口「查看全部通知」直达 `/p/notification-center`；
   - 定时轻量刷新（如 10 秒，页面隐藏时暂停）；若用户开启了「浏览器桌面通知」且检测到新未读通知，调用浏览器 `Notification API` 弹出系统提醒。
2. **收件箱与规则主页面（`page`，路由 `/p/notification-center`，严格使用 `.lm-*` 原语）**：
   - **Tab 1 · 收件箱（默认）**：
     - 状态筛选（`未读 (N)` / `全部` / `已归档`）+ 分类筛选（`全部` / `运维` / `AI 协作` / `账单订阅` / `审批` / `系统`）+ 级别筛选（`全部` / `错误` / `警告` / `信息`）+ **`[全部标为已读]`** + **`[发一条测试通知]`**；
     - 展示聚合折叠卡片 / 明细展开、来源跳转按钮、已读/归档按钮以及每条通知关联的外部渠道投递回执徽标（如 `✓ 微信 · 120ms`）。
   - **Tab 2 · 路由与提醒规则**：
     - **网页端与系统事件**：开关「浏览器桌面通知（附权限申请按钮）」、自动监听开关（`core.run.failed` 归类 `ops/error`、`core.approval.requested` 归类 `approval/warn`）；
     - **外部渠道触发规则**：
       - 自动实时展示 `ctx.channels.list()` 发现的已安装渠道（如未装任何渠道插件，友好提示去「插件管理」按需安装 `channel-weixin` / `channel-qq` / `channel-webhook`）；
       - 支持配置多条简洁路由规则（例如：「当分类为 `全部` 且级别 ≥ `warn` → 触发投递到 `[已选渠道]`」或「当分类为 `billing` → 触发投递到 `[微信]`」）；
       - 全局静默时段（明确标注时区，静默期内仅放行 `error` 级外部推送，**网页收件箱仍正常记录不丢失**）与 `dedupKey` 短时去重冷却。

### 4.3 服务提供与 Actions
- `ctx.provideService("notify", service)`：任何插件调用 `ctx.getService("notify")?.send(msg)` 时，一律先写入通知中心收件箱（立即驱动顶栏铃铛与浏览器提醒），再按路由规则异步/并行触发匹配的已注册渠道 `ctx.channels.send(...)` 并记录回执；
- 暴露标准 Actions：
  - `notification-center.send`（`write`）：供 AI Agent / CLI / MCP / 脚本发送结构化通知；
  - `notification-center.list`（`read`）：查询最近或未读通知列表。
