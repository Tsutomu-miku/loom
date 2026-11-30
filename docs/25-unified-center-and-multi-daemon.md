# Loom 单中心多 Daemon 架构统一与拓扑反转规范（Phase 2）

> **目标**：彻底消除 Phase 1「两个独立 Loom 实例 + 顶栏切换整套设备世界」的割裂体验，落地 **Multica 风格「唯一数据中心大脑 + 多台无状态/薄 Daemon」** 架构；从底层同时打平 **UI 导航、插件安装管理、`actions`、`engines`、`summaries`** 五条总线；并将生产拓扑反转为 **QNAP NAS 作为唯一安全全局大脑，腾讯云降级为无业务数据的公网 HTTPS/WSS 反向网关 + 可选薄 `loom node` Daemon**。

---

## 1. 背景与核心设计原则

### 1.1 Phase 1 的三个真实痛点

Phase 1（`docs/24-multi-device-nodes-phase1.md`）成功打通了反向 WSS 隧道、`NodeRegistry`、`action.invoke` 与 `http.proxy` 透传，但在真实双机部署后暴露出三个根本体验与安全偏差：

1. **拓扑倒置（数据主权违背预期）**：此前腾讯云跑了一个空主控实例、QNAP 作为子 Node 连上去，导致全局大脑和公网入口耦合在云主机上；而 **QNAP NAS 才是用户唯一可信的私密数据中心**（记忆、微信会话、连接器凭据、历史运行审计全部只应留在家里 NAS）。
2. **UI 与心智割裂**：顶栏 `<NodeSelect>` 把工作台切成了「云主机世界」与「NAS 世界」两个平行宇宙，切换设备就换整条侧边栏，还出现空设备落地页，远不如「一个统一工作台 + 侧边栏直接展示所有在线设备插件（远程插件带轻量设备角标）」自然。
3. **跨设备能力未完全打平**：
   - 插件管理仍只能在各自设备上改 `profile.yaml` 或本地装，无法在中心 `/plugins` 页面直接选定目标设备安装/启停/更新/卸载插件；
   - `ctx.engines`（AI 执行引擎）和 `ctx.summaries`（看板摘要卡片）仅扫描中心本机，未通过 WSS 隧道跨设备打平。

### 1.2 六条不可违背的原则

1. **唯一大脑与数据主权**：QNAP NAS 是唯一持久化 `Loom Server`；所有 SQLite、长期记忆、渠道登录态、连接器凭据、节点令牌均只存在于 QNAP。
2. **公网网关绝对无状态**：腾讯云公网节点不跑独立 `Loom Server`，不落盘任何用户业务数据、记忆、凭据或 Admin Token，仅承担 **TLS 终结 + HTTP/WSS/SSE 反向代理**（以及可选的一台普通 `loom node` Daemon，只受控运行云主机自身监控/运维插件）。
3. **单一统一工作台（Single Sidebar）**：移除顶栏整站设备世界切换器；侧边栏平铺展示中心插件 + 所有在线 Daemon 插件；本机插件无角标，远程插件仅带轻量设备角标（如 `腾讯云`），同名插件多设备并存互不冲突。
4. **中心统一插件编排**：管理员在中心 `/plugins` 页面选择目标设备（`本机` 或任意在线 Daemon），即可粘贴 GitHub 链接检查并安装、更新、启停、卸载插件，无需 SSH 编辑远程 `profile.yaml`。
5. **底层总线全面打平**：`actions`、`ui/http`、`plugins`、`engines`、`summaries` 五条总线均在内核层透明跨节点聚合，上层插件（如 `loom-bot`、`task-board`、`nas-dashboard`）无需硬编码设备分支即可直接使用远程设备能力。
6. **默认单机零负担、零端口暴露家庭宽带**：当没有任何远程 Daemon 接入时，UI 与单机版完全一致；家庭宽带无需开公网端口，不依赖 Tailscale，通过 QNAP 主动向腾讯云建立受限加密反向隧道（Option 2）安全出公网。

---

## 2. 生产拓扑与网络安全架构（Option 2：受限加密反向隧道）

### 2.1 目标拓扑图

```text
  公网浏览器 / 手机 / 外出笔记本 (loom node)
          │
          │  HTTPS / WSS  (当前 https://203.0.113.10:80，后续切域名 :443)
          ▼
┌──────────────────────────────────────────────────────────────────────┐
│  腾讯云主机 (203.0.113.10)  —— 零用户数据 / 零 SQLite / 零 Admin Token  │
│                                                                      │
│  [1] Caddy 反向网关 (公网 :80 TLS；支持 HTTP + WebSocket + SSE)        │
│         │  reverse_proxy 127.0.0.1:13081                             │
│         ▼                                                            │
│      127.0.0.1:13081  ◄═════════ 受限 SSH -R 加密反向隧道 ══════════╗  │
│         ▲              (仅绑定 127.0.0.1，禁用 Shell/PTY/转发越权)   ║  │
│         │  ws://127.0.0.1:13081/api/v1/nodes/connect               ║  │
│  [2] 可选薄 Daemon: loom node (id=tencent, name=腾讯云)             ║  │
│      仅装云主机自身轻量插件 (如主机监控 / Docker)                      ║  │
└──────────────────────────────────────────────────────────────────────┘  ║
                                                                          ║
                     QNAP 主动出站建立 (家庭路由器 0 端口开放)               ║
                                                                          ║
┌──────────────────────────────────────────────────────────────────────┐  ║
│  家里 QNAP NAS (192.0.2.10 / debian-runtime) —— 唯一全局大脑        │  ║
│                                                                      │  ║
│  [1] Loom Server (0.0.0.0:3090)                                      │  ║
│      • 全部业务数据: runs.sqlite / memory / channels / loom-bot       │  ║
│      • 局域网直连: http://192.0.2.10:3081/ (与公网访问同一中心)   │  ║
│      • NodeRegistry: 接管 tencent 及未来所有远程 loom node Daemon     │  ║
│  [2] 常驻反向隧道守护进程 (loom-tunnel-agent) ════════════════════════╝  │
│      ssh -N -T -R 127.0.0.1:13081:127.0.0.1:3090                     │
│      直连出站，绕过 HTTP_PROXY / mihomo，断线自动重连                   │
└──────────────────────────────────────────────────────────────────────┘
```

### 2.2 受限加密反向隧道安全规格

1. **专用最小权限隧道账号 + 受限公钥（禁止 root、禁止密码登录）**：
   - 在腾讯云创建专用无登录 Shell 用户（例如 `loom-tunnel`，`/usr/sbin/nologin` 或锁定密码）；
   - 在 QNAP `debian-runtime` 生成专用 `ed25519` 密钥（权限 `0600`），写入腾讯云 `~loom-tunnel/.ssh/authorized_keys` 且强制附加 OpenSSH 限制前缀：
     ```text
     restrict,port-forwarding,permitlisten="127.0.0.1:13081" ssh-ed25519 <PUBKEY> qnap-loom-tunnel
     ```
   - 腾讯云 `sshd_config` 校验：`AllowTcpForwarding remote`（或 `yes`）、`GatewayPorts no`、`ClientAliveInterval 15`、`ClientAliveCountMax 3`；确保 `13081` **只监听 `127.0.0.1`**，绝不暴露到 `0.0.0.0`。
2. **QNAP 出站隧道守护脚本**：
   - 使用受控循环守护（或 `autossh`），固定主机指纹（`StrictHostKeyChecking=yes` + 独立 `known_hosts`），参数包含：
     - `-N -T -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o TCPKeepAlive=yes`
     - 显式清除代理环境变量（`env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy`），避免被 `mihomo` 劫持或因代理抖动断链；
     - 断线指数退避重连（`2s → 5s → 10s → 30s`），日志写入 QNAP Loom 数据目录外独立日志文件。
3. **Caddy 反向代理要求（全双工 HTTP + WebSocket + SSE）**：
   - 反向代理到 `127.0.0.1:13081`，保持 `flush_interval -1`（确保 `/api/v1/runs/:id/logs` SSE 实时流不被缓冲）；
   - Caddy 默认透传 `Upgrade: websocket` / `Connection: Upgrade`，并自动附带 `X-Forwarded-For` 与 `X-Forwarded-Proto: https`；
   - **必须验证**外部客户端通过 `wss://203.0.113.10:80/api/v1/nodes/connect`（及浏览器访问 `https://203.0.113.10:80/`）可正常握手与收发数据。
4. **控制面反代安全加固（`control-plane/src/api.ts` 与 `kernel/http.ts`）**：
   - **修复反代回环 `allowEphemeral` 误判**：经 SSH `-R` 隧道抵达 QNAP `127.0.0.1:3090` 的公网请求，其 `socket.remoteAddress` 是 `127.0.0.1`，但带有 Caddy 注入的 `X-Forwarded-For` / `Forwarded` 请求头。必须在 `control-plane/src/api.ts` 中收紧 `local` 判断：
     ```ts
     const forwarded = Boolean(
       request.headers["x-forwarded-for"] || request.headers["forwarded"],
     );
     const local =
       !forwarded &&
       ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
         request.raw.socket.remoteAddress ?? "",
       );
     ```
     确保任何经公网反代进入的流量**永远不能**使用仅限本机 MCP 进程使用的临时 `loom_mcp_*` Token。
   - **反代 HTTPS 场景下的模块 Cookie**：在 `control-plane/src/kernel/http.ts` 的 `issueTicket` 中，当请求来自 `https` 或经回环反代携带 `x-forwarded-proto: https` 时附加 `; Secure`，同时保持局域网 `http://192.0.2.10:3081` 无 `Secure` 正常加载插件模块。
5. **云端旧实例清理**：
   - 停止并禁用 Phase 1 部署在腾讯云的独立 `loom-server` systemd 服务；
   - 确认无遗留用户数据后归档/清空旧云端 `Loom Server` 数据目录（绝不在云端保留 `runs.sqlite`、Admin Token 等）。
   - 同时提醒用户重置此前曾在评论区泄露过的腾讯云 SSH 密码（改为仅密钥登录更佳）。

---

## 3. 统一单侧边栏工作台（Web UI 扁平化）

### 3.1 移除整站设备切换器，合流所有在线设备插件

1. **移除顶栏 `<NodeSelect>`**：
   - 删除 `web/src/App.tsx` 顶栏中的整站设备世界切换下拉框（`changeNode` 不再切换整条侧边栏）；
   - `<NodeSelect all />` 仅保留在 `/capabilities`、`/runs` 作为列表筛选器，以及在 `/plugins` 作为「目标设备选择器」；
   - `/nodes` 页面点击某台在线设备的「管理插件」按钮跳转到 `/plugins?node=<id>`，点击设备插件直接打开 `/n/<id>/p/<pluginId>`，不再跳转到无意义的 `/n/<id>` 空落地页（若直接访问 `/n/<id>` 裸路径，则展示该设备概览与快捷入口，侧边栏仍保持全局统一）。

2. **聚合工作区 Manifest 接口**：
   - 在 `control-plane/src/nodes/http.ts` 新增 `GET /api/v1/nodes/manifests`（需管理员鉴权，调用 `issueModuleTicket`，`Cache-Control: no-store`）：
     ```ts
     // 返回所有当前在线远程节点的 UI Manifest 快照
     Array<{
       node_id: string;
       node_name: string;
       ui_manifest: UiManifest;
     }>
     ```
   - `web/src/App.tsx` 在加载本机 `api.manifest()` 的同时，当存在在线远程节点时一次拉取 `api.nodeManifests()`（并在 `onlineNodeIds` 变化或插件管理变更后自动刷新），消除按需切设备才能看到远端插件的割裂感。

3. **统一侧边栏生成规则（`web/src/workspace-navigation.ts`）**：
   - `workspaceNavigation` 接收本机 `manifest` + 在线远程 `nodeManifests` + 全量 `tools`：
     - **唯一键**：本机条目仍用 `plugin.id`（路由 `/p/<id>`），远程条目用 `${nodeId}:${plugin.id}`（路由 `/n/${nodeId}/p/<id>`），支持同一插件（如 `docker-manager`、`nas-dashboard`）在本机与多个 Daemon 同时安装并排展示；
     - **分组归并**：远程插件按其 Pack / `slot.group` 归入相同分组（与本机插件自然合流）；若某插件未声明分组则归入 `个人插件`；
     - **轻量设备角标**：仅远程条目携带 `nodeId` 与 `nodeName`（本机条目不显示角标，保持零噪音）。在 `App.tsx` 的 `navRow()` 中渲染紧凑设备标签 `<span className="nav-node-badge">{item.nodeName}</span>`（如 `腾讯云`），单行截断不撑破侧边栏宽度；
     - **激活态高亮**：精确区分 `location.pathname`（`/p/docker-manager` vs `/n/tencent/p/docker-manager`）与 `runner` 页面的 `(tool.id, tool.node_id)`；
     - **命令面板（`⌘K`）**：同步包含远程插件页面与远程 Actions，展示 `[插件名] · 腾讯云`，一键直达任意设备的任意插件。

4. **面包屑与离线降级**：
   - 访问 `/n/:nodeId/p/:pluginId` 时，顶栏面包屑显示：`插件名` + 轻量标签 `[腾讯云]`；右侧保留 `能力 · N` 按钮跳转 `/capabilities/:pluginId?node=:nodeId`；
   - 若用户正停留在某远程插件页面而该 Daemon 断线，主内容区显示友好离线提示与重试/返回设备页按钮，**侧边栏其余本机及其他在线设备插件始终正常可点**。

---

## 4. 中心统一插件编排（Remote Plugin Management）

让管理员在中心 `/plugins` 页面像管理本机一样管理任意在线 Daemon 的插件包与独立插件，彻底告别 SSH 手改远程 `profile.yaml`。

### 4.1 WSS 协议扩展（`control-plane/src/nodes/protocol.ts`）

新增一对请求/响应帧 `plugin.manage` / `plugin.manage.result` 与取消帧 `plugin.manage.cancel`：

```ts
// Center -> Daemon
export const pluginManageRequest = z.discriminatedUnion("op", [
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("list") }),
  z.object({
    type: z.literal("plugin.manage"),
    req_id: requestId,
    op: z.literal("inspect_source"),
    input: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
  }),
  z.object({
    type: z.literal("plugin.manage"),
    req_id: requestId,
    op: z.literal("install_source"),
    input: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
    selected_subpaths: z.array(z.string().max(700)).min(1).max(64).optional(),
    replace_packs: z.array(nodeId).max(32).optional(),
    expected_commit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  }),
  z.object({
    type: z.literal("plugin.manage"),
    req_id: requestId,
    op: z.literal("install_pack"),
    source: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
    source_type: z.enum(["git", "local"]).optional(),
  }),
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("update_pack"), id: nodeId }),
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("uninstall_pack"), id: nodeId }),
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("update_plugin"), id: nodeId }),
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("uninstall_plugin"), id: nodeId }),
  z.object({
    type: z.literal("plugin.manage"),
    req_id: requestId,
    op: z.literal("toggle"),
    kind: z.enum(["packs", "plugins"]),
    id: nodeId,
    enabled: z.boolean(),
  }),
  z.object({ type: z.literal("plugin.manage"), req_id: requestId, op: z.literal("reload") }),
]);

// Daemon -> Center
export const pluginManageResult = z.object({
  type: z.literal("plugin.manage.result"),
  req_id: requestId,
  ok: z.boolean(),
  status: z.number().int().min(200).max(599).optional(),
  data: z.unknown().optional(),
  error: z.string().max(2000).optional(),
  details: z.array(z.string().max(500)).max(16).optional(),
});
```

- **超时策略**：`list` / `toggle` / `reload` / `uninstall_*` 为 `30s`；`inspect_source` / `install_source` / `install_pack` / `update_*` 为 `180s`（兼容远程 Git clone + 依赖安装）；
- **即时同步**：Daemon 在任何变更类操作完成后，**立刻调用 `publish()`** 主动推送最新 `catalog.update`（无需等待 5 秒轮询）；并在回复 `plugin.manage.result` 前确保快照已刷新，前端 `refreshWorkspace()` 立即看到新插件出现在统一侧边栏！
- **错误透传**：Daemon 捕获 `PackInstallError` 时返回 `{ ok: false, status: 422, error: err.message, details: [err.code] }`，中心复原为 `HubError(422, ...)`，前端 `sourceError()` 原样展示友好提示。

### 4.2 中心 HTTP 管理路由（`control-plane/src/nodes/http.ts`）

统一增加面向指定节点的插件管理路由（所有路由强制 `auth(request, true)` 管理员鉴权；当 `:nodeId === "local"` 时直接复用本机 `hub.kernel` 逻辑，保持调用方完全统一）：

- `GET /api/v1/nodes/:nodeId/packs`
- `GET /api/v1/nodes/:nodeId/plugins`
- `POST /api/v1/nodes/:nodeId/sources/inspect`
- `POST /api/v1/nodes/:nodeId/sources/install`
- `POST /api/v1/nodes/:nodeId/packs/install`
- `POST /api/v1/nodes/:nodeId/packs/:id/update`
- `DELETE /api/v1/nodes/:nodeId/packs/:id`
- `POST /api/v1/nodes/:nodeId/plugins/:id/update`
- `DELETE /api/v1/nodes/:nodeId/plugins/:id`
- `POST /api/v1/nodes/:nodeId/:kind/:id/toggle`
- `POST /api/v1/nodes/:nodeId/plugins/reload`

### 4.3 `/plugins` 与 `SourceDialog` 前端交互

- 当存在任意远程节点时，`/plugins` 页头下方显示简洁的「目标设备」切换条（`本机` | `腾讯云 · 在线` | `离线设备(置灰)`），支持 URL 查询参数 `/plugins?node=<id>` 直达；
- 选定目标设备后，页面展示该设备已安装的 Pack 与插件列表，所有操作（`+ 添加插件`、`启用/停用`、`检查并更新`、`卸载`、`重新加载插件`）均作用于该目标设备；
- `SourceDialog` 顶部显示目标设备标签（并允许在安装前切换目标在线设备），其余 GitHub 链接解析/子路径勾选流程与本机 100% 一致；
- 操作成功后同时刷新本机与远程 `nodeManifests` 及 `catalog`，侧边栏与 `/capabilities` 秒级更新。

---

## 5. 跨设备内核总线打平：`engines` 与 `summaries`

Phase 1 已打平 `actions` 与 `http/ui`。Phase 2 将剩余两条核心内核总线 `engines` 与 `summaries` 一并下沉到 `NodeRegistry` 透明打平。

### 5.1 跨设备 `engines`（AI 执行引擎总线）

#### 目标体验
- 在中心运行的 `loom-bot`、`task-board` 等插件调用 `ctx.engines.list()` 时，自动看到本机引擎 + 所有在线 Daemon 注册的引擎（例如 `Codex`、`DSH`、`Codex (腾讯云)`）；
- 选中远程引擎后，拉取模型列表 `ctx.engines.listModels()` 与执行任务 `ctx.engines.run()` 全部由内核通过 WSS 透明转发到目标 Daemon 执行，**上层插件零改动即可支持多机算力调度**。

#### 类型与 ID 规范（`control-plane/src/kernel/types.ts`）
- `EngineDescriptor` 增加可选只读元字段：
  ```ts
  export interface EngineDescriptor {
    id: string; // 本机保持原 ID（如 "codex"）；远程为 "<nodeId>:<engineId>"（如 "tencent:codex"）
    pluginId: string;
    name: string; // 远程引擎展示名附带设备名，如 "Codex (腾讯云)"，兼容现有下拉框
    description?: string;
    nodeId?: string; // "local" 或远程 nodeId
    nodeName?: string; // 本机名或远程设备显示名
    status: "ready" | "unconfigured" | "unavailable" | "error";
    statusDetail?: string;
    defaultModel?: string;
    supportsResume?: boolean;
    supportsMcp?: boolean;
  }
  ```

#### WSS 协议扩展（`control-plane/src/nodes/protocol.ts`）
1. **快照上报**：`Snapshot` 新增可选字段 `engines?: EngineDescriptor[]`（兼容旧节点缺省为空数组）。Daemon 在 `hello` 与 `catalog.update` 中附带本机 `EngineRegistry` 的快照列表（脱敏后上报）。
2. **拉取模型**：`engine.list_models` (`{ req_id, engine_id, refresh? }`) → `engine.list_models.result` (`{ req_id, ok, models?, error? }`)，超时 `30s`。
3. **执行与取消**：
   - `engine.run` (`{ req_id, engine_id, prompt, workdir, model?, reasoning_effort?, native_session_id?, sandbox?, mcp?: { enabled: true } }`)
   - `engine.cancel` (`{ req_id }`) — 当调用方 `AbortSignal` 触发时立即通知远端中止子进程
   - `engine.run.result` (`{ req_id, result: EngineRunResult }`) — 超时 `20 min`（与长程 AI 推理一致）
4. **安全的跨节点 MCP Bridge（零中心 Token 外泄）**：
   - 当中心调用方在 `EngineRunRequest` 中传入 `mcpBridge` 且目标引擎在远程 Daemon 上时：
     - **严禁**把中心的 `LOOM_TOKEN` 或本地文件路径发往远端；
     - 中心在 `NodeLink` 为本次 `req_id` 登记对应的授权上下文（即调用方创建 `mcpBridge` 时的 `Identity` / 作用域），并向 Daemon 发送 `mcp: { enabled: true }`；
     - Daemon 的 `agent.ts` 为该 `req_id` 在自身回环端口生成一次性代理端点（仅限该 run 生命周期有效、独立随机本地密钥），并组装本机 `cli.js mcp` 所需 `McpBridgeConfig` 传给远端引擎；
     - 远端 `cli.js mcp` 发往该回环端点的请求仅允许 **5 条 MCP 白名单控制面路径**（`GET /api/v1/catalog`、`GET /api/v1/actions/:fqn`、`POST /api/v1/actions/:fqn/invoke`、`GET /api/v1/runs`、`GET /api/v1/runs/:run_id`），由 `agent.ts` 封装为 `hub.mcp_http` 帧经 WSS 回传中心，中心以该 `req_id` 绑定的受限 `Identity` 执行本地控制面路由并返回 `hub.mcp_http.result`；
     - 运行结束或取消后立即吊销该 `req_id` 的 MCP 代理会话。
   - 结果：跑在腾讯云或笔记本上的 AI 引擎，也能在严格权限与审计约束下安全调用 QNAP 中心的连接器、记忆与全部能力，且**不暴露任何中心长期凭据**。

### 5.2 跨设备 `summaries`（看板态势摘要总线）

#### 目标体验
- `nas-dashboard` 等看板调用 `ctx.summaries.collect({ locale, timeoutMs, signal })` 时，同时拿到本机与所有在线 Daemon 上插件注册的摘要卡片（例如腾讯云的 Docker / 主机运行摘要），合并展示在统一看板中，且点击远程卡片直接跳转到 `/n/<nodeId>/p/<pluginId>`。

#### 类型与路由规范（`control-plane/src/kernel/types.ts`）
- `SummaryCard` 增加可选元字段：
  ```ts
  export interface SummaryCard {
    id: string;
    pluginId: string;
    nodeId?: string;
    nodeName?: string;
    // 其余字段保持不变
  }
  ```

#### WSS 协议与聚合逻辑
1. 新增帧：`summary.collect` (`{ req_id, locale, timeout_ms }`) → `summary.collect.result` (`{ req_id, cards: SummaryCard[] }`)。
2. 中心 `SummaryRegistry.forOwner()` 在收集本机卡片的同时，并发向所有在线 `NodeLink` 广播 `summary.collect`（单节点独立超时、独立兜底，任何远端慢响应或断线均返回 `[]`，**绝不拖慢或阻断本机卡片返回**）。
3. 中心对每张远程卡片做严格校验、脱敏（`hub.redact`）与字段归一化：
   - 标注 `nodeId`、`nodeName`；
   - 将卡片 `id` 保持原值或确保跨节点不冲突（消费者按 `(nodeId, pluginId, id)` 区分，或在 `SummaryCard.id` 保持唯一性如 `${nodeId}:${card.id}`）；
   - 自动将安全的相对路由 `card.route` 与 `item.route`（如 `/p/docker-manager`、`/capabilities/...`）重写为跨节点路由（`/n/${nodeId}/p/docker-manager`、`/capabilities/...?node=${nodeId}`）；
   - 为保持现有 `nas-dashboard` 开箱即用可读性，若 `subtitle` 不含 `nodeName`，中心将其归一化为 `subtitle ? `${nodeName} · ${subtitle}` : nodeName`。

---

## 6. 测试与验收门禁

### 6.1 自动化测试覆盖（`control-plane` + `web`）

1. **反代安全回归**：
   - 验证携带 `X-Forwarded-For` 的 `127.0.0.1` 请求**无法**使用 `loom_mcp_*` 临时 Token（返回 `401`）；
   - 验证 `x-forwarded-proto: https` 下 `issueTicket` 正确附加 `Secure`，而直连 HTTP 局域网不附加 `Secure`。
2. **远程插件编排协议与 HTTP 路由**：
   - Mock 远端 `loom node` 连入中心后，通过 `/api/v1/nodes/:nodeId/packs`、`plugins`、`sources/inspect`、`sources/install`、`toggle`、`uninstall`、`reload` 完整闭环测试，验证操作后中心立刻收到 `catalog.update` 并刷新目录与 UI Manifest；
   - 验证离线节点返回 `503 node_offline`，非管理员返回 `403`。
3. **跨设备 `engines` 与 `summaries` 单元测试**：
   - 远端注册 Mock Engine，验证中心 `ctx.engines.list()` 合并返回 `nodeId:engineId`、`listModels()` 与 `run()` 透传成功、`AbortSignal` 触发 `engine.cancel`；
   - 验证带 `mcpBridge` 的远程 `engine.run` 通过 `hub.mcp_http` 安全调用中心受限工具、拒绝白名单外路径、结束后立即失效；
   - 远端注册 Mock Summary，验证中心 `ctx.summaries.collect()` 并发汇聚、路由自动重写为 `/n/<nodeId>/p/...`、单节点超时不拖慢本机卡片。
4. **前端单侧边栏与 `/plugins` 目标设备测试**：
   - `workspaceNavigation` 合并本机与多台在线远程节点插件、同名插件并存、角标与路由正确；
   - 确认顶栏不再渲染整站设备切换器。

### 6.2 真实双机生产拓扑验收清单（QNAP + 腾讯云）

1. **QNAP 唯一大脑就位**：
   - QNAP (`http://192.0.2.10:3081/`) 正常运行全部现有插件与数据（`memory`、`channels`、`loom-bot`、`connectors`、`nas-dashboard`、`docker-manager`、`task-board`、`subscriptions`、`ai-engines`）；
   - `media` / `music` / `mihomo` 等生产容器零重启、零改动。
2. **腾讯云降级为无状态网关 + 受限反向隧道**：
   - 旧腾讯云独立 `loom-server` 已停止禁用且无遗留业务数据；
   - QNAP → 腾讯云受限 SSH `-R 127.0.0.1:13081:127.0.0.1:3090` 稳定常驻；
   - 公网访问 `https://203.0.113.10:80/` 与局域网访问 `http://192.0.2.10:3081/` 看到**完全一致的 QNAP 大脑数据、会话、插件与能力**。
3. **腾讯云作为薄 Daemon 接入 QNAP 大脑**：
   - 在 QNAP 中心注册节点 `id=tencent`、`name=腾讯云`，在腾讯云启动 `loom node --hub ws://127.0.0.1:13081 --token-file ...`；
   - 在中心 `/plugins` 页面切换目标设备为 `腾讯云`，**完全通过 Web UI** 给腾讯云远程安装至少一个轻量插件（如适配云主机的监控/运维插件），安装后秒级出现在统一侧边栏并带 `腾讯云` 角标；
   - 同一侧边栏中无需切换世界，可交替点击本机（QNAP）插件与 `腾讯云` 插件；
   - 在统一看板中可同时看到本机摘要卡片与远程设备摘要卡片（若已安装对应提供 summary 的插件），`/nodes` 页面显示 `腾讯云` 在线及实时延迟。
4. **Chromium 视觉验收**：
   - 截取桌面端与移动端核心页面截图（统一侧边栏含本机 + `腾讯云` 角标、远程插件页面、`/plugins` 选定 `腾讯云` 管理页、`/nodes` 在线状态），验证暗/亮双主题排版整洁、无溢出、无控制台报错。
