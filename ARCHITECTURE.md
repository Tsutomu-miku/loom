# Loom 系统架构（Architecture）

本文档概述 Loom 当前主分支的真实系统架构、微内核设计、多设备协议与安全边界，帮助贡献者与插件作者快速理解代码组织与核心数据流。

> 历史演进与逐阶段设计 RFC 详见 [`docs/README.md`](docs/README.md)。

---

## 1. 设计理念

Loom 围绕四条架构原则构建：

1. **只统一「契约与总线」，不绑死内部实现**：无论是同进程 TypeScript 插件、独立 Web 应用，还是 Bash / Python 脚本与外部服务适配器，只要声明统一契约即可纳入工作台、CLI 与 MCP。
2. **微内核 + 万物皆插件**：核心控制面保持精简稳定，不包含业务硬编码；看板、Docker 运维、外部连接器、渠道、记忆、AI 引擎、Bot、任务看板等均作为独立可热装插件运行。
3. **单中心大脑 + 多轻量 Daemon**：一个可信中心实例（通常部署在家庭 NAS / 自托管服务器）持有全部业务数据与审批状态；其他主机通过出站加密 WebSocket（`loom node`）接入，在底层透明打平为统一工作台。
4. **人机同源与默认安全**：人类（Web / CLI）与 AI Agent（MCP / CLI）共享同一套鉴权、Schema 校验、风险分级（`read` / `write` / `confirm`）、并发互斥、日志脱敏与审计存储。

---

## 2. 总体拓扑与分层

```mermaid
flowchart TB
  subgraph EdgeClients["消费端"]
    Browser["Web 控制台 (React 19 + Vite)"]
    Cli["Loom CLI"]
    McpClient["AI Agents (MCP stdio)"]
  end

  subgraph ControlPlane["Loom Center · control-plane/"]
    Http["Fastify HTTP / SSE / Upgrade"]
    Auth["Auth & Policy\n(Admin / Scoped Agent / Ephemeral MCP)"]
    Hub["Hub 协调器\n(Catalog / Describe / Invoke / Approval / Runner)"]
    Kernel["Plugin Kernel (微内核)"]
    Nodes["NodeRegistry (WSS 隧道管理器)"]
    Store[("SQLite WAL\nruns · approvals · tokens · plugin_kv · nodes")]
  end

  subgraph Buses["微内核六大总线"]
    B1["Actions & Runner"]
    B2["Plugin HTTP Routes & UI Slots"]
    B3["Encrypted Scoped KV"]
    B4["Event Bus"]
    B5["Engines & Channels"]
    B6["Summaries"]
  end

  subgraph Remote["远程设备 · loom node"]
    NodeAgent["Edge Agent (WSS Client + Loopback Kernel)"]
    NodePlugins["远端本机插件"]
  end

  Browser --> Http
  Cli --> Http
  McpClient --> Http
  Http --> Auth --> Hub
  Hub --> Kernel
  Hub --> Nodes
  Hub --> Store
  Kernel --> Buses
  Nodes <==>|"WSS /api/v1/nodes/connect"| NodeAgent
  NodeAgent --> NodePlugins
```

---

## 3. 代码目录与核心模块

```text
control-plane/src/
├── index.ts                 # 控制面服务启动入口
├── config.ts                # 环境变量与 Profile / 工具路径配置（LOOM_* 优先，兼容 NASHUB_*）
├── api.ts                   # Fastify HTTP / SSE 路由与身份鉴权
├── hub.ts                   # 核心协调器：目录聚合、契约查询、执行调度、审批、临时 MCP Bridge
├── contracts.ts             # Manifest / Action / Schema 校验（Ajv Draft 2020-12）
├── registry.ts              # 本机能力目录与健康状态索引
├── runner.ts                # 子进程与 Host 执行器、超时强杀、concurrency_key 互斥、NDJSON 日志流
├── store.ts                 # SQLite (WAL) 存储、Token 哈希校验、AES-256-GCM 加密密钥管理
├── secrets.ts               # 全局与插件级凭据脱敏器（Redactor）
├── mcp.ts                   # 两级发现 stdio MCP Server（@modelcontextprotocol/sdk）
├── cli.ts / client.ts       # CLI 与 HTTP 客户端（含 `loom node` 入口）
├── kernel/
│   ├── kernel.ts            # 插件微内核生命周期（加载、拓扑激活、热重载、停用清理）
│   ├── types.ts             # PluginContext 及全部核心接口契约
│   ├── http.ts              # 插件 HTTP 路由派发、ESM 静态资源与短期模块 Cookie
│   ├── kv.ts                # 插件隔离加密 KV（AES-256-GCM）
│   ├── events.ts            # 通配符内部事件总线
│   ├── engines.ts           # AI 执行引擎注册表（支持跨节点透明代理）
│   ├── channels.ts          # 双向通信渠道注册表
│   ├── summaries.ts         # 插件只读态势摘要注册表（支持跨节点并发聚合）
│   ├── host-runner.ts       # 进程内 Host Action 运行桥接
│   ├── pack-installer.ts    # Git / 本地插件包与单插件原子安装、更新、卸载
│   └── source-resolver.ts   # GitHub URL / 子路径解析与提交锁定
└── nodes/
    ├── protocol.ts          # 中心 ↔ Daemon WSS 协议帧 Zod 校验定义
    ├── store.ts             # 节点注册与 Token 哈希持久化
    ├── registry.ts          # NodeRegistry & NodeLink（心跳、代理、跨节点总线协调）
    ├── agent.ts             # `loom node` 边缘守护进程主循环（指数退避重连、帧派发）
    ├── buses.ts             # 跨节点引擎 / 摘要 / MCP 代理协议帧校验与辅助定义
    ├── edge-buses.ts        # 远端引擎 / 摘要 / 受控 MCP 回环代理执行实现
    ├── remote-buses.ts      # 中心侧跨节点引擎与摘要总线汇聚适配
    ├── management.ts        # 节点与跨节点插件编排服务层
    └── http.ts              # 节点管理、聚合 Manifest、跨节点插件管理与 HTTP/UI 透传路由

web/src/
├── App.tsx                  # 统一工作台外壳、单侧边栏、路由、命令面板与检查器
├── workspace-navigation.ts  # 本机 + 在线远程节点插件导航合并与设备角标构建
├── slots.tsx                # ESM 动态插件挂载器（支持本地与 `/api/v1/nodes/:id/p/...` 远程模块）
├── plugins-view.tsx         # 中心统一插件编排页（支持切换本机或任意在线设备）
├── source-dialog.tsx        # GitHub URL 源码解析与安装弹窗
├── nodes-view.tsx           # 设备配对、Token 轮换、在线状态与延迟监控
├── views.tsx / panels.tsx   # 能力目录、动态表单、运行历史、审批队列与日志抽屉
└── forms.tsx                # JSON Schema 驱动表单生成器
```

---

## 4. 微内核与插件系统

每个插件通过 `plugin.yaml`（符合 `specs/plugin.schema.json`）声明自身身份、UI 槽位与 Actions，并在 `host.entry` 中导出 `activate(ctx: PluginContext)`：

| 总线 | API | 职责与隔离保障 |
| --- | --- | --- |
| **Actions** | `ctx.registerAction()` | 注册可被 Web 表单、CLI、MCP 调用的标准能力；与静态脚本 Action 共享同一审批、并发锁与日志审计管道。 |
| **HTTP & UI Slots** | `ctx.registerRoute()` / `ctx.registerUiSlot()` | 挂载 `/api/v1/p/:pluginId/*` 路由及 `sidebar.nav`、`page`、`topbar.widget`、`command`、`result.renderer` 等 UI 槽位；支持标准工作台布局与 Shadow DOM 全画布隔离（`layout: "full"`）。 |
| **Encrypted KV** | `ctx.kv` | 按 `pluginId` 命名空间隔离，值采用 `AES-256-GCM` 加密写入 SQLite，备份需保留 `data/db/run-key`。 |
| **Events** | `ctx.events.emit / on` | 插件间解耦通信（如渠道入站消息 `channel.message.received`、节点上下线 `core.node.online / offline`）。 |
| **Engines** | `ctx.registerEngine()` / `ctx.engines` | 统一抽象 AI 执行引擎（状态、动态模型列表、受控运行与会话续接），自动跨设备聚合。 |
| **Channels** | `ctx.registerChannel()` / `ctx.channels` | 统一抽象外部消息渠道（微信、QQ、Webhook 等）的双向收发能力。 |
| **Summaries** | `ctx.registerSummary()` / `ctx.summaries` | 各插件注册轻量只读状态卡片，由看板或 Bot 按超时预算并发收集并脱敏返回。 |

---

## 5. 单中心多 Daemon 协议（WSS 扁平化）

远程主机运行 `loom node --hub <wss-url> --token-file <file>`，主动向中心 `/api/v1/nodes/connect` 发起带 `Authorization: Bearer loom_node_...` 的 WebSocket 连接。所有通信均为受限大小、经 Zod 严格校验的 JSON 文本帧：

| 类别 | 方向 | 协议帧 | 作用 |
| --- | --- | --- | --- |
| **握手与同步** | Daemon → Center | `hello`、`catalog.update` | 上报主机元信息、能力目录、Action 契约、UI Manifest 与已注册 AI 引擎快照。 |
| **能力执行** | Center ↔ Daemon | `action.invoke`、`action.log`、`action.result`、`action.cancel` | 远程执行 Action 并实时流式回传 stdout/stderr，审计记录统一落盘在中心 SQLite。 |
| **UI 与 API 透传** | Center ↔ Daemon | `http.proxy`、`http.response`、`http.cancel` | 浏览器访问 `/n/:nodeId/p/:pluginId` 时，中心将 ESM 资源与插件 API 请求无缝透传给远端 Daemon。 |
| **远程插件编排** | Center ↔ Daemon | `plugin.manage`、`plugin.manage.result`、`plugin.manage.cancel` | 管理员在中心 `/plugins` 选定远程设备后直接检查/安装/更新/启停/卸载插件，变更完成后远端立即推送 `catalog.update`。 |
| **跨设备 AI 引擎** | Center ↔ Daemon | `engine.list_models`、`engine.run`、`engine.cancel`、`hub.mcp_http` | 中心插件透明列出并调用远端 AI 引擎；若启用 `mcpBridge`，远端仅通过单次运行绑定的白名单 WSS 代理访问中心 MCP 接口，绝不外泄中心 Token。 |
| **跨设备摘要聚合** | Center ↔ Daemon | `summary.collect`、`summary.collect.result` | 并发收集在线 Daemon 的摘要卡片，单节点超时独立隔离，安全相对路由自动重写为 `/n/:nodeId/p/...`。 |
| **交互终端** | Center ↔ Daemon | `terminal.open`、`terminal.control`、`terminal.close`、`terminal.event` | 已启用终端的设备在 `hello` 声明 `terminal: true`。会话绑定该连接，支持键盘输入、尺寸同步和输出流控。 |

终端插件的浏览器连接使用独立的 `/api/v1/terminal/connect`。管理员先用 HTTP 获取绑定目标设备及请求来源的短期单次凭证，再通过 WebSocket 子协议提交凭证。中心将会话连接到本机 PTY 或远程设备的现有 WSS 连接。关闭浏览器会话、设备断链及服务停止均释放 PTY。

---

## 6. 安全边界与生产部署模型

1. **鉴权与作用域隔离**：
   - **Human Admin**（`LOOM_ADMIN_TOKEN`）：拥有完整工作台、审批、设备与插件管理权限；
   - **Scoped Agent**（`LOOM_AGENTS`）：受 `tools`、`tags` 白名单与 `allow_write` 限制，触达 `confirm` 级操作自动挂起进入 `pending_approval`；
   - **Ephemeral MCP Token**（`loom_mcp_*`）：仅允许来自直连本机回环的进程调用，若请求携带 `X-Forwarded-For` / `Forwarded` 反代头则直接拒绝。
2. **数据主权与公网访问**：
   - 推荐将唯一 `Loom Server` 部署在家庭 NAS / 自托管主机；
   - 若需公网访问，建议在公网 VPS 仅部署无状态 HTTPS/WSS 反向代理（零业务数据、零 SQLite、零 Admin Token），由家庭 NAS 主动发起受限 SSH `-R` 加密反向隧道（`restrict,port-forwarding,permitlisten="127.0.0.1:13081"`）将流量安全导回家庭大脑，家庭路由器无需开放任何入站端口。
3. **脱敏与防注入**：
   - `Redactor` 自动收集并擦除全局凭据、插件 `registerSecret()` 注册值及节点 Token；
   - 插件静态资产路径校验防目录穿越，远端代理响应强制附加 `X-Content-Type-Options: nosniff` 与沙箱 CSP；
   - 插件源码安装经由 `source-resolver.ts` 校验仓库地址、提交哈希与路径安全，且禁止在存在进行中任务时并发热重载。
