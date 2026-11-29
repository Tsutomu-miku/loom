# 24. Loom 多设备节点底座（Phase 1）架构与协议规范

> **背景与目标**：随着 Loom 从单台 QNAP NAS 演进为 **「公网中心（如腾讯云 HTTPS）+ 多台边缘设备（家里 QNAP NAS、个人电脑等）」** 的多设备个人基础设施，本规范定义 Phase 1 原生多设备节点底座：
> - **微内核原生极薄抽象**：新增 `NodeRegistry`、反向 WebSocket 隧道（`/api/v1/nodes/connect`）与同二进制边缘角色 **`loom node`**；
> - **单机 100% 零负担、零破坏**：单机部署时本机自动作为内置 `local` 节点，顶栏不额外展示节点切换器，所有现有 API、MCP 与插件行为保持完全向后兼容；
> - **老插件几乎零重写变多设备**：通过 **① Action/MCP 透明跨节点路由** + **② 插件 Web UI / API 透明 HTTP 透传** + **③ 节点离线/上线内核事件**，现有 `nas-dashboard`、`docker-manager`、`connectors` 等插件无需重写即可跨设备工作；
> - **安全底线**：边缘节点主动出站建立加密反向隧道（家宽零端口暴露），中心掌握全部鉴权、审批与审计，绝不把中心管理员 Token 透传给边缘节点，节点令牌仅存 `sha256` 哈希且全程脱敏。

---

## 一、总体拓扑与数据流

```mermaid
flowchart LR
  UI["浏览器工作台 / loom-bot (MCP)"] --> Hub

  subgraph Hub["中心 Control Plane (loom server)"]
    Auth["鉴权 · 审批 · 审计 (runs.sqlite)"]
    NReg["NodeRegistry (local + 远程在线节点)"]
    WS["WSS 反向隧道网关 /api/v1/nodes/connect"]
    Proxy["跨节点路由：Action 执行 · 插件 HTTP 透传"]
    Auth --- NReg --- Proxy --- WS
  end

  subgraph Edge["边缘设备 (loom node --hub ... --token ...)"]
    Agent["Outbound WS Client (心跳 · 指数退避重连)"]
    EK["本地 Kernel (独立 profile / dataDir / 本地插件)"]
    Agent --- EK
  end

  Agent -- "主动出站 WS(S) · Bearer loom_node_..." --> WS
```

---

## 二、节点数据模型与持久化（`control-plane/src/store.ts`）

SQLite `runs.sqlite` 从 `user_version = 2` 平滑升级至 `user_version = 3`（不丢任何旧 `runs` / `approvals` / `plugin_kv` 数据）：

```sql
CREATE TABLE nodes (
  node_id TEXT PRIMARY KEY,          -- /^[a-z][a-z0-9-]{1,48}$/，保留词 "local" 禁止创建
  name TEXT NOT NULL,                -- 人类可读名称，如 "家里 QNAP NAS"
  token_hash TEXT NOT NULL UNIQUE,   -- sha256(token)，绝不明文落库
  tags_json TEXT NOT NULL,           -- JSON string[]
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  last_os TEXT,
  last_arch TEXT,
  last_hostname TEXT,
  last_version TEXT,
  revoked_at TEXT
);
```

### 节点身份与令牌规范
- 节点令牌格式：`loom_node_<64位小写hex>`（`randomBytes(32).toString("hex")`）；
- 仅在 `POST /api/v1/nodes` 创建或 `POST /api/v1/nodes/:id/rotate-token` 轮换时返回明文一次，服务端立即将令牌加入共享 `Redactor` 并仅持久化 `sha256` 哈希；
- 内置 `local` 节点始终存在（`id: "local"`、`kind: "local"`、`status: "online"`、`name: LOOM_NODE_NAME || os.hostname()`），不可删除或轮换令牌。

### 管理员 REST API（全部要求 `human_admin` 鉴权）
- `GET /api/v1/nodes`：返回所有节点（`local` + 远程未吊销节点），含 `id`、`name`、`kind`（`"local" | "remote"`）、`status`（`"online" | "offline"`）、`tags`、`latencyMs`、`os`、`arch`、`hostname`、`version`、`pluginCount`、`actionCount`、`createdAt`、`lastSeenAt`；
- `POST /api/v1/nodes`：创建远程节点 `{ id, name, tags? }` → 返回 `201 { node, token }`（含仅显示一次的 `token`）；
- `PATCH /api/v1/nodes/:id`：更新已登记设备的名称或标签，保留现有令牌与连接；
- `POST /api/v1/nodes/:id/rotate-token`：轮换令牌，立即踢断旧 WS 连接，返回 `{ node, token }`；
- `DELETE /api/v1/nodes/:id`：吊销并删除节点（拒绝 `local`），立即踢断连接、终止该节点进行中任务并清理其远程能力索引；
- `GET /api/v1/nodes/:id/ui/manifest`：返回指定节点的 `UiManifest`（`local` 返回本机，远程返回该节点最近上报的脱敏 `ui_manifest`；离线返回 `503 node_offline`）。

---

## 三、反向 WebSocket 隧道协议（`control-plane/src/nodes/protocol.ts`）

引入轻量标准库 `ws`（服务端挂载到 Fastify `app.server` 的 HTTP `upgrade` 事件，严格匹配路径 `/api/v1/nodes/connect`；客户端在 `loom node` 使用同一 `ws` 库，原生支持请求头鉴权与 Ping/Pong）。

### 3.1 连接建立、鉴权与心跳
1. 边缘节点连接 `ws(s)://<hub>/api/v1/nodes/connect`，仅通过请求头传递 `Authorization: Bearer loom_node_...`（**严禁把令牌放 URL query**）；
2. 中心校验 `sha256(token)` 命中未吊销节点，失败直接回 `HTTP 401` 拒绝升级；
3. 同一 `node_id` 新连接建立时，替换旧连接并优雅关闭旧 socket（取消旧连接上悬挂的请求）；
4. **心跳与离线检测**：
   - 中心每 `15s` 发送 WS Ping，记录 RTT 为 `latencyMs`；超过 `45s` 无 Pong 自动关闭连接并标为 `offline`；
   - 边缘节点断线后按指数退避（`1s → 2s → 4s → ... → 30s` + 随机抖动）自动重连；
   - 远程节点从 `online → offline`（经简短防抖确认，如默认 `5s` 内未重连）时，中心事件总线发射标准内核事件 **`core.node.offline`**（`{ node_id, name, reason }`），重连上线时发射 **`core.node.online`**（`{ node_id, name }`）；若已安装 `notify` 服务，可由 `notification-center` 订阅或由微内核广播供通知中心告警。

### 3.2 多路复用帧格式（UTF-8 JSON，传输上限为 16 MiB 加 32 KiB JSON 封装空间，适配 12 MiB 插件响应）

| 方向 | `type` | 关键载荷 | 说明 |
|---|---|---|---|
| Node → Hub | `hello` | `{ hostname, os, arch, version, catalog, contracts, ui_manifest }` | 上线握手，上报本节点所有已加载工具目录、脱敏后的完整 Action 契约（含 `input_schema`/`output_schema`/`skills`）及 `ui_manifest` |
| Node → Hub | `catalog.update` | `{ catalog, contracts, ui_manifest }` | 节点热加载/变更插件后同步刷新中心索引 |
| Hub → Node | `action.invoke` | `{ req_id, run_id, fqn, input, dry_run, actor, trigger, reason }` | 派发已通过中心鉴权与审批的动作执行 |
| Node → Hub | `action.log` | `{ run_id, stream, message }` | 实时流式回传脱敏日志，接入中心 `runs` 日志文件与 SSE 流 |
| Node → Hub | `action.result` | `{ req_id, run_id, status, result }` | 动作终态回执（`succeeded` / `failed` / `timed_out`） |
| Hub → Node | `action.cancel` | `{ run_id }` | 中心超时或关闭时通知节点中止子任务 |
| Hub → Node | `http.cancel` | `{ req_id }` | 浏览器断开或超时后取消边缘请求 |
| Hub → Node | `http.proxy` | `{ req_id, kind: "api" \| "ui", plugin_id, method, path, query, headers, body_base64? }` | 透传远程插件 API 或静态 UI 模块请求 |
| Node → Hub | `http.response` | `{ req_id, status, headers, body_base64 }` | 返回响应状态、白名单安全头与响应体 |

---

## 四、三条透明跨节点核心管道

### 4.1 管道一：Action & MCP 跨节点路由（`hub.ts`、`protocol.ts`、`mcp.ts`、`api.ts`）

1. **`catalog_list`（`/api/v1/catalog` & `loom mcp`）**：
   - `catalogSchema` 增加可选 `node_id?: string`（格式 `/^(?:local|[a-z][a-z0-9-]{1,48})$/`）；
   - 每个返回工具条目新增 `node_id`（本机为 `"local"`，远程为对应节点 ID）与 `node_name`；
   - 默认（未传 `node_id`）返回 `local` + 全部当前 `online` 远程节点的已加载工具（仍严格遵守调用者 `Scope` 的 `tags`/`tools` 过滤）。
2. **`describe_action` & `invoke_action`（`/api/v1/actions/:fqn`、`/api/v1/actions/:fqn/invoke` & `loom mcp`）**：
   - `describeSchema` 与 `invokeSchema` 向后兼容增加可选 `node_id?: string`；
   - **目标节点解析规则**：
     - 显式传 `node_id` → 精确匹配该节点（未知节点 `404`、离线节点 `503 node_offline`）；
     - 未传 `node_id`：
       - 若仅有 **1 个**在线节点（含 `local`）存在该 `fqn` → 自动路由到该唯一节点（单机零变化，且唯一远程节点如 NAS 上的 `connectors` 也可免填 `node_id` 直接调用！）；
       - 若 **多个**在线节点同时存在该 `fqn`（如本机与远程均装了 `docker-manager`）→ 返回 `409`（错误详情包含候选节点列表 `nodes: [...]`），引导调用方传 `node_id`；
3. **中心统一风控、审批与审计**：
   - 无论目标是 `local` 还是远程节点，**一律由中心 `Hub.invoke()` 执行 `Scope` 检查、`allow_write` 检查、`input_schema` 校验与 `risk: "confirm"` 审批门禁**；
   - `Run` 记录增加 `node_id` 字段（落入 `public_json`，零表结构破坏）；
   - 审批通过或无需审批进入 `queued` 后，若是远程节点则通过 WSS 发送 `action.invoke`，边收 `action.log` 边写中心日志供 SSE 订阅，收到 `action.result` 后完成 `store.finish`；
   - 若远程节点执行中途断线，中心立即将该节点所有 `running`/`queued` 的远程运行标记为 `failed`（`summary: "node_disconnected"`），防止永久挂起。

### 4.2 管道二：插件 Web UI & API 透明透传（`control-plane/src/kernel/http.ts`）

- 新增节点作用域插件代理路由（鉴权策略与本机 `/api/v1/p/...` 严格一致：`ui/*` 允许模块票据 Cookie 或有效 Bearer；API 路由要求有效 Bearer 且默认 `admin`）：
  - `GET /api/v1/nodes/:nodeId/p/:pluginId/ui/*`
  - `ALL /api/v1/nodes/:nodeId/p/:pluginId/*`
- 当 `nodeId === "local"` 时直接复用本机插件路由；当 `nodeId` 为远程在线节点时，经 WSS 发送 `http.proxy` 帧转发至边缘节点执行并返回响应；
- **严格头隔离安全不变量**：
  - 转发请求头**仅白名单透传** `content-type`、`accept`、`accept-language`、`if-none-match`，**严禁透传中心 `Authorization`、`Cookie`、`X-Forwarded-*`**；
  - 响应头仅透传安全头（`content-type`、`cache-control`、`etag`）并强制附加 `x-content-type-options: nosniff`；
  - 响应体严格限制 ≤ `maxPluginBodyBytes`（`12 MB`），超时 `30s`（普通路由）防慢速连接耗尽中心资源。
- **前端 `SlotMount`（`web/src/slots.tsx`）无缝适配**：
  - 当挂载远程节点插件时，`entry_url` 自动指向 `/api/v1/nodes/<nodeId>/p/<pluginId>/ui/<entry>`，`sdk.apiFetch` / `sdk.apiResponse` 自动前缀 `/api/v1/nodes/<nodeId>/p/<pluginId>`，`sdk.invokeAction` 自动附带 `node_id: nodeId`——**现有全部插件前端代码零修改即支持多设备！**

### 4.3 管道三：`loom node` 边缘守护进程（`control-plane/src/cli.ts` & `nodes/agent.ts`）

- 新增 CLI 子命令：`nas-hub node` / `loom node`：
  - 支持参数与环境变量（优先环境变量防 `ps` 泄露令牌）：
    - `--hub <ws(s)|http(s)://...>` / `LOOM_HUB_URL`（自动将 `http://` → `ws://`、`https://` → `wss://` 并拼接 `/api/v1/nodes/connect`；明文 WS 仅支持回环地址）；
    - `--token <loom_node_...>` / `LOOM_NODE_TOKEN`（或 `--token-file` / `LOOM_NODE_TOKEN_FILE`，文件权限检查 `0o600`）；
    - `--data-dir <dir>` / `LOOM_DATA_DIR`、`--profile <file>` / `LOOM_PROFILE_FILE`、`--tools-dir <dir>` / `LOOM_TOOLS_DIR`；
- 边缘节点内部启动一个轻量的本地运行时（复用 `Store` + `Kernel` + `Registry`），**不监听公网 HTTP 端口**（仅在需要 `createMcpBridge` 等本机能力时按需提供进程内/回环支持），收到 `action.invoke` 与 `http.proxy` 帧时在本地隔离执行并通过 WSS 写回脱敏结果；
- 监听 `SIGINT` / `SIGTERM` 优雅断开连接并调用 `kernel.close()`。

---

## 五、工作台前端多设备体验（`web/src/`，严格遵守 `docs/15` + `docs/18`）

1. **「设备管理（`/nodes`）」系统页**（在 `core-workbench.ts` 注册，分组 `工作台系统`，icon `Server`）：
   - 节点表格/卡片展示全部节点（`local` + 远程节点）：在线绿点 / 离线灰点、节点名称与 ID、系统/架构/主机名、RTT 延迟、插件数与 Action 数、最近活跃时间；
   - **`[+ 添加设备]` 弹窗（`.lm-dialog`）**：填写 `node_id`、名称与可选标签；创建后展示一次性节点令牌与推荐环境变量启动命令（带一键复制按钮与安全提示）；
   - 远程节点支持 **`[切换查看]`**、**`[轮换令牌]`**、**`[删除]`**（带确认弹窗）。
2. **顶栏轻量节点切换器（单机零干扰原则！）**：
   - **仅当已注册至少 1 个远程节点时**在顶栏呈现紧凑的节点选择器（`本机 (local)` / 各远程节点及在线圆点）；单机零远程节点时完全隐藏，保持现有简洁外观；
   - 切到远程节点时，侧栏在「全局/本机」下额外呈现该远程节点的插件导航（或切换到该节点的插件列表），路由采用清晰路径如 `/n/:nodeId/p/:pluginId`（或复用状态并带清晰节点标识条「当前设备：xxx · 返回本机」），**确保切回本机或直连 URL 均不混乱**！
3. **能力目录（`/capabilities`）与运行记录（`/runs`）节点感知**：
   - `/capabilities` 增加按节点筛选与工具卡片上的 `node_id` 徽标，点击试跑自动携带 `node_id`；
   - `/runs` 在非 `local` 运行记录上展示执行节点徽标。

---

## 六、验收门禁（双进程自动化 + QNAP 实机演练）

1. **自动化测试全绿**（`loom` 全部 `typecheck / lint / test / build` 通过）：
   - `Store` v2 → v3 平滑迁移（不丢旧 `runs` / `plugin_kv`）；
   - `nodes.test.mjs` 真实双进程/双实例端到端测试（Hub + 真实 `loom node`）：
     - 节点创建、令牌仅哈希落库与脱敏、非法/吊销/轮换令牌被拒 `401`；
     - `hello` 上报与 `catalog_list` 跨节点聚合；
     - 唯一远程 Action 免填 `node_id` 自动路由；同名冲突返回 `409` + 指定 `node_id` 精确路由；
     - 远程 `risk: "confirm"` 动作在中心进入 `pending_approval`、管理员批准后才派发边缘执行并流式回传 `action.log`；
     - 远程插件 UI 模块与 API 经 `/api/v1/nodes/:nodeId/p/:pluginId/...` 透明透传，且中心管理员 `Authorization` 绝不透传给边缘；
     - 边缘断线触发 `core.node.offline` 且进行中远程任务标为 `failed (node_disconnected)`，重连后自动恢复并触发 `core.node.online`。
2. **QNAP 常驻工作台实机双进程闭环验收（`http://192.168.31.82:3081/`，绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - 备份 `profile.yaml` 与全部 SQLite 后升级工作台至最新 `loom`；
   - 在「设备管理」创建一个临时演练节点（如 `edge-demo`），在 `debian-runtime` 内拉起独立临时 **`loom node`** 进程（挂载独立临时目录与只读插件）反向连回中心：
     - 核验「设备管理」实时显示 `local` + `edge-demo` 在线绿点与延迟；
     - 切到 `edge-demo` 透明打开远程插件页面与在 `/capabilities` 试跑远程 Action；
     - 在 `loom-bot` 中经 `loom mcp` 实测调用 `edge-demo` 远程只读 Action 并准确回报结果；
   - **验收完毕必须清理临时演练节点**：停止临时 `loom node` 进程、在「设备管理」删除 `edge-demo`、清理临时目录，确认常驻工作台恢复干净单机态（顶栏无多余切换器）、原有所有业务数据及线上容器 ID/网络/启动时间零变化；
   - 附 **4 张 Chromium 实机截图**（演练期间的「设备管理」在线双节点页、添加设备一次性令牌弹窗、透明打开远程节点插件页、以及清理回单机态确认截图）与最新提交链接。
