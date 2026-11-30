# Codex 实施启动手册：Loom 单中心多 Daemon 统一与拓扑反转（Phase 2）

> 本手册基于 [`docs/25-unified-center-and-multi-daemon.md`](../docs/25-unified-center-and-multi-daemon.md) 编写，面向 Codex 直接落地代码改造、自动化测试与双机生产拓扑反转部署。

---

## 0. 任务目标与安全红线

### 核心交付目标
1. **软件侧（`Tsutomu-miku/loom`）**：
   - 反代安全加固（`api.ts` 防 `X-Forwarded-For` 误判 `local`、`kernel/http.ts` 反代 `Secure` Cookie 处理）；
   - 中心统一插件编排（WSS `plugin.manage` 帧 + `/api/v1/nodes/:nodeId/...` 管理 API + `/plugins` 与 `SourceDialog` 目标设备选择）；
   - 统一单侧边栏（移除顶栏整站 `<NodeSelect>`、新增 `GET /api/v1/nodes/manifests`、侧边栏合并本机与在线远程插件并展示轻量设备角标、`⌘K` 命令面板合流）；
   - 跨设备 `engines` 总线打平（`Snapshot.engines` + `engine.list_models` / `engine.run` / `engine.cancel` + 零中心凭据外泄的 `hub.mcp_http` 安全 MCP Bridge）；
   - 跨设备 `summaries` 总线打平（`summary.collect` 并发扇出 + 单节点超时隔离 + 自动路由重写 `/n/:nodeId/p/...`）。
2. **部署拓扑反转（QNAP NAS = 唯一全局大脑；腾讯云 = 无状态公网网关 + 薄 Daemon）**：
   - 停止并清理腾讯云上旧的独立 `loom-server` 实例（确保云端零业务数据/零 SQLite/零 Admin Token）；
   - 断开 QNAP 上 Phase 1 反向连往腾讯云的临时 `loom node`（若有未提交改动一并清理）；
   - 建立 QNAP → 腾讯云 **受限密钥 SSH `-R 127.0.0.1:13081:127.0.0.1:3090` 加密反向隧道**（常驻自动重连，绕过 `HTTP_PROXY`/`mihomo`）+ 腾讯云 Caddy HTTPS/WSS/SSE 反向代理到 `127.0.0.1:13081`；
   - 在 QNAP 中心注册 `tencent`（`腾讯云`）节点，并在腾讯云启动薄 `loom node` 指向 `ws://127.0.0.1:13081`；通过中心 `/plugins` 页面给 `腾讯云` 远程安装至少一个真实可用插件完成端到端实测。

### 绝对红线（违背即失败）
- **严禁重启、重建或修改 QNAP 上的 `media`、`music`、`mihomo` 等生产容器**；
- **严禁在腾讯云落盘任何用户业务数据、记忆、连接器凭据、微信会话或 QNAP Admin Token**；
- **严禁在代码、日志、文档或 Issue 评论中打印任何 Token、密钥或密码**；
- **严禁在腾讯云使用 root/无限制 SSH 密钥建立反向隧道**——必须使用 `restrict,port-forwarding,permitlisten="127.0.0.1:13081"` 最小权限约束，且 `13081` 只绑定 `127.0.0.1`；
- 变更 QNAP / 腾讯云任何配置或服务前必须先做好备份。

---

## 1. 代码改造实施顺序（建议分步提交）

### Step 1：反代安全加固（`control-plane/src/api.ts`、`control-plane/src/kernel/http.ts`）
1. 在 `api.ts` 的 `identity()` 中收紧 `local` 判断：若存在 `x-forwarded-for` 或 `forwarded` 请求头，强制 `local = false`，禁止反代流量使用仅限本机 MCP 的临时 `loom_mcp_*` Token。
2. 在 `kernel/http.ts` 的 `issueTicket()` 中，当 `request.protocol === "https"` 或（来自 loopback 且 `request.headers["x-forwarded-proto"] === "https"`）时附加 `; Secure`，同时保证 LAN 直连 HTTP（`http://192.0.2.10:3081`）仍可正常加载插件 ESM。
3. 补齐单元测试验证上述两种场景。

### Step 2：中心统一插件编排（WSS `plugin.manage` + HTTP API）
1. `control-plane/src/nodes/protocol.ts`：
   - 定义 `pluginManageRequest`（覆盖 `list`、`inspect_source`、`install_source`、`install_pack`、`update_pack`、`uninstall_pack`、`update_plugin`、`uninstall_plugin`、`toggle`、`reload`）、`pluginManageResult`、`pluginManageCancel`。
2. `control-plane/src/nodes/registry.ts`：
   - 扩展 `NodeLink.pending` 与 `receive()` 支持 `plugin.manage.result`；
   - 新增 `NodeLink.managePlugins(frame, timeoutMs, signal)`（安装/更新/检查 180s，其余 30s；abort 时发送 `plugin.manage.cancel`）。
3. `control-plane/src/nodes/agent.ts`：
   - 处理 `plugin.manage` 帧并调用本地 `hub.kernel` / `hub.changePlugins` / `hub.reload`；
   - 捕获 `PackInstallError` 透传 `status: 422` 与 `details: [err.code]`；
   - 所有变更类操作完成后**立即触发 `publish()`** 推送最新 `catalog.update`，保证中心秒级同步。
4. `control-plane/src/nodes/http.ts`：
   - 注册 `/api/v1/nodes/:nodeId/{packs,plugins,sources/inspect,sources/install,...}` 管理路由（强制管理员鉴权；`:nodeId === "local"` 直接走本机逻辑）；
   - 新增 `GET /api/v1/nodes/manifests` 返回所有在线远程节点的 `{ node_id, node_name, ui_manifest }[]` 并签发 `issueModuleTicket`。
5. 编写端到端协议 + HTTP 测试验证远程安装、启停、更新、卸载与错误码透传。

### Step 3：跨设备 `engines` 与 `summaries` 内核总线打平
1. `control-plane/src/kernel/types.ts`：
   - `EngineDescriptor` 增加 `nodeId?: string`、`nodeName?: string`；
   - `SummaryCard` 增加 `nodeId?: string`、`nodeName?: string`。
2. `control-plane/src/nodes/protocol.ts`：
   - `Snapshot` 增加可选 `engines?: EngineDescriptor[]`（兼容缺省）；
   - 新增 `engine.list_models` / `engine.list_models.result`、`engine.run` / `engine.run.result` / `engine.cancel`、`hub.mcp_http` / `hub.mcp_http.result`；
   - 新增 `summary.collect` / `summary.collect.result`。
3. `control-plane/src/hub.ts` & `control-plane/src/kernel/kernel.ts` & `control-plane/src/kernel/engines.ts` & `control-plane/src/kernel/summaries.ts`：
   - `hub.nodeSnapshot()` 附带脱敏后的本机 `engines` 列表；
   - `EngineRegistry` 支持注入 `RemoteEngineProvider`（由 `NodeRegistry` 提供）：
     - `list()` 合并本机 + 所有在线远程引擎（远程 ID 规范为 `${nodeId}:${engineId}`，展示名带 `(${nodeName})`）；
     - `get()` / `listModels()` / `run()` 按 ID 透明分发到本机或对应 `NodeLink`；
     - 远程 `run()` 若携带 `mcpBridge`，中心在 `NodeLink` 上为该 `req_id` 绑定受限 MCP 代理作用域（不传输中心 Token），Daemon 启动本地回环代理仅放行 5 条 MCP 路径并通过 `hub.mcp_http` 转发至中心执行；run 结束/取消立即清理。
   - `SummaryRegistry` 支持注入 `RemoteSummaryCollector`（由 `NodeRegistry` 提供）：
     - `collect()` 并发收集本机与所有在线 Daemon 摘要卡片，单节点超时/错误严格隔离；
     - 自动校验、脱敏、标注 `nodeId`/`nodeName`，并将安全相对路由重写为 `/n/${nodeId}/p/...` 或 `?node=${nodeId}`，为 `subtitle` 补充设备标识。
4. 编写 `engines`（含 `mcpBridge` 越权路径拦截、取消中止）与 `summaries`（含路由重写、单节点超时隔离）自动化测试。

### Step 4：Web 统一单侧边栏与 `/plugins` 目标设备管理
1. `web/src/api.ts`：
   - 新增 `nodeManifests()` 调用 `GET /api/v1/nodes/manifests`；
   - 扩展 `packs`、`plugins`、`inspectSource`、`installSource`、`toggle`、`updatePack`、`uninstallPack`、`updatePlugin`、`uninstallPlugin`、`reloadPlugins` 接受可选 `nodeId?: string` 参数（非空且非 `"local"` 时请求 `/api/v1/nodes/${nodeId}/...`）。
2. `web/src/workspace-navigation.ts`：
   - 合并本机与在线远程节点插件至统一分组树；远程条目带 `nodeId`、`nodeName` 与 `/n/${nodeId}/p/...` 链接，key 用 `${nodeId}:${pluginId}` 支持多机同名插件共存。
3. `web/src/App.tsx` & `web/src/styles.css`：
   - **移除顶栏 `<NodeSelect>`** 整站设备切换器；
   - 侧边栏 `navRow` 为远程插件渲染紧凑设备角标 `.nav-node-badge`；本机插件不渲染角标；
   - 顶栏面包屑在远程插件页展示设备标签；`⌘K` 命令面板包含所有在线设备插件与能力；
   - 优化 `/n/:nodeId` 裸路径与远程设备离线提示，保证侧边栏始终统一且可用。
4. `web/src/plugins-view.tsx` & `web/src/source-dialog.tsx` & `web/src/nodes-view.tsx`：
   - `/plugins` 顶部增加目标设备选择器（仅存在远程设备时显示，支持 `/plugins?node=<id>`）；
   - `SourceDialog` 支持显示/切换目标在线设备并安装插件到该设备；
   - `/nodes` 设备卡片按钮调整为「管理插件」（跳 `/plugins?node=<id>`）与「查看能力」（跳 `/capabilities?node=<id>`）；
   - 补充中英文翻译 `web/src/translations.ts` 与前端单测。

### Step 5：本地全量质量门禁
在 `nas-hub` 目录执行：
```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
全部通过后再合并 / 部署。

---

## 2. 双机生产拓扑反转与实测步骤

> 执行顺序：**先备齐代码与构建 → 清理旧云端独立服务与 QNAP 反向附着 → 升级 QNAP 主脑 → 建受限反向隧道 + 配腾讯云 Caddy 网关 → 接入腾讯云薄 Daemon → 端到端实测与 Chromium 截图**。

### 2.1 升级前只读盘点与备份
1. 检查 QNAP `debian-runtime` 当前 `loom` 进程、分支、`data/profile.yaml` 与 `data/db/`；备份 `profile.yaml` 和数据库（不停止 `media`/`music`/`mihomo`）。
2. 检查腾讯云 `203.0.113.10` 当前运行的 `loom-server` systemd 服务、Caddyfile 与端口监听情况，备份现有 `/etc/caddy/Caddyfile`。

### 2.2 拆除倒置拓扑
1. **QNAP 侧**：如果 Phase 1 曾在 QNAP 挂了连往腾讯云的 `loom node` 进程或分支临时改动，安全停止该 `loom node` 进程并清理干净。
2. **腾讯云侧**：停止并 `disable` 原 `loom-server` systemd 服务，核查其数据目录确无用户需要保留的数据后归档/清空（确保云端零业务数据残留）。

### 2.3 升级并验证 QNAP 全局大脑
1. 将包含 Phase 2 代码的 `main`（或合入 PR 后）部署到 QNAP `debian-runtime` 并重新构建启动 Loom Server (`0.0.0.0:3090`)。
2. 验证局域网 `http://192.0.2.10:3081/health` 与全部既有插件（`memory`、`channels`、`loom-bot`、`connectors`、`nas-dashboard`、`docker-manager`、`task-board`、`subscriptions`、`ai-engines`）完好在线。

### 2.4 建立 QNAP → 腾讯云受限加密反向隧道 + Caddy 网关
1. **腾讯云侧**：
   - 创建无 Shell 隧道用户 `loom-tunnel`（或为专用受限密钥配置 `authorized_keys`）：
     `restrict,port-forwarding,permitlisten="127.0.0.1:13081" ssh-ed25519 <QNAP_TUNNEL_PUBKEY> qnap-loom-tunnel`
   - 校验 `/etc/ssh/sshd_config` 允许远端端口转发且 `GatewayPorts no`，配置 `ClientAliveInterval 15` / `ClientAliveCountMax 3`；
   - 更新 `/etc/caddy/Caddyfile`：`:80`（保持现行可用 TLS 监听端口）反向代理到 `127.0.0.1:13081`（配置 `flush_interval -1` 支持 SSE，透传 WebSocket 与 `X-Forwarded-Proto` / `X-Forwarded-For`），执行 `caddy reload`。
2. **QNAP `debian-runtime` 侧**：
   - 生成专用 `ed25519` 隧道私钥（权限 `0600`），写入 pinned `known_hosts`；
   - 按 [QNAP 常驻运行说明](../deploy/qnap/README.md) 启动隧道守护脚本（显式清空 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`），建立 `-R 127.0.0.1:13081:127.0.0.1:3090`；
   - 验证在腾讯云本机 `curl -sS http://127.0.0.1:13081/health` 返回 `{"ok":true}`，且 `ss -tlnp` 确认 `13081` 仅绑定 `127.0.0.1`；
   - 验证公网访问 `https://203.0.113.10:80/health` 返回 `{"ok":true}`，登录后的工作台与 `http://192.0.2.10:3081/` 数据 100% 同步。

### 2.5 腾讯云作为薄 `loom node` Daemon 接入 QNAP 大脑
1. 在 QNAP 大脑创建节点：`id: "tencent"`、`name: "腾讯云"`、`tags: ["cloud"]`；
2. 将签发的 `loom_node_*` Token 写入腾讯云私有文件（权限 `0600`）；
3. 更新腾讯云上的 Loom 构建产物（仅用于运行 `loom node` CLI），通过 systemd 常驻启动：
   ```bash
   loom node --hub ws://127.0.0.1:13081 --token-file /path/to/loom-node.token --data /var/lib/loom-node
   ```
4. 验证 QNAP 大脑 `/api/v1/nodes` 显示 `tencent` (`腾讯云`) 为 `online` 且具备延迟读数。

### 2.6 端到端闭环验收与 Chromium 截图
1. 在浏览器打开公网入口 `https://203.0.113.10:80/`（并交叉核对局域网 `http://192.0.2.10:3081/`）：
   - 核对顶栏已无整站设备切换器，侧边栏单列表展示全部 QNAP 本机插件；
   - 打开 `/plugins`，将目标设备切换为 `腾讯云`，**通过 Web UI 直接粘贴 GitHub 插件链接**为 `腾讯云` 安装一个真实可用的轻量插件（例如 `Tsutomu-miku/loom-plugins` 中的 `nas-dashboard` 或 `docker-manager` 等云主机可运行的插件）；
   - 安装完成后无需刷新整站，确认统一侧边栏立即出现该插件并带 `腾讯云` 角标；
   - 点击该插件验证远程 UI 加载、API 调用与 `能力` 抽屉全部正常；
   - 若该插件提供 `summary`，返回本机看板验证跨设备摘要卡片聚合及点击跳转正常；
   - 确认 `media`/`music`/`mihomo` 容器状态与 uptime 未受任何影响；
2. 拍摄并附上 Chromium 验收截图（含统一侧边栏、`/plugins` 选定 `腾讯云`、远程插件界面、`/nodes` 在线列表，明/暗双主题均检查无异常），在 Issue 评论中向用户汇报结果并提醒重置此前暴露过的腾讯云密码。
