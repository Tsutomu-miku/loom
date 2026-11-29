# Codex 实施手册 — 连接器受控写通道（`connectors.mutate`）与三档写权限

本手册指导 **Codex** 按 [`docs/23-connectors-managed-writes.md`](../docs/23-connectors-managed-writes.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，在 `Tsutomu-miku/loom-plugins/plugins/connectors` 中落地三档 `writeMode`、`connectors.mutate`（`risk: "write"`，免审批直通）以及升级版 `skills/connectors-api-guide.md` 与能力面板 UI，并在 QNAP 常驻工作台完成安全验收。

> **安全与运维红线**：
> - **绝不重启、修改或变更 QNAP 线上任何容器及网络，绝不切换用户线上 Mihomo 节点**；
> - **绝不在验收时真正执行 `transfer_retry` / `/transfer/manual` 去移动或改名用户的真实媒体文件**（端到端写入闭环在自动化单测与本地 mock 中全量跑通；实机仅做安全只读校验与权限拦截验证）；
> - `connectors.mutate` **严禁放行 `DELETE`**、路径穿越、破坏性/系统配置/认证凭据黑名单路径；
> - 绝不在代码、日志、Commit、截图或评论中泄露任何密码、API Key、Token、Cookie 或 JWT；
> - 本轮无需改动 Loom 微内核（全部改动收敛在 `loom-plugins/plugins/connectors`）；升级 QNAP 前先备份 `profile.yaml` 与 SQLite。

---

## 1. 必读真源

1. [`docs/23-connectors-managed-writes.md`](../docs/23-connectors-managed-writes.md) — 本轮 `writeMode` 三档权限、`connectors.mutate` 契约、黑名单与 MoviePilot/`PiAgentBridge` 指南真源
2. [`docs/22-capability-transparency-and-connectors-v2.md`](../docs/22-capability-transparency-and-connectors-v2.md) — 连接器只读透传、递归脱敏与能力面板规范

---

## 2. 分步实施清单（4 步）

### Step 1：三档 `writeMode` 与 `connectors.mutate` 后端实现（`Tsutomu-miku/loom-plugins/plugins/connectors`）
1. **三档写权限模型（`records.mjs` & `host.mjs`）**：
   - 新增 `writeMode: "read_only" | "safe_writes" | "managed_writes"`，向后兼容旧记录（`allowWrites: false → "read_only"`，`allowWrites: true → "safe_writes"`）；
   - `/connections` 与 `connectors.list` 同时输出 `writeMode` 与兼容布尔 `allowWrites`；
2. **新增 `connectors.mutate` Action（`risk: "write"`，`timeout_seconds: 120`）**：
   - 在 `actions.mjs` 注册 `mutate`：输入 `{ connectorId, method: "POST" | "PUT", path, query?, body?, form? }`（`body` 与 `form` 互斥，序列化 `body` ≤ 128KB）；
   - 权限门禁：仅当目标连接器 `enabled && writeMode === "managed_writes"` 放行，否则返回 `managed_writes_required`；
   - 路径护栏：复用 `checkPath` 并严格拦截破坏性/停机/核心配置/命令执行/认证凭据路径黑名单（确保放行正常业务写路径如 `/api/v1/transfer/manual`、`/api/v1/plugin/PiAgentBridge/transfer_retry/preview`、`/api/v1/plugin/PiAgentBridge/transfer_retry`、`/api/v1/media/scrape/...`、`/api/v2/torrents/addTags`、`/proxies/...`、`/Library/Refresh` 等）；
   - 复用目标连接器已托管的认证与直连客户端（上游超时 `60000ms`），输出经全量密钥 `Redactor` + 递归敏感键名脱敏 + 响应大小上限保护（≤ 64KB），完整保留上游 `success`/`message`/`errmsg`/`plan_hash`/`data`；
   - 新增面向能力面板的管理员试跑路由 `POST /connections/:id/mutate`（直接复用同一套护栏与脱敏逻辑）；
3. **升级 `skills/connectors-api-guide.md`**：
   - 按 `docs/23` 第三节补齐 `connectors.mutate` 用法、MoviePilot 管理员 JWT 认证说明、以及完整核对过的 **MoviePilot 重新整理失败视频两段式指南**（优先 `PiAgentBridge`：`transfer_history/{id}` → `/api/v1/media/search` → `transfer_retry/preview` → `transfer_retry`；无插件时回退原生 `/api/v1/transfer/manual`），并补充 qBit（`form`）/Jellyfin/Mihomo 常用写操作示例。

### Step 2：升级连接器 Web UI（`ui/editor.js`、`ui/entry.js`，中英文同步）
1. **编辑弹窗**：将「允许写入」改为清晰的三档选择 `writeMode`（`只读` / `仅白名单与扩展端点` / `受控完整写`）并附安全边界说明；选中 `moviepilot` 时提示「如需使用 TMDB 搜索、重新整理或管理写接口，请选“用户名密码登录（JWT）”并开启“受控完整写”」；
2. **连接器卡片**：展示当前权限徽标（`只读` / `白名单写` / `受控完整写`）；
3. **能力面板**：在 `managed_writes` 连接器上提供「受控写试跑（`POST` / `PUT`）」（支持 JSON `body` 与 `form`，含 MoviePilot `PiAgentBridge` 预览预设模板，试跑前弹出轻量确认提示），并在 MCP 能力清单中展示 `connectors.mutate` 状态。

### Step 3：全量单元测试与合入 `main`
- 补齐测试覆盖：
  - 旧 `allowWrites` 平滑兼容映射到 `writeMode`；
  - `connectors.mutate` 在 `read_only` / `safe_writes` 被拦返回 `managed_writes_required`；
  - `managed_writes` 下 `POST` JSON、`POST` form（qBit）、`PUT`（Mihomo）均正常走通并复用认证；
  - 严格拦截 `DELETE`、路径穿越、破坏性/核心配置/凭据黑名单路径、以及 `body`+`form` 同时传入；
  - 完整模拟 **MoviePilot JWT 登录 → 查失败历史 → 搜 TMDB → `PiAgentBridge/transfer_retry/preview` → `transfer_retry`** 端到端闭环与脱敏断言；
- 在 `loom-plugins` 跑通全部 `typecheck / lint / test / build` 并合入 `main`。

### Step 4：QNAP 常驻工作台热更新与安全验收（`http://192.168.31.82:3081/`）
1. 备份常驻工作台 `profile.yaml` 与 SQLite；热更新 `connectors` 插件，核验现有 MoviePilot / Mihomo / qBittorrent / Jellyfin 连接器数据平滑兼容无损；
2. **实机安全验证（绝不动线上容器、绝不移动真实媒体文件）**：
   - 验证编辑弹窗展示三档 `writeMode` 与 MoviePilot JWT 指引；
   - 验证当前 `read_only` 的 MoviePilot 连接器调 `connectors.mutate` 被精准拦截返回 `managed_writes_required`；
   - 验证宿主 `/capabilities/connectors/mutate` 能正常看到 `connectors.mutate` 契约与更新后的 `skills/connectors-api-guide.md` 指南；
   - 核对线上所有容器 ID/网络/启动时间与 Mihomo 节点选择零变化；
3. 附 **3~4 张 Chromium 暗/浅双主题截图**（连接器卡片三档权限徽标、MoviePilot 编辑弹窗三档选择与 JWT 提示、能力面板含 `connectors.mutate` 与新版 `skills`、浅色抽检），汇报最新提交链接，并用简明 2 步提示用户如何把 MoviePilot 切为管理员 JWT + `受控完整写` 后在微信实测重新整理！
