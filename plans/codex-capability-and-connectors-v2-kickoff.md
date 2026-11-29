# Codex 实施手册 — 全平台能力透明化与连接器 v2 范式重构

本手册指导 **Codex** 按 [`docs/22-capability-transparency-and-connectors-v2.md`](../docs/22-capability-transparency-and-connectors-v2.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，完成 **Loom 宿主原生能力透明化** 与 **`connectors` 连接器 v2 范式重构（受控全量只读透传 + 工具 API 知识 + 全驱动扩展端点 + 交互式能力工作台）**，并在 QNAP 常驻工作台完成实机端到端验收。

> **不可逾越的红线**：
> - **绝不重启、修改或变更 QNAP 线上 `media`、`music`、`mihomo`、`debian-runtime` 容器及网络，绝不切换用户线上 Mihomo 代理节点**；
> - `connectors.query` **严禁放行 `GET` 以外的任何 HTTP 方法**，严禁放行路径穿越与敏感凭据导出路径，响应必须经过全量密钥 `Redactor` + 递归敏感键名脱敏；
> - **永久工程纪律**：严禁对诊断类上游数据做有损裁剪（禁止再丢弃布尔 `status`、`errmsg`、路径等关键字段），驱动测试 fixture 必须核对真实上游数据结构，禁止手编失真 mock；
> - 绝不在代码、日志、Commit、截图或工单评论中泄露任何 API Key、Token、Cookie、JWT 或密码；
> - 升级 QNAP 常驻工作台前必须先备份 `profile.yaml` 与 SQLite 数据库。

---

## 1. 必读真源

1. [`docs/22-capability-transparency-and-connectors-v2.md`](../docs/22-capability-transparency-and-connectors-v2.md) — 本轮平台级能力透明与连接器 v2 范式重构真源
2. [`docs/21-external-connectors-plugin.md`](../docs/21-external-connectors-plugin.md) — 连接器基础架构、直连传输与白名单写能力参考
3. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与 `.lm-*` 原语规范

---

## 2. 分步实施清单（5 步）

### Step 1：Loom 宿主原生能力透明化（`Tsutomu-miku/loom`）
1. **插件页顶栏自动呈现「能力 · N」快捷入口（`web/src/App.tsx`）**：
   - 当当前页面为任意插件扩展页 `/p/<pluginId>` 且 `/api/v1/catalog` 中存在该插件的已加载 Actions 时，顶栏自动显示紧凑入口按钮 `能力 · N`（`Capabilities · N`），点击直达 `/capabilities/<pluginId>`；
2. **升级宿主 `/capabilities` 与 `/capabilities/:tool/:action` 能力工作台（`web/src/App.tsx`、`views.tsx`、`panels.tsx`）**：
   - 在能力详情/试跑页清晰展示插件的 **`skills` 文档**（可折叠/展开，让人类直观看到与 Bot 相同的能力说明书）；
   - 优化试跑结果展示：同时提供结构化摘要视图与完整可复制 JSON 透视；
   - 在能力目录中补齐与对应插件页 `/p/<pluginId>` 的双向跳转；
3. 跑通 `loom` 全部 `typecheck / lint / test / build`。

### Step 2：`connectors` 后端范式升级（`Tsutomu-miku/loom-plugins/plugins/connectors`）
1. **新增受控全量只读透传能力 `connectors.query`（`risk: "read"`）**：
   - 支持所有已启用连接器（`moviepilot` / `qbittorrent` / `jellyfin` / `mihomo` / `custom-http`），统一复用该连接器已托管的认证与直连 HTTP 客户端；
   - 输入：`{ connectorId, path, query?, filter?: { field, equals?, contains? }, limit? }`；
   - 安全护栏：仅限 `GET`、严格路径规范化与防穿越、拒绝敏感凭据导出路径黑名单、响应体上限保护 + 全量密钥 `Redactor` + 递归敏感键名脱敏（`password`/`secret`/`token`/`api_key`/`cookie`/`authorization` 等）+ 列表过滤（支持布尔 `equals: false`）与截断提示（`truncated`、`totalMatched`）；
   - 当对分页接口（如 MoviePilot `/api/v1/history/transfer`）传了 `filter` 且首页命中不足 `limit` 时，支持有限安全翻页扫描（如最多 5 页）以便真正筛出目标记录而不空手而归；
2. **内置工具 API 知识目录（Skills + 结构化模板）**：
   - 新增 `skills/connectors-api-guide.md` 并在 `plugin.yaml` 声明 `skills: [skills/connectors-api-guide.md]`，准确记录 MoviePilot、qBittorrent、Jellyfin、Mihomo 常用只读端点、分页/筛选参数及真实返回字段（重点注明 MoviePilot `history/transfer` 的布尔 `status` 与 `errmsg`）；
   - 为各驱动导出结构化 `apiCatalog`（只读端点预设模板，含 MoviePilot 的「整理失败记录」「全部整理记录」「订阅」「下载」「站点」「插件」等，Mihomo 的「代理组」「活跃连接」「路由规则」等），并在 `/connections` 与 `connectors.list` 返回；
3. **全驱动支持附加声明式扩展端点 + 消除有损字段裁剪**：
   - 放开 `endpoints` 扩展支持至全部 5 个驱动，复用各驱动认证并通过 `connectors.http_read` / `connectors.http_write` 暴露；
   - 全面核对 `moviepilot`、`qbittorrent`、`jellyfin`、`mihomo` 驱动，彻底修复 `moviepilot` 丢弃布尔 `status` 与 `errmsg` / `src` / `dest` 的问题（看板摘要卡如有近期整理失败同步提示），禁止再对诊断字段做有损裁剪；
   - 新增面向前端能力面板的受控只读试跑路由 `POST /connections/:id/query`（admin 鉴权，直接复用 `connectors.query` 同一套安全与脱敏逻辑）。

### Step 3：升级连接器 Web UI 为「连接管理 + 交互式能力工作台」（`plugins/connectors/ui/`）
1. 在每张连接器卡片增加 `[能力面板]` 按钮（跳转「能力面板」Tab 并自动选中该连接器）；
2. 将「能力与联动」Tab 升级为真正的交互式 **`能力面板`**（严格遵守 `docs/15` + `docs/18`，中英文同步）：
   - 顶部连接器切换条 + `[在宿主能力中心打开 ↗]`（跳 `/capabilities/connectors`）；
   - **只读 API 快捷试跑区**：点击任意内置只读模板自动填充 `path` / `query` / `filter`（也可手填任意 `GET` 路径），点 `[试跑查询]` 实时展示结构化摘要表 + 可折叠完整脱敏 JSON + 耗时与条数；
   - **MCP 能力契约区**：列出该连接器的全部标准 Actions（`connectors.query` + 专用 Actions + 扩展端点），展示参数与风险标签并提供 `[去宿主试跑]`；
   - **扩展端点管理**：允许为任意驱动（不只是 `custom-http`）增删改声明式扩展端点。

### Step 4：真实契约单测与合入 `main`
- 在 `loom-plugins` 补齐全面测试：
  - `connectors.query` 跨驱动认证复用、仅 `GET` 强制、路径穿越与敏感路径拦截、递归键名脱敏、布尔 `filter.equals: false` 与分页过滤、截断保护；
  - `moviepilot` 使用真实上游布尔 `status: false` + `errmsg` + `src/dest` fixture 测试；
  - 专用驱动附加声明式扩展端点测试；
- 在 `loom` 与 `loom-plugins` 分别跑通全部 `typecheck / lint / test / build` 并合入各自 `main`。

### Step 5：QNAP 实机端到端验收（`http://192.168.31.82:3081/`，绝不动线上容器/网络/代理节点）
1. 备份 `profile.yaml` 与 SQLite；升级 `loom` 至最新 `main`，热更新 `connectors` 插件；
2. **实机验证 3 大闭环**：
   - ① 打开 `/p/connectors` 与 `/p/nas-dashboard`，核验宿主顶栏均自动呈现「能力 · N」入口，点进 `/capabilities/connectors` 可见 `skills/connectors-api-guide.md` 能力指南与试跑表单；
   - ② 在 `/p/connectors` 的「能力面板」选中 **MoviePilot**，一键试跑「整理失败记录」与「全部整理记录」，并切换 **Mihomo** 试跑「代理组 / 活跃连接」，核验页面直接返回真实脱敏数据（含真实 `status` 与 `errmsg`）；
   - ③ 在 **Loom Bot** 中用真实引擎提问「查询 MoviePilot 最近整理失败的记录和失败原因」，实证 Bot 经 `loom mcp` 透明调用 `connectors.query` 并准确回报实机查询结果；
3. 核对线上所有业务容器与 `debian-runtime` 的 ID/网络/启动时间、Mihomo 当前节点及已有业务数据零变化；附 **4~5 张 Chromium 暗/浅双主题截图**（顶栏「能力」入口 + 宿主能力中心含 `skills`、连接器能力面板实跑 MoviePilot 结果、连接器能力面板实跑 Mihomo 结果、Loom Bot 实测回答或浅色主题抽检）及两仓最新提交链接。
