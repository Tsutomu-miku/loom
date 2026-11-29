# 19. NAS 看板插件（`nas-dashboard`）与插件只读态势摘要契约（`summaries`）规范

> **背景与定位**：Loom 运行在用户的 QNAP NAS 上，用户希望拥有一块**一眼掌握整台 NAS 运行状态、常用服务入口与 Loom 全平台生态态势**的「NAS 看板」插件，同时取代早期硬编码 `online: true` 的占位插件 `nas-status`。
>
> 为严格贯彻 Loom「**万物皆插件 + 插件底层透明 + 零硬编码 + 统一克制美学**」的设计理念，本规范包含两部分：
> 1. **微内核极薄新增 `summaries` 态势摘要注册表**（与 `channels`、`engines` 完全同构）：任何插件均可自愿贡献一张轻量、只读、无副作用的摘要卡片（不污染 `runs.sqlite` 审计表），让 `nas-dashboard` 零硬编码动态汇聚全平台状态；
> 2. **独立插件 `nas-dashboard`**（`loom-plugins/plugins/nas-dashboard/`）：提供 **实时主机遥测（CPU / 负载 / 内存 / 存储 / 核心温度 / 网络吞吐 / 运行时长）+ 24h 历史趋势（纯 SVG）+ 可配置快捷服务导航与探活 + 动态生态态势卡片 + 阈值告警联动 `notify` + 实时顶栏微挂件**，并通过标准 Actions 透明开放给 `loom-bot`（在微信/网页直接问 NAS 状态）。

---

## 一、总体架构

```mermaid
flowchart LR
  subgraph Host["QNAP 主机只读遥测（零额外特权）"]
    Proc["/proc/stat · meminfo · loadavg · uptime · net/dev"]
    Disk["fs.statfsSync(/home/node 等数据卷)"]
    Temp["/sys/class/hwmon (coretemp 封装与各核心温度)"]
  end

  subgraph Kernel["Loom 微内核（零业务硬编码）"]
    Sum["summaries 只读态势注册表\nctx.registerSummary() / ctx.summaries.collect()"]
    Bus["channels · engines · notify"]
  end

  subgraph Plugins["自愿贡献摘要的任意插件"]
    DM["docker-manager\n(容器态势 + inventory Action)"]
    NC["notification-center\n(未读数与最近通知)"]
    SUB["subscriptions\n(月均支出与近期续费)"]
    Future["任意未来插件（即装即显）"]
  end

  subgraph Dash["nas-dashboard 插件（替代旧 nas-status）"]
    Col["实时采样器 + 24h SQLite 历史 + 阈值告警"]
    Probe["快捷服务导航墙 + 受控 HTTP/TCP 探活"]
    UI["主页面 /p/nas-dashboard + 顶栏实时状态挂件"]
    Act["标准 Actions：overview · check_services · history"]
  end

  Host --> Col
  DM & NC & SUB & Future -- "registerSummary()" --> Sum
  Sum & Bus --> Dash
  Col -- "超阈值 → notify.send()" --> Bus
  Act -. "经 loom mcp 透明供 Bot 查询" .-> Bot["loom-bot / 外部 Agent"]
```

---

## 二、微内核极薄增强（`Tsutomu-miku/loom`）

### 2.1 `summaries` 只读态势注册表（`control-plane/src/kernel/summaries.ts` & `types.ts`）

> **为什么需要 `summaries` 而不是轮询 `invoke_action`？**
> 看板页面每 10~30 秒刷新一次，如果通过 `/api/v1/actions/.../invoke` 轮询其他插件，会在 `runs.sqlite` 产生大量无意义审计日志；而通过私有 `getService` 则会造成插件间硬编码耦合。`summaries` 沿用 `channels` / `engines` 同构模式，约 70 行代码，让任何插件以统一、只读、脱敏、隔离超时的方式向任意总览看板贡献状态卡片。

#### 类型定义（`control-plane/src/kernel/types.ts`）

```ts
export type SummaryTone = "ok" | "warn" | "danger" | "info" | "neutral";

export interface SummaryMetric {
  label: string;
  value: string;
  tone?: SummaryTone;
}

export interface SummaryItem {
  label: string;
  detail?: string;
  tone?: SummaryTone;
  route?: string;
}

export interface SummaryCard {
  id: string;                     // 插件内唯一 ID，如 "docker-containers"
  pluginId: string;               // 内核自动填充
  title: string;                  // 如 "Docker 容器"
  subtitle?: string;
  route?: string;                 // 点击跳转路由，如 "/p/docker-manager"
  status: SummaryTone;
  order?: number;                 // 默认 100
  metrics: SummaryMetric[];       // 最多 6 项核心指标
  items?: SummaryItem[];          // 最多 5 条重点明细（如异常容器、未读标题、即将续费）
  updatedAt: string;
}

export interface SummaryRegistration {
  id: string;                     // /^[a-z][a-z0-9._-]{1,64}$/
  order?: number;
  collect(options: {
    locale: "zh" | "en";
    signal: AbortSignal;
  }):
    | Omit<SummaryCard, "id" | "pluginId" | "order">
    | null
    | Promise<Omit<SummaryCard, "id" | "pluginId" | "order"> | null>;
}

export interface Summaries {
  collect(options?: {
    locale?: "zh" | "en";
    timeoutMs?: number;           // 单卡超时，默认 2500ms，上限 8000ms
    signal?: AbortSignal;
  }): Promise<SummaryCard[]>;
}

// PluginContext 新增：
readonly summaries: Summaries;
registerSummary(registration: SummaryRegistration): () => void;
```

#### 安全与可靠性不变量
1. **全局唯一与自动注销**：`id` 格式校验 + 全局唯一（或 `<pluginId>:<id>` 防冲突）；插件 `dispose` 时自动移除其注册的全部 summary；
2. **故障与慢查询隔离**：`summaries.collect()` 并行拉取各已注册卡片，对每张卡片套用独立 `AbortSignal.timeout(timeoutMs)`；某插件抛错或超时时返回降级状态卡（或安全忽略并记录脱敏原因），**绝不拖垮整个看板**；
3. **自动脱敏与裁剪**：所有 `title`、`subtitle`、`metrics`、`items` 经所属插件 `Redactor` 脱敏并限长，`route` 仅允许站内安全相对路径（`/^\/(?!\/)/`），严禁注入外链脚本。

### 2.2 宿主 `primitives.css` 轻量补齐（按需）
仅补齐通用的基础排版原语（遵循 `docs/15` + `docs/18` Token 规范，绝不放 NAS 专属业务样式）：
- `.lm-grid-4`（4→2→1 响应式 KPI 卡片网格，`gap: 12px`）；
- `.lm-progress` / `.lm-progress-bar`（细长精致的 `5px` 进度条，支持 `.is-ok` / `.is-warn` / `.is-danger` 语义色）。

---

## 三、现有插件轻量透明化增强（`Tsutomu-miku/loom-plugins`）

在以下已有插件中各增加约 15~30 行代码，接入 `ctx.registerSummary()`（并给 `docker-manager` 补齐只读清单 Action），让 `nas-dashboard` 与 `loom-bot` 双双受益：

1. **`docker-manager`**：
   - 新增标准只读 Action **`docker-manager.inventory`**（`risk: "read"`）：返回容器统计（总数、运行中、异常/停止、受保护数）及精简容器清单（`targetKey`、`containerName`、`stack`、`service`、`state`、`health`、`image`、`protected`），方便 `loom-bot` 直接回答容器状态与供服务导入参考；
   - 调用 `ctx.registerSummary(...)` 贡献「Docker 容器」摘要卡（带 15s 内存缓存，显示总数 / 运行中 / 异常或停止 / 受保护，若有异常/非运行容器则在 `items` 列出前 3 个，点击直达 `/p/docker-manager`）。
2. **`notification-center`**：
   - 调用 `ctx.registerSummary(...)` 贡献「通知中心」摘要卡（未读数、今日通知数 + 最近 2 条未读标题，点击直达 `/p/notification-center`）。
3. **`subscriptions`**：
   - 调用 `ctx.registerSummary(...)` 贡献「账单与订阅」摘要卡（活跃订阅数、折合月均支出、未来 14 天内即将续费项，点击直达 `/p/subscriptions`）。

> 其余如 `channels`、`ai-engines`、`memory` 也可按需贡献极简摘要卡或直接由微内核 `ctx.channels.list()` / `ctx.engines.list()` 呈现；所有未实现摘要卡的插件零影响，未来任何新插件只要调一行 `ctx.registerSummary()` 即可自动出现在 NAS 看板。

---

## 四、核心插件：`nas-dashboard`（`loom-plugins/plugins/nas-dashboard/`）

### 4.1 元信息与槽位（替代旧 `nas-status`）
- **`id`**：`nas-dashboard`
- **`name`**：`NAS 看板`（`en`: `NAS Dashboard`）
- **`version`**：`0.1.0`
- **UI 槽位**：
  1. `sidebar.nav` + `page`：`/p/nas-dashboard`，分组 `NAS 运维`，`order: 5`（排在 Docker 更新管理之前），icon：`Activity`；
  2. `topbar.widget`：`nas-dashboard.widget`，`order: 10`，实时在顶栏显示轻量紧凑胶囊：`● NAS · CPU 14% · MEM 53% · 65°C`（按最严重资源状态显示绿/黄/红圆点，点击直达 `/p/nas-dashboard`；在窄屏自动折叠为 `● NAS · 14%`）。
- **迁移替代旧 `nas-status`**：在 `loom-plugins/plugins/` 中移除旧的硬编码占位插件 `nas-status/`（更新 `loom-plugins/README.md`），并在 QNAP 实机卸载旧 `nas-status` 后安装 `nas-dashboard`。

### 4.2 实机主机遥测采集器（`collector.mjs`，零外部依赖，可测试注入）

实机验证在 QNAP `debian-runtime` 容器内可直接读取以下真实宿主机指标（无需新建容器或新增特权挂载）：

1. **CPU 信息与实时使用率**：
   - 从 `/proc/cpuinfo` 读取型号与逻辑核心数（如 `Intel(R) Celeron(R) N5105 @ 2.00GHz` · `4 核`）；
   - 通过相邻两次读取 `/proc/stat` 第一行 `cpu ...` 的 `(totalDelta - idleDelta) / totalDelta` 精准算出实时 CPU 占用百分比（首次启动做一次 150ms 基线预采样，避免首屏永远显示 `0%`）；
   - 从 `/proc/loadavg` 读取 `1m / 5m / 15m` 系统平均负载；
   - 从 `/proc/uptime` 读取宿主机连续运行秒数（格式化为 `70天 13小时` / `70d 13h`）。
2. **内存与 Swap**：
   - 从 `/proc/meminfo` 解析 `MemTotal`、`MemAvailable`（缺失时回退 `MemFree + Buffers + Cached`）、`Buffers`、`Cached`、`SwapTotal`、`SwapFree`；
   - 真实已用内存 = `MemTotal - MemAvailable`（避免把 Linux 页缓存误报成内存爆满！）。
3. **存储卷容量**：
   - 默认监控配置路径（默认 `[{ label: "主存储池", path: "/home/node" }]`，对应 QNAP 10.6TB 主卷 `/dev/mapper/cachedev1`，支持用户在设置页自定义标签和追加本机可读挂载路径）；
   - 使用 Node 24 原生 `fs.statfsSync(path)` 读取 `bsize * blocks`（总容量）、`bsize * bavail`（可用容量）、已用容量与使用百分比（跨平台安全兜底，路径不可读时单卷标为不可用而不报错崩溃）。
4. **温度传感器（`hwmon` / `thermal`）**：
   - 扫描 `/sys/class/hwmon/hwmon*`（在实机 QNAP 上已验证存在 `coretemp`，含 `Package id 0` 与 `Core 0~3` 毫摄氏度读数）；
   - 提取主封装温度（`Package id 0` 或最高核心温度）及各传感器读数（摄氏度，保留 1 位或取整）；在无传感器环境优雅返回 `sensors: []` 与 `primaryC: null`。
5. **实时网络吞吐**：
   - 读取 `/proc/net/dev`，过滤回环 `lo` 与容器虚拟桥/veth（优先展示主网卡如 `eth0`，无主网卡时汇总非 `lo` 物理/默认接口）；
   - 按相邻采样时间差计算实时 `rxBytesPerSec` 与 `txBytesPerSec` 以及累计流量。

### 4.3 采样循环、24h 历史存储与阈值告警

- **高频内存缓冲（实时感）**：每 `10s` 采集一次主机指标存入内存环形缓冲区（最近 `60` 条 = 10 分钟精细实时曲线），供总览页 4 联 KPI 卡片的轻量 SVG Sparkline 与顶栏微挂件使用；
- **分钟级 SQLite 持久历史（`<dataDir>/metrics.sqlite`）**：每 `60s` 持久化一条快照（`ts, cpu_pct, mem_pct, disk_pct, temp_c, load_1m, rx_bps, tx_bps`），每次写入顺带裁剪超过 `24 小时` 的旧数据（最多 1440 行，磁盘占用极小）；
- **受控阈值告警（复用 `ctx.getService("notify")`）**：
  - 支持独立开关与阈值配置（默认：告警总开关关闭或仅开启关键阈值、CPU `90%`、内存 `90%`、磁盘 `85%`、温度 `80°C`、受关注服务离线）；
  - 必须采用**连续确认（如连续 2 次采样超限）+ 冷却去重（每类告警默认 30 分钟冷却，使用稳定 `groupKey` 如 `nas-dashboard:disk:/home/node`）**，避免瞬时抖动轰炸微信！
  - 通过 `ctx.getService("notify")?.send({ title, body, level: "warn", category: "ops", groupKey, url: "/p/nas-dashboard" })` 投递，完全融入通知中心与渠道路由体系。

### 4.4 快捷服务导航墙与安全探活（零硬编码）

- **用户可配置服务列表（存入 `ctx.kv`）**：
  - 每项结构：`{ id, name, group, url, healthUrl?, probeEnabled, alertOnDown, order }`；
  - 首次安装时不硬编码写死任何私人内网端口，空状态提供清晰引导按钮：`[+ 添加服务]` 与（若检测到 `docker-manager` 或本机已配置时辅助填表，绝不瞎猜写死硬编码 IP/端口！）；
  - 用户也可在 QNAP 上按实际服务随时添加（如 MoviePilot、Jellyfin、qBittorrent、Navidrome、AList、Yacd 等），支持分组筛选、卡片点击新标签页打开、编辑、排序与删除；
- **安全探活约束**：
  - 仅允许 `http:` / `https:` URL，拒绝含 `username` / `password` 的 URL；
  - 默认周期（可配 `30s`~`300s`，默认 `60s`）与手动 `[立即刷新]` 并行探活（限制并发如 6，单次超时 `3000ms`，`redirect: "manual"`，不缓冲响应体，`2xx` / `3xx` / `401` 均视为服务可达在线并记录延迟 `latencyMs`，网络拒绝或 `5xx` 或超时标为离线并记录简明脱敏错误）；
  - 最多允许 50 个服务卡片。

### 4.5 标准 Loom Actions（插件底层透明，供 `loom-bot` 直接调用）

| Action ID | Risk | 说明 | 关键输入 / 输出 |
|---|---|---|---|
| `nas-dashboard.overview` | `read` | 获取 NAS 实时全量态势（主机指标、存储卷、温度、网络、服务在线/离线清单、动态插件摘要） | 输入：`{ includeSummaries?: boolean }`；输出：完整脱敏快照 JSON |
| `nas-dashboard.check_services` | `read` | 立刻执行全部已配置服务的连通性探活并返回状态与延迟 | 输入：`{}`；输出：`{ total, online, offline, services: [...] }` |
| `nas-dashboard.history` | `read` | 查询过去 N 小时（1~24，默认 6）资源历史统计摘要（min / avg / max / 峰值时间） | 输入：`{ hours?: number }`；输出：各指标汇总 + 精简采样序列 |

### 4.6 页面设计与视觉规范（严格遵守 `docs/15` + `docs/18`）

标准 `.lm-page` 结构：**主标题 `NAS 看板` + 节点名/运行时间副标题 + 右上角 `[立即刷新]` 按钮 → 标准 `.lm-tabs` 下划线导航（`总览` / `历史趋势` / `服务与告警`）**：

1. **总览 Tab**：
   - **第一行 · 4 联核心指标卡（`.lm-grid-4`）**：
     - 卡片 1 **CPU**：大号等宽数字（`tabular-nums`）`XX%` + `.lm-progress` + 1m/5m/15m 负载 + 底部 60 点内联 SVG Sparkline；
     - 卡片 2 **内存**：`XX%` + `已用 / 总量 GiB` + Swap 简要提示 + `.lm-progress` + SVG Sparkline；
     - 卡片 3 **存储空间**：主卷 `XX%` + `已用 / 总量 TB` + 剩余可用空间 + `.lm-progress`（多卷时下方紧凑列出各卷）；
     - 卡片 4 **温度与网络**：主温度 `XX°C`（附各核心最高温提示，无传感器时显示运行天数）+ 实时 `↓ RX / ↑ TX` 吞吐 + 连续运行时长。
   - **第二行 · 快捷服务导航墙**：
     - 标题 + 分组 `.lm-segmented` 筛选 + `[+ 添加服务]` / `[立即探活]`；
     - 紧凑清晰的网格服务卡片（状态小圆点 + 服务名 + 分组小徽标 + 延迟 `12ms` + 外链箭头），整张卡片克制无花哨阴影，暗/浅主题清晰可读；空状态引导优雅直观。
   - **第三行 · Loom 生态态势（动态发现 `ctx.summaries.collect()`）**：
     - 标题 + 实时动态渲染的 `.lm-grid-auto` / `.lm-grid-2` 摘要卡片网格（Docker 容器、通知中心、账单订阅、以及渠道/AI 引擎概览）；
     - 每张卡片展示语义状态点、标题、核心指标键值对、最多 3~5 条重点明细，点击右上角「打开」使用 `sdk.navigate(card.route)` 无刷新直达对应插件页面。
2. **历史趋势 Tab**：
   - 顶部 `.lm-segmented` 时间窗切换（`1 小时` / `6 小时` / `24 小时`）；
   - `.lm-grid-2` 排布 4 张干净的纯原生 SVG 趋势图表卡（CPU 使用率、内存使用率、CPU 温度、网络吞吐），每张标注 `当前 / 平均 / 峰值`（等宽字体 `tabular-nums`），曲线与网格线完全使用 Loom CSS Token，无任何第三方重型图表包依赖。
3. **服务与告警 Tab**：
   - **节点与存储配置卡**：节点名称、监控路径列表（可增删验证路径）；
   - **服务管理卡**：完整列表管理（新增/编辑/删除弹窗使用 `.lm-dialog`，上移/下移排序，探活周期设置）；
   - **告警规则卡**：联动 `notification-center` 的阈值与开关配置（清晰显示 `notify` 服务在线状态、各项阈值输入、冷却时间提示与保存 `.lm-banner` 反馈）。

---

## 五、验收门禁与 QNAP 实机上线要求

1. **自动化测试全绿（`loom` 与 `loom-plugins` 均通过 `typecheck / lint / test / build`）**：
   - `loom`：`SummaryRegistry` 单元测试（注册/唯一性/超时隔离/异常降级/脱敏/`route` 校验/`dispose` 自动注销）；
   - `loom-plugins`：
     - `nas-dashboard`：`/proc` 与 `hwmon` 与 `statfs` 解析与差值计算单测（含无传感器/坏路径兜底）、SQLite 24h 历史写入与自动裁剪测试、服务探活 SSRF 防护与延迟测试、阈值告警连续确认与 30 分钟冷却防抖测试、3 个 Actions 输出测试；
     - `docker-manager`：`docker-manager.inventory` Action 与摘要卡测试；
     - `notification-center` / `subscriptions`：摘要卡测试。
2. **QNAP 实机上线与零损验收（`http://192.168.31.82:3081/`，绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - 备份常驻工作台 `profile.yaml` 与 SQLite；升级工作台至最新 `loom`，卸载旧占位 `nas-status`，安装 **`nas-dashboard`** 并更新 `docker-manager`、`notification-center`、`subscriptions`；
   - **实机核验**：
     - 顶栏实时显示真实 NAS 指标胶囊（非写死假数据），点击可直达 `/p/nas-dashboard`；
     - 总览页展示真实 QNAP CPU（N5105）、内存（~23.2 GiB）、10.6 TB 存储池、真实 `coretemp` CPU 温度、实时网络吞吐与 70+ 天运行时长；
     - 动态生态态势区自动呈现 `Docker 容器`（21 个容器实况）、`通知中心`、`账单与订阅` 摘要卡，且点击直达对应页面；
     - 在 `loom-bot` 中通过真实引擎提问一次 NAS 状态，验证 `loom mcp` 能透明调用 `nas-dashboard.overview` 与 `docker-manager.inventory` 返回真实实机数据；
     - 核对已有插件数据无损、线上 `media`/`music`/`mihomo` 容器 ID 与启动时间完全一致；
     - Chromium 1440×900 & 1024×768 暗/浅双主题截图验收（4~5 张截图：总览暗色含顶栏实时挂件与 4 联 KPI + 生态卡片、历史趋势 SVG 曲线页、服务与告警设置页、浅色模式抽检）。
