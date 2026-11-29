# 22. 全平台能力透明化（宿主能力工作台）与连接器 v2 范式重构规范

> **背景与系统性根因**：在实机使用 `connectors` 与 `loom-bot` 查询 MoviePilot 整理失败记录时，暴露出三个并非单点 Bug、而是架构层面的系统性根因：
> 1. **平台级透明度缺位**：Loom 宿主虽已有 `/capabilities` 与 `/capabilities/:tool/:action` 表单试跑路由，但任何拥有自定义 UI 页面的插件（如 `connectors`、`nas-dashboard`、`memory`、`docker-manager`）在导航与页内都与能力试跑台割裂，用户看不到“装了这个插件究竟向 MCP / Bot 暴露了哪些能力、能传什么参数、实际返回什么数据”；
> 2. **连接器范式反模式（手写枚举 + 有损裁剪）**：成熟外部工具（MoviePilot、qBittorrent、Jellyfin、Mihomo）各有 50~200+ REST API。上一版仅靠人工写死 2~3 个封装 Action，并把上游大对象有损裁剪成 `{name, time, state}`（甚至将 MoviePilot 布尔 `status: false` 与 `errmsg` 直接丢弃），导致任何未被提前写死的查询都无法完成，陷入“测到一个缺口就单点打一个补丁”的死循环；
> 3. **Mock 失真缺少真实契约校验**：单测自编假字段（如 `state: "completed"`）掩盖了与真实上游响应的偏差。
>
> 本规范从 **Loom 宿主工作台** 与 **`connectors` 连接器范式** 两个层面进行根因重构，彻底落实「**全平台能力可见可试跑 + 外部工具读透传、写白名单、认证全托管**」。

---

## 一、平台级根治：Loom 宿主原生能力透明化（`Tsutomu-miku/loom`）

不再要求每个插件重复手写一套能力文档或调试界面，由 Loom 工作台宿主原生打通「插件页面 ↔ 能力目录 & 试跑台」：

### 1.1 插件页面顶栏自动呈现「能力 (N)」快捷入口（`web/src/App.tsx`）
- 当用户位于任意插件扩展页（`/p/<pluginId>`）且该插件在 `/api/v1/catalog` 中存在已加载 Actions 时，宿主顶栏右侧自动展示一个克制紧凑的入口按钮（如 `能力 · N` / `Capabilities · N`），点击直达 `/capabilities/<pluginId>`（按该插件聚焦展示其全部能力与试跑表单）；
- 全平台所有插件（`connectors`、`nas-dashboard`、`docker-manager`、`memory`、`task-board`、`channels`、`notification-center`、`subscriptions` 及未来任何新插件）**零额外代码即刻获得统一透明能力入口**。

### 1.2 升级宿主 `/capabilities/:tool/:action` 能力工作台（`web/src/App.tsx`、`views.tsx`、`panels.tsx`）
1. **清晰展示插件 `skills`（能力知识文档）**：
   - `hub.describe()` 已经返回 `tool.skills`（脱敏后的 Markdown 文档），但在工作台能力页目前未充分突出展示；
   - 在能力详情/试跑页增加可折叠的「**能力说明书 / Skills**」区域，让人类一眼看到 **AI / Bot 调用该插件时读到的完全相同的 API 指南**；
2. **优化试跑表单与结果透视**：
   - 试跑 `read` / `write` Action 后，结果区同时支持**结构化摘要展示**与**完整原始 JSON 透视**（支持一键复制 JSON，确保零黑盒）；
   - `Catalog` 列表页支持按插件搜索/筛选时显示每个插件的 Action 总数与一键直达对应插件页面（双向闭环：`/p/<plugin>` ↔ `/capabilities/<plugin>`）。

---

## 二、连接器范式根治：`connectors` v2（`Tsutomu-miku/loom-plugins/plugins/connectors`）

彻底将 `connectors` 从「手写 3 个有损封装接口」重构为**四层正交架构**：

```mermaid
flowchart LR
  Caller["Loom Bot / 连接器能力面板 / 宿主能力中心"] --> Read["受控全量只读透传：connectors.query (仅 GET)"]
  Caller --> Write["显式白名单写能力：control / switch / scan / subscribe / http_write"]
  Read & Write --> Broker["认证与传输托管层：Cookie / JWT / Token / 直连网桥 / 递归脱敏"]
  Guide["内置工具 API 知识目录 (skills + 结构化速查模板)"] -. "指导 AI 与人类精准构造查询" .-> Caller
  Broker --> Upstream["MoviePilot · qBittorrent · Jellyfin · Mihomo · Custom HTTP"]
```

### 2.1 新增核心能力：受控全量只读透传 `connectors.query`（`risk: "read"`）

面向**所有已启用连接器**（包括 `moviepilot`、`qbittorrent`、`jellyfin`、`mihomo`、`custom-http`），统一复用该连接器已托管好的认证（Cookie 自动续登、JWT 自动续期、API Key、Bearer、自定义头）与直连网桥传输：

- **输入 Schema**：
  ```json
  {
    "connectorId": "uuid（必填，可先由 connectors.list 获取）",
    "path": "/api/v1/history/transfer（必须以 / 开头）",
    "query": { "page": 1, "count": 50 },
    "filter": {
      "field": "可选：在返回数组项中按字段名过滤，如 status",
      "equals": "可选：精确匹配（支持 boolean / number / string）",
      "contains": "可选：不区分大小写子串匹配"
    },
    "limit": "可选：返回列表项上限 1..100（默认 30）"
  }
  ```
- **强制安全边界（只读透明，绝不越界）**：
  1. **严格仅限 HTTP `GET`**：绝不通过 `query` 发送 `POST / PUT / PATCH / DELETE`；
  2. **严格路径合法性校验**：必须以 `/` 开头，禁止 `..`、禁止 `//`、禁止控制字符、禁止协议/主机名注入、禁止重定向跳往外部主机；
  3. **敏感端点黑名单**：默认拒绝明显导出密钥/系统环境变量/登录凭据的路径（如 `/(?:^|\/)(?:login|auth|token|secret|password|env|credentials)(?:\/|$)/i` 及 qBit `/api/v2/app/preferences`）；
  4. **双层深度脱敏**：
     - 全量 `Redactor` 擦除所有已存密钥及运行期换取的 Cookie / JWT；
     - **递归键名脱敏**：对返回 JSON 对象中键名匹配 `/(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie|authorization|private[_-]?key)/i` 的字段自动替换为 `"[REDACTED]"`；
  5. **响应体积与上下文保护**：上游响应体上限保护（如 512KB 解析后按 `filter` 过滤并截断至 `limit` 条、最终返回序列化 ≤ 32KB 并带 `truncated: boolean` 与 `totalMatched` 元信息），既**绝不阉割单条记录的真实诊断字段**，又防止一次返回 4,000 条把 Bot 上下文撑爆！
- **配套分页扫描友好**：当提供 `filter` 且目标支持 `page`/`count` 或返回完整数组时，能精准筛选出真实命中项（如 MoviePilot 整理历史中 `status === false` 的记录，保留完整 `title`、`status`、`errmsg`、`src`、`dest`、`mode`、`date` 等字段！）。

### 2.2 内置「工具 API 知识目录」（Skills + 结构化模板，消除盲猜）

1. **给 AI 看（随 Loom 原生 `skills` 机制暴露）**：
   - 在 `plugins/connectors/plugin.yaml` 中声明 `skills: [skills/connectors-api-guide.md]`（由 `hub.describe()` 自动返回给 `loom-bot` 与宿主能力中心）；
   - `skills/connectors-api-guide.md` 简明准确地列出 4 大工具最常用的只读端点、查询参数与**真实返回字段约定**（经实机验证）：
     - **MoviePilot**：`/api/v1/history/transfer`（明确说明：`status` 为布尔 `true=成功 / false=失败`，`errmsg` 为失败原因，`src`/`dest` 为源/目标路径，`page`/`count` 分页）、`/api/v1/subscribe/`、`/api/v1/download/`、`/api/v1/site/`、`/api/v1/plugin/`、`/api/v1/dashboard/statistic`、`/api/v1/media/search`；
     - **qBittorrent**：`/api/v2/transfer/info`、`/api/v2/torrents/info`（`filter=errored|downloading|seeding|paused`）、`/api/v2/torrents/trackers`（`hash`）、`/api/v2/torrents/files`（`hash`）、`/api/v2/log/main`、`/api/v2/torrents/categories`；
     - **Jellyfin**：`/System/Info`、`/Items/Counts`、`/Sessions`、`/Items`（`Recursive=true&IncludeItemTypes=Movie,Series&SortBy=DateCreated&SortOrder=Descending&Fields=MediaStreams,Path`）、`/Library/VirtualFolders`；
     - **Mihomo**：`/version`、`/configs`、`/proxies`、`/connections`、`/rules`、`/providers/proxies`。
2. **给人类和连接器页面看（结构化端点目录）**：
   - 每个驱动导出 `apiCatalog`（只读端点模板数组：`{ id, name, en, path, defaultQuery?, description, exampleFilter? }`），既随 `connectors.list` 返回精简索引，也直接驱动连接器页面「能力面板」的一键试跑！

### 2.3 全驱动支持「附加声明式端点」（打破 `custom-http` 独占）
- 不再限制只有 `custom-http` 才能添加自定义端点；
- `moviepilot`、`qbittorrent`、`jellyfin`、`mihomo` 均可追加自定义 `endpoints`（`GET/POST/PUT`，仍严禁 `DELETE`），**自动复用该连接器已托管的认证与直连传输**，通过 `connectors.http_read` / `connectors.http_write` 暴露给 MCP，并在能力面板直接试跑。

### 2.4 写操作继续严格收口 + 永久「禁止有损裁剪诊断字段」规范
- **写操作严格白名单**：`qbit_control`、`qbit_add`、`jellyfin_scan`、`mihomo_switch`、`moviepilot_subscribe`、`http_write` 保持显式定义与最小权限，**严禁暴露任何删除类破坏接口**；
- **修复已有快捷只读接口的有损裁剪（全驱动自检）**：
  - `moviepilot`：`activity()` 必须正确处理布尔 `status`（`true → "succeeded"`，`false → "failed"`），完整保留 `errmsg`、`src`、`dest`、`mode`、`type`；看板摘要卡如有近期失败则清晰提示失败数；
  - `qbittorrent` / `jellyfin` / `mihomo`：全面核对已有只读返回，禁止丢弃错误码、状态标志、连接/播放异常等关键诊断字段；
  - **永久工程红线**：所有驱动单测 fixture 必须对齐真实上游返回结构（例如 MoviePilot 使用真实布尔 `status: false` + `errmsg`），严禁编造失真字段。

### 2.5 连接器页面升级为「连接管理 + 交互式能力工作台」（`plugins/connectors/ui/`）

遵循 `docs/15` + `docs/18` 标准 `.lm-*` 原语，中英文同步：
1. **`已接入工具` Tab**：
   - 每张连接器卡片保留状态灯/版本延迟/原版直达，新增醒目的 **`[能力面板]`** 按钮（一键切换到「能力面板」Tab 并选中该连接器）；
2. **`能力面板` Tab（真正的交互式能力工作台，替代原静态文字列表）**：
   - 顶部用 `.lm-segmented` / 下拉选择当前查看的已启用连接器，右上角提供 **`[在宿主能力中心打开 ↗]`**（`sdk.navigate("/capabilities/connectors")`）；
   - **区域 A · 只读 API 快捷查询与一键试跑**：
     - 展示该驱动的内置常用只读端点模板（如 MoviePilot 的「整理记录」「整理失败记录（预设 `status=false`）」「活跃订阅」「正在下载」「站点列表」「插件列表」；Mihomo 的「代理组」「活跃连接」「路由规则」等），点击任意模板自动填充下方 `path` / `query` / `filter`，也可自由输入任意 `GET` 路径；
     - 点 **`[试跑查询]`** 实时请求真实连接器，下方同时展示**精简可读表格/键值摘要**与**可展开完整脱敏 JSON**（带条数、耗时、截断提示）；
   - **区域 B · 暴露给 Loom MCP / Bot 的能力契约**：
     - 列出该连接器对应的全部标准 Actions（`connectors.query` + 专用 Actions + 自定义扩展端点），展示风险徽标、用途说明、输入参数清单，每项提供 **`[去试跑]`** 按钮（直达 `/capabilities/connectors/<action>`）；
   - **区域 C · 自定义扩展端点**：展示并可快捷编辑该连接器附加的声明式端点。

---

## 三、验收门禁与 QNAP 实机端到端验证

1. **自动化测试全绿（`loom` 与 `loom-plugins` 均通过 `typecheck / lint / test / build`）**：
   - `loom`：宿主顶栏插件能力快捷入口与 `/capabilities` 展示 `skills` 文档的前端/构建测试；
   - `loom-plugins/plugins/connectors`：
     - `connectors.query` 全套测试：跨 4 个专用驱动 + `custom-http` 复用认证、拒绝非 `GET`/路径穿越/敏感黑名单路径、递归键名脱敏（`password`/`token`/`api_key` 等）、数组过滤（含布尔 `equals: false`）与截断保护；
     - `moviepilot` 驱动使用**真实布尔 `status: true/false` + `errmsg` + `src/dest`** fixture 测试（彻底杜绝假 mock）；
     - 全驱动支持附加声明式端点测试。
2. **QNAP 实机端到端验收（`http://192.168.31.82:3081/`，严守 `nas-ops` 红线不动任何线上容器/网络/代理节点）**：
   - 备份 `profile.yaml` 与 SQLite；升级 `loom` 至最新 `main`，热更新 `connectors` 插件；
   - **实机验证 1（宿主全平台能力透明）**：打开 `/p/connectors` 与 `/p/nas-dashboard`，确认顶栏均出现「能力 · N」入口，点击直达对应插件的能力与试跑页且可见 `skills` 文档；
   - **实机验证 2（连接器交互式能力面板）**：在 `/p/connectors` →「能力面板」选中 **MoviePilot**，点击预设「整理失败记录」试跑（以及 **Mihomo** 的「代理组/活跃连接」试跑），确认页面直接返回真实脱敏结果（保留真实 `status`、`errmsg` 等字段）；
   - **实机验证 3（Loom Bot 端到端真实提问）**：在 **Loom Bot** 中用真实引擎（DSH/Codex）直接提问 **「查询 MoviePilot 最近整理失败的记录和失败原因」**，实证 Bot 经 `loom mcp` 透明调用 `connectors.query`（参考内置 `skills` 指南）准确查出实机数据并清晰汇报（如实机有失败记录则报出真实条目与 `errmsg`，如最近全成功则准确说明扫描范围与结果）；
   - 核对所有线上容器 ID/网络/启动时间、Mihomo 当前节点及已有业务数据零变化，附 **4~5 张 Chromium 暗/浅双主题截图**（顶栏「能力」入口 + 宿主能力中心含 `skills`、连接器「能力面板」实跑 MoviePilot 整理记录结果、连接器「能力面板」实跑 Mihomo 结果、Loom Bot 实测回答截图或浅色抽检）与两仓最新提交链接。
