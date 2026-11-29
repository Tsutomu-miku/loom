# Codex 实施手册 — NAS 看板插件（`nas-dashboard`）与插件只读态势摘要契约（`summaries`）

本手册指导 **Codex** 按 [`docs/19-nas-dashboard-and-summary-registry.md`](../docs/19-nas-dashboard-and-summary-registry.md)、[`docs/18-ai-engines-wechat-and-ui-polish.md`](../docs/18-ai-engines-wechat-and-ui-polish.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，完成微内核 `summaries` 态势摘要契约、已有插件摘要接入、全新 `nas-dashboard`（NAS 看板）插件（替代旧 `nas-status`），并在 QNAP 常驻工作台完成端到端验收。

> **安全与运维红线**：
> - **绝不重启、修改或影响 QNAP 线上 `media`、`music`、`mihomo` 容器**，也不重新创建 `debian-runtime`（所有主机指标均已在 `debian-runtime` 实测直接可读）；
> - 绝不在代码、日志、Commit、截图或工单评论中泄露任何 Token、Secret 或凭据；
> - 严禁在 `nas-dashboard` 里硬编码其他插件名称/数据结构或硬编码用户的私人局域网服务端口；
> - 所有 UI 必须严格遵守 `docs/15` + `docs/18` 原语（`.lm-tabs` 下划线导航、`.lm-segmented`、`.lm-banner`、`.lm-dialog`，暗/浅双主题一致），严禁散落杂乱内联样式；
> - 升级 QNAP 常驻工作台前必须先完整备份 `profile.yaml` 与 SQLite 数据库。

---

## 1. 必读真源

1. [`docs/19-nas-dashboard-and-summary-registry.md`](../docs/19-nas-dashboard-and-summary-registry.md) — 本轮 `summaries` 契约与 `nas-dashboard` 完整架构真源
2. [`docs/18-ai-engines-wechat-and-ui-polish.md`](../docs/18-ai-engines-wechat-and-ui-polish.md) — UI 视觉体系与去硬编码规范
3. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — Loom 设计系统与视觉门禁

---

## 2. 分步实施清单（5 步）

### Step 1：Loom 微内核新增 `summaries` 态势摘要注册表 + 轻量 UI 原语（`Tsutomu-miku/loom`）
1. 在 `control-plane/src/kernel/types.ts` 中新增 `SummaryTone`、`SummaryMetric`、`SummaryItem`、`SummaryCard`、`SummaryRegistration`、`Summaries`，并在 `PluginContext` 暴露 `summaries` 与 `registerSummary()`；
2. 新增 `control-plane/src/kernel/summaries.ts`（`SummaryRegistry`，与 `channels.ts` / `engines.ts` 同构），在 `ContributionRegistry` 中接入：
   - 校验 `id` 格式与唯一性，插件 `dispose` 自动注销；
   - `collect({ locale, timeoutMs, signal })` 并行拉取，单卡独立超时（默认 2500ms）与错误隔离，所有文本经所属插件 `Redactor` 脱敏与限长，`route` 仅放行站内相对路径 `/...`；
3. 在 `web/src/styles/primitives.css` 补充 `.lm-grid-4`（4→2→1 响应式网格）与 `.lm-progress` / `.lm-progress-bar`（5px 语义进度条）；
4. 编写 `control-plane/test/` 单元测试覆盖注册、并发收集、超时与异常隔离、脱敏、非法路由拦截与 `dispose` 自动清理；跑通 `typecheck / lint / test / build`。

### Step 2：已有插件接入 `registerSummary()` 与 `docker-manager.inventory` Action（`Tsutomu-miku/loom-plugins`）
1. **`docker-manager`**：
   - 新增只读 Action `docker-manager.inventory`（`risk: "read"`）：返回容器汇总统计与精简容器清单；
   - 注册 `ctx.registerSummary()` 贡献「Docker 容器」摘要卡（15s 内存缓存，总数/运行中/异常或停止/受保护 + 异常容器明细 + 跳转 `/p/docker-manager`）；
2. **`notification-center`**：
   - 注册 `ctx.registerSummary()` 贡献「通知中心」摘要卡（未读数、今日通知数、最近 2 条未读标题 + 跳转 `/p/notification-center`）；
3. **`subscriptions`**：
   - 注册 `ctx.registerSummary()` 贡献「账单与订阅」摘要卡（活跃订阅数、折合月均支出、未来 14 天内即将续费项 + 跳转 `/p/subscriptions`）；
4. 顺带将上一轮待合并的 DSH MCP 补丁（若尚未合入 `loom-plugins` 的 `main`）一并核对收口至 `main`。

### Step 3：实现全新 `nas-dashboard` 插件并移除旧 `nas-status`（`Tsutomu-miku/loom-plugins/plugins/nas-dashboard`）
1. **主机遥测采集器（`collector.mjs`，可注入 mock 方便单测）**：
   - 读取 `/proc/stat`（两次采样差值，启动时做 150ms 基线预采样避免首屏 0%）、`/proc/cpuinfo`、`/proc/loadavg`、`/proc/uptime`；
   - 读取 `/proc/meminfo`（真实占用 `MemTotal - MemAvailable` + Buffers/Cached + Swap）；
   - 使用 Node 24 `fs.statfsSync` 读取默认主存储卷 `/home/node` 及用户配置的自定义路径；
   - 读取 `/sys/class/hwmon/hwmon*`（如 QNAP `coretemp`：`Package id 0` 与 `Core 0~3` 实时温度），无传感器环境优雅返回 `null`；
   - 读取 `/proc/net/dev` 过滤回环与虚拟桥/veth，按时间差计算实时 `RX / TX` 吞吐速率；
2. **后台采样、24h SQLite 历史与阈值告警（`host.mjs`）**：
   - 每 `10s` 更新内存 60 点实时环形缓冲（供 KPI Sparkline 与顶栏挂件），每 `60s` 写入 `<dataDir>/metrics.sqlite` 并自动裁剪超过 24 小时的数据；
   - 可选阈值告警（CPU / 内存 / 磁盘 / 温度 / 受关注服务离线）：连续 2 次确认 + 30 分钟冷却去重，通过 `ctx.getService("notify")?.send({ category: "ops", level: "warn", groupKey, url: "/p/nas-dashboard" })` 推送；
3. **快捷服务导航与受控探活**：
   - 用户可增/改/删/排序服务卡片（最多 50 条，存 `ctx.kv`，**禁止硬编码私人服务端口**）；
   - 仅允许无内嵌凭据的 `http:`/`https:` URL，禁用重定向跟踪，单次超时 3000ms，不读响应体，并发限流，记录在线状态与延迟 `latencyMs`；
4. **标准 Actions（底层透明，供 `loom-bot` 直接调用）**：
   - `nas-dashboard.overview`（`read`）
   - `nas-dashboard.check_services`（`read`）
   - `nas-dashboard.history`（`read`）
5. **双 UI 入口（中英文同步，严格遵循 `docs/15` + `docs/18`）**：
   - **顶栏实时微挂件（`topbar.widget`）**：`● NAS · CPU XX% · MEM XX% · XX°C`（按健康度显示语义色点，点击直达 `/p/nas-dashboard`）；
   - **主页面 `/p/nas-dashboard`**：`.lm-tabs` 下划线 3 Tab：
     - `总览`：4 联核心 KPI 卡（含进度条与纯内联 SVG Sparkline）+ 快捷服务导航墙（分组 `.lm-segmented` 筛选 + 探活绿点与延迟 + 新增/编辑弹窗）+ 动态发现的 Loom 生态态势区（`ctx.summaries.collect()` + 渠道/AI 引擎概览，点击直达）；
     - `历史趋势`：`.lm-segmented`（`1h / 6h / 24h`）+ `.lm-grid-2` 4 张纯原生 SVG 趋势折线图（CPU / 内存 / 温度 / 网络吞吐，标注当前/平均/峰值，零第三方图表库）；
     - `服务与告警`：节点与存储卷路径配置、快捷服务列表管理、阈值告警开关与冷却配置；
6. 从 `loom-plugins/plugins/` 移除废弃的旧 `nas-status/` 并更新 `loom-plugins/README.md`。

### Step 4：自动化测试与合入 `main`
- 在 `loom` 与 `loom-plugins` 跑通全部 `typecheck / lint / test / build`：
  - 验证 `SummaryRegistry` 超时隔离、异常降级、脱敏与注销；
  - 验证 `nas-dashboard` 的 `/proc` / `hwmon` / `statfs` 解析、24h SQLite 裁剪、服务探活 SSRF 防护、连续确认+冷却告警与 3 个 Actions；
  - 验证 `docker-manager` / `notification-center` / `subscriptions` 摘要卡；
- 将 `loom` 与 `loom-plugins` 推送并合入 `main`。

### Step 5：QNAP 常驻工作台上线与实机闭环验收（`http://192.168.31.82:3081/`）
1. 备份常驻工作台 `profile.yaml` 与 SQLite；升级 `loom` 至最新 `main`，卸载旧 `nas-status`，更新 `docker-manager`、`notification-center`、`subscriptions` 并通过页面安装 **`nas-dashboard`**；
2. **实机端到端验证（绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - 核验顶栏实时挂件显示真实 CPU/内存/温度且点击直达 `/p/nas-dashboard`；
   - 核验总览页展示真实 N5105 CPU、~23.2 GiB 内存、10.6 TB 存储池、真实 `coretemp` 温度、实时网络吞吐与 70+ 天运行时长，且生态态势区自动显示 `Docker 容器`（21 容器）、`通知中心`、`账单与订阅` 摘要卡；
   - 验证在服务卡片中添加/探活一个本机可读服务（验收后可保留合理示范或清理测试项），并验证历史趋势 SVG 曲线正常渲染；
   - 在 `loom-bot` 中实测经 `loom mcp` 透明调用 `nas-dashboard.overview` 与 `docker-manager.inventory`，确认 Bot 能准确回报实时 NAS 状态；
   - 核对已有业务数据无损，线上 `media`/`music`/`mihomo` 容器 ID 与启动时间零变化；
3. 用 Chromium 在 1440×900 & 1024×768 下检查暗/浅双主题并附 **4~5 张实机截图**（总览暗色含顶栏微挂件、历史趋势 SVG 页、服务与告警设置页、`loom-bot` 调用 NAS 看板能力截图或浅色主题抽检），附两仓最新提交链接。
