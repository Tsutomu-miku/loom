# Codex 实施手册 — Loom 多设备节点底座（Phase 1）

本手册指导 **Codex** 按 [`docs/24-multi-device-nodes-phase1.md`](../docs/24-multi-device-nodes-phase1.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，在 `Tsutomu-miku/loom` 中落地 Phase 1 原生多设备节点底座（`NodeRegistry` + 反向 WSS 隧道 + `loom node` 边缘守护进程 + Action/MCP 跨节点路由 + 插件 Web UI/API 透明透传 + 「设备管理」页），并在 QNAP 常驻工作台通过临时双进程完成端到端实机验证后恢复干净单机态。

> **安全与运维红线**：
> - **绝不重启、修改或变更 QNAP 线上 `media`、`music`、`mihomo` 容器及网络**；
> - **严禁在任何 URL query、日志、Commit、截图或评论中泄露节点令牌或管理员 Token**（节点令牌仅通过 WS 升级 Header `Authorization: Bearer ...` 传递，落库仅存 `sha256` 哈希，且创建/轮换弹窗截图须遮挡明文令牌或展示演示态）；
> - 远程插件 HTTP 透传**严禁将中心管理员 `Authorization` / `Cookie` 转发给边缘节点**；
> - 升级 `runs.sqlite`（v2 → v3）必须零损平滑迁移；升级 QNAP 前先备份 `profile.yaml` 与全部 SQLite；
> - 实机双进程演练验收结束后，**务必停止临时 `loom node` 进程、删除临时演练节点并清理临时目录**，让常驻工作台回到干净单机态。

---

## 1. 必读真源

1. [`docs/24-multi-device-nodes-phase1.md`](../docs/24-multi-device-nodes-phase1.md) — Phase 1 多设备节点协议、路由规则、安全边界与 UI 规范真源
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与 `.lm-*` 原语规范

---

## 2. 分步实施清单（6 步）

### Step 1：SQLite v3 节点表与 `NodeRegistry` + WSS 反向隧道（`Tsutomu-miku/loom/control-plane`）
1. 在 `control-plane/package.json` 添加轻量依赖 `ws`（与 `@types/ws` devDep）；
2. 在 `control-plane/src/store.ts` 中平滑升级数据库 `user_version` 从 `2` 到 `3`，创建 `nodes` 表（仅存 `token_hash`，不存明文），提供节点 CRUD、令牌轮换、令牌哈希鉴权与最近在线元信息更新；
3. 新增 `control-plane/src/nodes/protocol.ts` 与 `control-plane/src/nodes/registry.ts`（`NodeRegistry`）：
   - 挂载到 Fastify `app.server` 的 HTTP `upgrade`（精确匹配 `/api/v1/nodes/connect`），校验 `Authorization: Bearer loom_node_...` 失败直接拒 `401`；
   - 实现 `hello`、`catalog.update`、`action.invoke`、`action.log`、`action.result`、`action.cancel`、`http.proxy`、`http.response` 帧收发与请求多路复用（超时、单帧大小上限、同 ID 重连替换旧连接）；
   - 实现 `15s` Ping / `45s` 超时离线检测、RTT `latencyMs` 追踪，并在状态变更（带简短防抖）时发射内核事件 `core.node.offline` / `core.node.online`；
4. 在 `control-plane/src/api.ts` 新增管理员节点接口：`GET /api/v1/nodes`、`POST /api/v1/nodes`、`POST /api/v1/nodes/:id/rotate-token`、`DELETE /api/v1/nodes/:id`、`GET /api/v1/nodes/:id/ui/manifest`。

### Step 2：三条跨节点透明管道（`hub.ts`、`protocol.ts`、`mcp.ts`、`kernel/http.ts`）
1. **Action & MCP 跨节点路由**：
   - `catalogSchema`、`describeSchema`、`invokeSchema` 增加可选 `node_id`；`catalog_list` 返回每项附 `node_id` 与 `node_name`，默认聚合 `local` + 全部 `online` 远程节点；
   - 实现智能目标解析：显式 `node_id` 精确匹配；未传时唯一命中自动路由、多节点同名返回 `409` 并列出候选节点；离线返回 `503 node_offline`；
   - 中心统一完成 `Scope`、`allow_write`、`input_schema` 校验与 `risk: "confirm"` 审批，再派发远程执行并把流式 `action.log` 写入中心日志与 SSE；节点断线时自动将该节点进行中任务标记为 `failed (node_disconnected)`；
   - `Run` 记录带 `node_id` 字段；
2. **远程插件 Web UI & API 透明透传（`kernel/http.ts`）**：
   - 新增 `GET /api/v1/nodes/:nodeId/p/:pluginId/ui/*` 与 `ALL /api/v1/nodes/:nodeId/p/:pluginId/*`；
   - 严格过滤请求头（绝不转发中心 `Authorization` / `Cookie`）与响应头（强制 `x-content-type-options: nosniff`），限体 `12 MB`、超时 `30s`。

### Step 3：实现 `loom node` 边缘守护进程子命令（`control-plane/src/nodes/agent.ts` & `cli.ts`）
1. 新增 `control-plane/src/nodes/agent.ts`：
   - 复用现有 `Store`、`Kernel`、`Registry` 在边缘加载本地 `profile.yaml` 与本地插件（**不监听公网端口**）；
   - 主动建立出站 WS(S) 连接（`http→ws`、`https→wss`），通过请求头传 `Authorization: Bearer <token>`，指数退避自动重连；
   - 上报 `hello`（含脱敏后的 `catalog`、完整 `contracts` 与 `ui_manifest`），响应 `action.invoke`（流式回传 `action.log` 与 `action.result`）、`action.cancel` 与 `http.proxy`；
   - 优雅处理 `SIGINT` / `SIGTERM` 关闭内核与连接；
2. 在 `control-plane/src/cli.ts` 接入 `node` 子命令，支持 `--hub`/`LOOM_HUB_URL`、`--token`/`LOOM_NODE_TOKEN`、`--token-file`/`LOOM_NODE_TOKEN_FILE`、`--data-dir`/`LOOM_DATA_DIR`、`--profile`/`LOOM_PROFILE_FILE`。

### Step 4：工作台前端「设备管理」+ 节点感知（`web/src/`，严守 `docs/15` + `docs/18`）
1. 在 `core-workbench.ts` 注册「设备管理（`/nodes`）」系统页，在前端实现节点列表、在线/延迟状态、`[+ 添加设备]` 弹窗（一次性令牌 + 复制启动命令）、`[轮换令牌]`、`[删除]` 与 `[切换查看]`；
2. 顶栏轻量节点切换器：**仅在存在 ≥ 1 个远程节点时显示**（单机模式完全隐藏，零视觉干扰）；切到远程节点时通过 `/n/:nodeId/p/:pluginId` 透明挂载远程插件页面，`SlotMount` 自动将 `entry_url` / `apiFetch` / `apiResponse` / `invokeAction` 绑定至目标 `nodeId`，并在页顶清晰提示当前所属设备与「返回本机」；
3. `/capabilities` 与 `/runs` 补齐节点筛选与 `node_id` 徽标，试跑远程 Action 自动携带 `node_id`。

### Step 5：全面自动化测试与合入 `main`
- 新增 `control-plane/test/nodes.test.mjs`，实跑 Hub + 真实 `loom node` 双实例覆盖：
  - 数据库 v2 → v3 无损迁移；
  - 节点注册、哈希存库、脱敏、非法/轮换/吊销令牌拒 `401`；
  - `catalog_list` 聚合、唯一远程自动路由、同名冲突 `409`、显式 `node_id` 执行；
  - 远程 `confirm` 动作中心审批门禁 + 流式日志；
  - 远程插件 UI/API 透明透传 + 不泄露中心 `Authorization` 断言；
  - 断线 `core.node.offline` + 运行中任务标 `failed` + 重连自动恢复 `core.node.online`；
- 跑通 `loom` 全部 `typecheck / lint / test / build` 并合入 `main`。

### Step 6：QNAP 常驻工作台升级与双进程实机演练验收（`http://192.168.31.82:3081/`）
1. 备份常驻工作台 `profile.yaml` 与全部 SQLite；升级工作台至最新 `loom` `main`（验证原有数据与插件 100% 无损）；
2. **临时双进程端到端实测（绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - 在「设备管理」创建临时节点 `edge-demo`，在 `debian-runtime` 内拉起临时 `loom node` 进程（独立临时目录 + 一个轻量只读插件）反向连入本机中心；
   - 验证「设备管理」在线状态与延迟、通过节点切换透明打开 `edge-demo` 的远程插件页、并在 `loom-bot` 经 `loom mcp` 实测调用 `edge-demo` 远程只读 Action 准确返回；
3. **清理还原单机态**：
   - 停止临时 `loom node` 进程、在「设备管理」删除 `edge-demo`、清理临时目录；
   - 核验常驻工作台回到干净单机态（顶栏无多余节点切换器）、原有全部插件业务数据及线上容器 ID/网络/启动时间完全一致；
4. 附 **4 张 Chromium 实机截图**（演练期「设备管理」双节点在线页、添加设备弹窗令牌已打码、透明打开远程节点插件页、以及清理后的单机态确认截图）与最新提交链接。
