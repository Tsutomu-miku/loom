# 21. 外部工具统一连接器插件（`connectors`）架构规范

> **设计背景**：NAS 上已有大量成熟、自成一派的优秀工具（qBittorrent、Jellyfin、Mihomo 代理、MoviePilot、AList、Navidrome 等）。用 Loom 插件重写它们庞大的前端既不现实也无必要。
>
> 本规范采用**「1 个统一 `connectors` 插件 + 双轨驱动（4 个常用专用驱动 + 1 个通用声明式 HTTP 驱动）」**，以极薄的 API 胶水将这些外部工具无缝接入 Loom 生态：
> 1. **统一管理、不撑乱侧栏**：侧栏仅占 1 个入口「外部连接器（`/p/connectors`）」，集中管理连接地址、密钥脱敏存储、连通性测试与一键直达原版 WebUI；
> 2. **动态呈现到 NAS 看板**：复用微内核 `ctx.registerSummary()`（并放开运行期动态注册/注销，与 `registerChannel` / `registerEngine` 对齐），每启用一个连接器即自动在 NAS 看板生成一张实时摘要卡，停用/删除即自动消失，零硬编码、无需重载；
> 3. **经 `loom mcp` 透明赋能 `loom-bot`**：每个驱动封装最常用的只读查询（`read`）与低风险可逆操控（`write`）为标准 Actions，**首版严禁暴露删除种子/删文件/改核心配置类破坏接口**；
> 4. **通用声明式连接器（`custom-http`）**：零代码接入长尾 NAS 工具，用户在界面声明 API 模板即可瞬间变成 AI 可发现、可调用的透明能力。

---

## 一、总体架构

```mermaid
flowchart LR
  subgraph Ext["已有成熟 NAS 工具（保留原版专业 UI）"]
    QB["qBittorrent (WebUI API v2)"]
    JF["Jellyfin (REST API)"]
    MH["Mihomo (External Controller)"]
    MP["MoviePilot (v2/v3 REST API)"]
    Custom["AList / Navidrome / 任意 HTTP 工具"]
  end

  subgraph Conn["loom-plugins/plugins/connectors（侧栏单入口）"]
    Core["统一连接池 · 直连 HTTP 客户端 · 密钥脱敏 · 离线告警"]
    D1["专用驱动：qbittorrent · jellyfin · mihomo · moviepilot"]
    D2["通用声明式驱动：custom-http (只读/写入模板)"]
    Core --- D1 & D2
  end

  subgraph Loom["Loom 平台透明消费"]
    Dash["NAS 看板：运行期动态注册每工具独立 SummaryCard"]
    Bot["Loom Bot：通过 loom mcp 一句话查状态与受控操控"]
    NC["通知中心：可选连接离线提醒"]
  end

  QB & JF & MH & MP <--> D1
  Custom <--> D2
  Conn -- "动态 registerSummary()" --> Dash
  Conn -- "registerAction() → MCP" --> Bot
  Conn -. "notify.send()" .-> NC
```

---

## 二、微内核 1 处极薄增强（`Tsutomu-miku/loom`）

核对 `control-plane/src/kernel/registry.ts`：当前 `registerChannel` 与 `registerEngine` 均支持在插件运行期动态注册/注销，唯独 `registerSummary` 多了一行 `register();` 限制只能在 `apply()` 阶段调用（而 `SummaryRegistry.register()` 本身已校验 `owner.active` 且返回 `unregister()` 清理函数、`dispose` 时也会调用 `this.summaries.remove(record)`）。

- **改动范围（~3 行 + 单测）**：
  - `control-plane/src/kernel/registry.ts`：移除 `registerSummary` 中的 `register();`，使其与 `registerChannel`、`registerEngine` 保持一致的运行期动态注册/注销能力；
  - 补充 `control-plane/test/` 单元测试：验证插件在 `apply()` 完成后可动态新增/注销摘要卡，且插件 `dispose()` 时全部运行期注册的摘要卡自动清理。

---

## 三、直连传输与网络连通性设计（QNAP 实机关键踩坑预防）

> **实机关键发现**：QNAP 的 `debian-runtime` 容器设置了 `NODE_USE_ENV_PROXY=1` 与 `HTTP_PROXY=http://mihomo:7890`，而 Node 24 内置 `fetch` 对 `NO_PROXY=192.168.31.0/24` 这类 CIDR 匹配不生效，直接调 `fetch("http://192.168.31.82:...")` 会被错误转发给代理并报 `UND_ERR_SOCKET`！
> 同时，`debian-runtime` 当前挂在 `mihomo_default` 网络（可直接访问 `http://mihomo:9090`），而 `qBittorrent` / `Jellyfin` / `MoviePilot` 挂在 `media_default` 网络，跨网桥直接访问宿主机 LAN 端口可能被 Docker 隔离规则拦截超时。

因此 `connectors` 必须内置以下关键传输保障（`client.mjs`）：
1. **默认直连、绕过环境变量代理**：
   - 使用 Node 原生 `node:http` / `node:https`（或显式无代理 `Agent`）发起连接器请求，**绝不受 `NODE_USE_ENV_PROXY=1` / `HTTP_PROXY` 劫持**；
   - 每个连接器提供可选开关 `useProxy`（默认 `false`），仅在用户明确需要经代理访问远程服务时才走代理；
2. **`baseUrl`（API 地址）与 `webUrl`（浏览器界面地址）分离**：
   - 例如 Mihomo：容器内 API 填 `http://mihomo:9090`，浏览器打开地址填 `http://192.168.31.82:5301`（Yacd）；
   - 未填 `webUrl` 时默认沿用 `baseUrl`；严格校验两者只允许 `http:` / `https:` 且不含内嵌 `username:password`；
3. **清晰的连通性诊断**：
   - `[测试连接]` 按钮返回精准状态、延迟（`ms`）、目标版本信息；若遇到超时/不可达，给出清晰的排查提示（例如提示检查目标是否与 Loom 运行环境网络互通，或使用同网段/容器内地址），绝不展示晦涩报错。

---

## 四、统一连接数据模型与安全边界

持久化在 `ctx.kv`（前缀 `connector:<id>`，上限 30 个连接器）：

```ts
export interface ConnectorRecord {
  id: string;                 // UUID
  name: string;               // 展示名称，如 "Mihomo 代理"、"qBittorrent"
  driver: "qbittorrent" | "jellyfin" | "mihomo" | "moviepilot" | "custom-http";
  enabled: boolean;
  showInDashboard: boolean;   // 默认 true：在 NAS 看板动态生成独立摘要卡
  alertOnOffline: boolean;    // 默认 false：离线时连续 2 次确认 + 30 分钟冷却推 notify
  baseUrl: string;            // API 地址
  webUrl?: string;            // 可选浏览器直达地址
  useProxy: boolean;          // 默认 false（直连绕过环境代理）
  config: Record<string, unknown>;  // 非敏感配置（用户名、默认代理组、custom-http 端点表等）
  secrets: Record<string, string>;  // 敏感凭据（password / apiKey / token / secret）
  lastCheck?: {
    at: string;
    ok: boolean;
    latencyMs?: number;
    version?: string;
    error?: string;
  };
}
```

### 密钥与响应脱敏硬性规则
- 所有敏感字段（`password`、`apiKey`、`token`、`secret`、`cookie`、`jwt`）绝不返回给前端接口，前端仅收 `stored: string[]`（如 `["apiKey"]`），留空保存沿用旧值；
- 每次请求错误、Action 输出与 SummaryCard 均经过 `connectors` 自建的全量 `Redactor`（含全部已存凭据及运行期换取的 Cookie/JWT）严格脱敏；
- **严禁暴露任何破坏性删除接口**（如删除种子/删除本地媒体文件/修改代理核心配置/重启容器）。

---

## 五、5 大驱动与标准 Loom Actions 契约

### 5.1 全局发现 Action

| Action ID | Risk | 说明 |
|---|---|---|
| `connectors.list` | `read` | 列出所有已启用连接器（`id`、`name`、`driver`、`enabled`、`webUrl`、`lastCheck`、可用专用动作名，以及 `custom-http` 声明的端点列表）。`loom-bot` 可一键获知用户连了哪些外部工具！ |

> **易用性约定**：以下所有专用 Action 的 `connectorId` 参数均设为**可选**——当该驱动下只配置了 1 个已启用连接器时，自动选中它；配置了多个同类型连接器且未传 `connectorId` 时，返回清晰的候选列表提示 AI 指定。

### 5.2 驱动一：`qbittorrent`（WebUI API v2）
- **认证**：支持 `username + password`（`POST /api/v2/auth/login` 获取 `SID` Cookie 内存缓存，遇 `403` 自动重登一次）及局域网免密白名单模式；
- **看板摘要卡**（15s 缓存）：`↓ 下载速率`、`↑ 上传速率`、`下载中`、`做种中`、`暂停` + 活跃下载前 3 条（名称 + 进度 `%`）；
- **Actions**：
  - `connectors.qbit_status`（`read`）：查询全局传输速度、限速状态与任务列表（输入：`{ connectorId?, filter?: "all"|"downloading"|"seeding"|"paused"|"active"|"errored", limit?: 1..50 }`）；
  - `connectors.qbit_control`（`write`）：仅支持安全可逆控制（输入：`{ connectorId?, operation: "pause"|"resume"|"set_download_limit"|"set_upload_limit"|"toggle_alt_speed", hashes?: string[], limitBytesPerSec?: number }`，**严格不支持 delete**）；
  - `connectors.qbit_add`（`write`）：添加磁力链接或 `http(s)` 种子 URL（输入：`{ connectorId?, urls: string[], category?, savepath?, paused?: boolean }`）。

### 5.3 驱动二：`jellyfin`（REST API）
- **认证**：`X-Emby-Token: <apiKey>`（及 `Authorization: MediaBrowser Token="<apiKey>"`）；
- **看板摘要卡**（30s 缓存）：`电影`、`剧集`、`音频/专辑` 数量 + `正在播放` 会话数 + 活跃播放明细（用户/片名）；
- **Actions**：
  - `connectors.jellyfin_status`（`read`）：服务器版本、媒体库计数（`/Items/Counts`）、当前播放会话（`/Sessions` 精简脱敏）与最近入库（`/Items?SortBy=DateCreated&SortOrder=Descending&Recursive=true&IncludeItemTypes=Movie,Series&Limit=...`）；
  - `connectors.jellyfin_scan`（`write`）：触发全库媒体扫描（`POST /Library/Refresh`）。

### 5.4 驱动三：`mihomo`（Clash / Mihomo External Controller）
- **认证**：可选 `Authorization: Bearer <secret>`；非敏感配置支持可选 `defaultGroup`（默认自动选择首个 `Selector` 代理组，如 `PROXY` / `节点选择`）；
- **看板摘要卡**（15s 缓存）：当前主代理组与所选节点、运行模式（`rule/global/direct`）、当前活跃连接数、最近测速延迟；
- **Actions**：
  - `connectors.mihomo_proxies`（`read`）：列出代理组（`Selector` / `URLTest` / `Fallback`）、当前选中节点、可选节点名与最近延迟（按可选 `group` 过滤，输出精简防撑爆上下文）；
  - `connectors.mihomo_test_delay`（`read`）：对单个节点或指定代理组执行实时延迟测试（`/proxies/:name/delay` 或 `/group/:name/delay`，支持可选 `testUrl` 默认 `https://www.gstatic.com/generate_204` 与 `timeoutMs` 默认 `5000`）；
  - `connectors.mihomo_switch`（`write`）：切换指定 `Selector` 代理组的当前节点（`PUT /proxies/:group` `{ name }`；先校验该组存在且确为 `Selector` 类型，绝不修改核心配置文件或重启服务）。

### 5.5 驱动四：`moviepilot`（MoviePilot v2 / v3 REST API）
- **认证**：支持两种方式（任选其一）：
  1. `apiToken`：通过 `X-API-KEY` 请求头（兼容部分接口 `apikey`）；
  2. `username + password`：`POST /api/v1/login/access-token`（form-urlencoded）换取 Bearer JWT 并在内存缓存、遇 `401` 自动续期；
- **版本兼容**：MoviePilot v2 与 v3 部分只读接口路径略有差异，驱动对可选子接口（统计 `/api/v1/dashboard/statistic`、订阅 `/api/v1/subscribe/`、下载 `/api/v1/download/`、整理历史 `/api/v1/history/transfer`）做优雅降级，单个接口 404 时继续返回其余可用数据；
- **看板摘要卡**（30s 缓存）：`活跃订阅`、`正在下载`、`近期整理` + 最近 3 条动态；
- **Actions**：
  - `connectors.moviepilot_status`（`read`）：返回统计、活跃订阅列表、正在下载与近期整理历史；
  - `connectors.moviepilot_search`（`read`）：按关键词搜索影视媒体信息（`/api/v1/media/search`）；
  - `connectors.moviepilot_subscribe`（`write`）：添加影视订阅（`POST /api/v1/subscribe/`，支持 `name`、`year`、`type`、`tmdbid`/`doubanid`，严禁暴露删除订阅/清库接口）。

### 5.6 驱动五：`custom-http`（通用声明式连接器 — 零代码扩展）
- **认证模式**：`none` | `bearer` | `header`（自定义 Header 名如 `X-API-Key`）| `basic`（`username + password`）；
- **健康探活**：可选 `healthPath`（如 `/api/health` 或 `/ping`），向 NAS 看板贡献在线状态 + 延迟摘要卡；
- **声明式端点列表（最多 20 条）**：
  - 每条含：`{ id, name, description, method: "GET" | "POST" | "PUT", path, risk: "read" | "write" }`；
  - 严格校验 `path` 必须以 `/` 开头、不含 `..` 与 `//`、严禁 `DELETE` 方法；
- **Actions**：
  - `connectors.http_read`（`read`）：调用指定连接器中声明为 `risk === "read"` 且 `method === "GET"` 的端点（支持 `query` 键值对，返回脱敏截断响应 ≤ 16KB）；
  - `connectors.http_write`（`write`）：调用指定连接器中声明为 `risk === "write"` 的端点（支持 `query` 与 JSON `body`，返回脱敏截断响应 ≤ 16KB）。

---

## 六、页面与交互设计（严格遵守 `docs/15` + `docs/18`）

标准 `.lm-page` 骨架：**顶部固定标题 `外部连接器` + 副标题 + 右上角 `[+ 添加连接器]` 按钮 → `.lm-tabs` 下划线 2 Tab（`已接入工具` / `能力与联动`）**：

1. **`已接入工具` Tab**：
   - 顶部分类 `.lm-segmented` 筛选（`全部` / `qBittorrent` / `Jellyfin` / `Mihomo` / `MoviePilot` / `通用 HTTP`）；
   - `.lm-grid-2` 整齐卡片网格，每张连接器卡片呈现：
     - 状态小圆点（在线绿 / 未测灰 / 离线红）+ 工具名称 + 驱动类型徽标 + 延迟/版本小字；
     - 精简实时状态行（如在线时展示关键指标或最近检测时间，离线时清晰展示脱敏原因）；
     - 清晰徽标提示：`看板已开启`（若 `showInDashboard`）/ `已启用`；
     - 底部操作条：`[打开原版 ↗]`（新标签页直达 `webUrl`）、`[测试连接]`、`[编辑]`、`[删除]`；
   - **添加 / 编辑弹窗（`.lm-dialog`）**：
     - 驱动类型下拉切换，按驱动动态展示对应的清晰表单字段与认证占位提示；
     - 区分「API 地址（`baseUrl`）」与「原版界面地址（`webUrl`，选填）」；
     - 复选框行：`启用`、`显示到 NAS 看板`、`离线通知告警`、`经代理访问（默认直连）`；
     - `custom-http` 驱动在弹窗内提供直观的「声明式端点列表」增删编辑器（ID / 名称 / 方法 / 路径 / 风险）。
2. **`能力与联动` Tab**：
   - 透明展示当前所有已启用连接器向 `loom mcp` 暴露的可用 Actions 清单（含风险徽标 `read`/`write`）与向 `nas-dashboard` 贡献的摘要卡状态，附 `loom-bot` 自然语言调用示例，方便用户随时核对「Bot 现在能帮我控制哪些 NAS 工具」。

---

## 七、验收门禁与 QNAP 实机上线纪律

1. **自动化测试全绿（`loom` 与 `loom-plugins` 均通过 `typecheck / lint / test / build`）**：
   - `loom`：`SummaryRegistry` 运行期动态注册/注销及 `dispose` 清理单元测试；
   - `loom-plugins/plugins/connectors`：
     - 直连传输层绕过 `HTTP_PROXY` 测试与 SSRF/URL/路径穿越/凭据脱敏测试；
     - 4 个专用驱动（`qbittorrent` 含 Cookie 重登与拒 delete、`jellyfin`、`mihomo` 含代理组切换校验、`moviepilot` 含 Token & JWT 登录及子接口 404 降级）+ `custom-http` 声明式读写端点完整单测；
     - 动态 `registerSummary()` 联动与离线告警（连续 2 次确认 + 30m 冷却）测试。
2. **QNAP 实机安全验收（`http://192.168.31.82:3081/`，严守 `nas-ops` 红线）**：
   - **绝不动线上 `media`、`music`、`mihomo`、`debian-runtime` 等任何容器及其网络配置**；
   - 备份常驻工作台 `profile.yaml` 与 SQLite；升级 `loom` 至最新 `main`，从 `loom-plugins` 安装 **`connectors`**；
   - **实机真实连通验证**：
     - 添加 **Mihomo** 连接器（API `http://mihomo:9090`，原版 UI `http://192.168.31.82:5301`，仅只读检测，**绝不切换或修改用户线上正在用的代理节点！**），验证直连绕过 `HTTP_PROXY` 成功连通并读到真实版本、代理组与节点；
     - 验证该 Mihomo 连接器自动出现在 **NAS 看板** 的「Loom 生态态势」卡片网格中（实时展示当前代理组与节点！）；
     - 在 **`loom-bot`** 中用真实引擎经 `loom mcp` 调用 `connectors.list` 与 `connectors.mihomo_proxies`（纯只读），实证 Bot 已能透明感知并查询外部 NAS 工具；
     - 用本机受控 mock 验证 `qBittorrent` / `Jellyfin` / `MoviePilot` / `custom-http` 完整交互与清理临时测试连接器，并在交付评论中如实说明：`media_default` 网桥下的 qBit / Jellyfin / MoviePilot 如需从 `debian-runtime` 内直连，需用户决定是否允许互通网络（绝不擅自改容器网络！）；
   - 附 **4~5 张 Chromium 暗/浅双主题截图**（`外部连接器` 主页含真实 Mihomo 在线卡片、`添加/编辑连接器` 弹窗含 `custom-http` 声明式端点、`能力与联动` 页、NAS 看板动态自动出现 Mihomo 卡片的实机截图、浅色抽检），汇报两仓最新提交链接。
