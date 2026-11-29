# Codex 实施手册 — 外部工具统一连接器插件（`connectors`）

本手册指导 **Codex** 按 [`docs/21-external-connectors-plugin.md`](../docs/21-external-connectors-plugin.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，完成微内核 `registerSummary` 运行期动态注册增强与全新的统一 **`connectors`** 插件（内置 `qBittorrent`、`Jellyfin`、`Mihomo`、`MoviePilot` + 通用声明式 `custom-http` 驱动），并在 QNAP 常驻工作台完成实机只读连通与看板/Bot 联动验收。

> **安全与运维红线**：
> - **绝不重启、修改或变更 QNAP 线上 `media`、`music`、`mihomo`、`debian-runtime` 容器及它们的 Docker 网络**；
> - 实机验证 **Mihomo** 时**只能做只读查询（版本 / 代理组 / 延迟）**，**严禁切换用户线上代理节点或修改 Mihomo 配置**；
> - `connectors` 所有驱动**严禁暴露删除种子、删除文件、修改核心配置等破坏性接口**；
> - 所有凭据（密码、API Key、Bearer Secret、Cookie、JWT）必须严格脱敏，绝不出现在日志、API 响应、截图、Commit 或工单评论中；
> - 升级 QNAP 常驻工作台前必须先备份 `profile.yaml` 与 SQLite 数据库。

---

## 1. 必读真源

1. [`docs/21-external-connectors-plugin.md`](../docs/21-external-connectors-plugin.md) — 本轮 `connectors` 插件架构、5 驱动 API 契约与安全边界真源
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与 `.lm-*` 原语规范

---

## 2. 分步实施清单（5 步）

### Step 1：Loom 微内核允许 `registerSummary` 运行期动态注册/注销（`Tsutomu-miku/loom`）
1. 在 `control-plane/src/kernel/registry.ts` 中移除 `registerSummary` 内的 `register();` 限制，使其与 `registerChannel`、`registerEngine` 对齐，支持插件运行期随用户增删连接器动态注册/注销摘要卡（仍保留 `owner.active` 校验与 `dispose` 自动清理）；
2. 在 `control-plane/test/` 补齐运行期动态注册/注销摘要卡与 `dispose` 清理单测；
3. 跑通 `loom` 全部 `typecheck / lint / test / build`。

### Step 2：实现统一 `connectors` 核心传输层与 5 大驱动（`Tsutomu-miku/loom-plugins/plugins/connectors`）
1. **直连 HTTP 传输客户端（`client.mjs`）**：
   - 默认使用 `node:http` / `node:https` 直连（彻底绕过 `NODE_USE_ENV_PROXY=1` 与 `HTTP_PROXY=http://mihomo:7890`，解决 Node 24 不识别 `NO_PROXY` CIDR 的坑），支持按连接器勾选 `useProxy`；
   - 严格校验 `baseUrl` / `webUrl`（仅 `http:` / `https:`，无内嵌凭据），超时控制、响应体上限裁剪（防止大响应打爆内存）、全量密钥 `Redactor` 脱敏与清晰网络诊断错误码；
2. **4 个专用轻驱动 + 1 个通用声明式驱动（`drivers/`）**：
   - **`qbittorrent`**：WebUI API v2（Cookie 登录 + `403` 自动重登 / 免密白名单）、摘要卡、`qbit_status`（`read`）、`qbit_control`（`write`，仅暂停/恢复/限速/备用限速，拒 delete）、`qbit_add`（`write`）；
   - **`jellyfin`**：`X-Emby-Token`、摘要卡（库计数 + 正在播放）、`jellyfin_status`（`read`）、`jellyfin_scan`（`write`）；
   - **`mihomo`**：可选 Bearer Secret、摘要卡（主 `Selector` 组与当前节点 + 模式 + 连接数）、`mihomo_proxies`（`read`）、`mihomo_test_delay`（`read`）、`mihomo_switch`（`write`，校验目标确为 `Selector` 组）；
   - **`moviepilot`**：支持 `API Token` 或 `username + password` JWT 登录与过期续期、兼容 v2/v3 子接口优雅降级、摘要卡、`moviepilot_status`（`read`）、`moviepilot_search`（`read`）、`moviepilot_subscribe`（`write`，无删除接口）；
   - **`custom-http`**：支持 `none/bearer/header/basic`、健康探活摘要卡、用户声明式端点（最多 20 条，仅 `GET/POST/PUT`，拒 `DELETE` 与路径穿越）、`http_read`（`read`）与 `http_write`（`write`）；
3. **宿主集成（`host.mjs`）**：
   - 注册 `connectors.list` 及上述全部标准 Actions（`connectorId` 在单实例时可选自动选中）；
   - 为每个 `enabled && showInDashboard` 的连接器动态调用 `ctx.registerSummary(...)`（15~30s 缓存，不刷爆目标工具），增删改启停时实时同步；
   - 可选离线告警（`alertOnOffline`，连续 2 次确认 + 30 分钟冷却，推送 `ctx.getService("notify")`）。

### Step 3：实现简洁优雅的 Web UI（`ui/`，严格遵循 `docs/15` + `docs/18`，中英文同步）
1. 侧栏单入口 `/p/connectors`（名称「外部连接器」/ `Connectors`）；
2. `.lm-page` + `.lm-tabs` 下划线 2 Tab（`已接入工具` / `能力与联动`）：
   - **`已接入工具`**：按驱动类型 `.lm-segmented` 筛选 + `.lm-grid-2` 连接器卡片（在线绿点、版本/延迟、看板状态徽标、`[打开原版 ↗]`、`[测试连接]`、`[编辑]`、`[删除]`）+ `.lm-dialog` 新增/编辑弹窗（按驱动动态切表单、分离 `baseUrl`/`webUrl`、`custom-http` 端点编辑器）；
   - **`能力与联动`**：动态列出所有已启用连接器暴露的 MCP Actions（带风险徽标）与看板摘要卡状态，附 `loom-bot` 自然语言调用示例；
3. 更新 `loom-plugins/README.md` 纳入 `connectors`。

### Step 4：自动化测试与合入 `main`
- 在 `loom-plugins` 补齐全面测试：直连绕过 `HTTP_PROXY`、URL/路径/脱敏安全、5 个驱动完整 mock 行为（含 qBit Cookie 重登与拒 delete、Mihomo 非 Selector 拦截、MoviePilot JWT 续期与 404 降级、custom-http 读写风险隔离与拒 DELETE）、动态摘要卡注册与离线冷却告警；
- 在 `loom` 与 `loom-plugins` 均通过 `typecheck / lint / test / build` 并合入各自 `main`。

### Step 5：QNAP 常驻工作台上线与实机只读闭环验收（`http://192.168.31.82:3081/`）
1. 备份常驻工作台 `profile.yaml` 与 SQLite；升级 `loom` 至最新 `main`，通过页面从 `loom-plugins` 安装 **`connectors`**；
2. **实机安全验证（绝不动线上容器与网络、绝不切换用户代理节点）**：
   - 接入实机 **Mihomo** 连接器（API `http://mihomo:9090`，原版 UI `http://192.168.31.82:5301`，如 Mihomo 未设 secret 则留空，若有 secret 则仅在容器内安全核对绝不打印），点击 `[测试连接]` 实证直连绕过 `HTTP_PROXY` 返回真实版本与延迟；
   - 打开 **NAS 看板（`/p/nas-dashboard`）**，实证生态态势区已自动动态出现 **Mihomo** 实时摘要卡（显示当前代理组、节点与活跃连接数）；
   - 在 **Loom Bot** 中用真实引擎经 `loom mcp` 调用 `connectors.list` 与 `connectors.mihomo_proxies`（纯只读），实证 Bot 能准确回报当前外部连接器与代理状态；
   - 核对已有业务数据无损，线上 `media`/`music`/`mihomo`/`debian-runtime` 容器 ID、网络与启动时间完全一致；
   - 在交付说明中如实提示用户：`qBittorrent` / `Jellyfin` / `MoviePilot` 当前位于 `media_default` 网桥，若需从 `debian-runtime` 内的 `connectors` 直连它们，需用户后续确认网络互通方式；
3. 用 Chromium 在 1440×900 & 1024×768 实拍暗/浅双主题 **4~5 张截图**（`外部连接器` 主页含真实 Mihomo 在线卡片、弹窗含 `custom-http` 声明式端点编辑器、`能力与联动` 页、NAS 看板自动出现 Mihomo 卡片实机图、浅色抽检），附两仓最新提交链接。
