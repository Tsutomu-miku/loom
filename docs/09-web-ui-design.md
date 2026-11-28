# 09. Web 控制台设计方案（Multica / Orca 风格）

> **定位**：面向 `nas-hub` 的桌面级 Web 工作台设计规范。视觉与交互以 **Multica（Linear 极简工作区基因）** 与 **Orca（多 Agent 并行工作台 + 内嵌终端/检查器分栏）** 为标杆，作为 `web/`（React + Vite + Tailwind）的唯一视觉与交互真源。
>
> **参考交互原型**：同目录 [`prototypes/web-console-prototype.html`](prototypes/web-console-prototype.html) 提供了可直接点击交互的静态参考实现，编码时以本文档规范与该原型的比例、层级、色调为准。

---

## 1. 为什么重做（明确禁止的反模式）

旧版 M0 预览页的问题非常典型，以下做法在 `web/` 中**明确禁止**：

| 反模式（严禁） | 正确做法（Multica / Orca 标准） |
| --- | --- |
| 浑浊的深蓝青色背景（`#0c131b` / `#14202d`）配高饱和薄荷绿（`#83e2c5`） | 纯净低饱和 **Obsidian / Zinc 中性灰阶**（`#09090b` / `#0e0e11` / `#141418`），默认深色且支持 Porcelain 浅色切换 |
| 粗边框、大圆角卡片堆砌、2rem 巨型数字仪表盘 | `1px` 低透明细线（`rgba(255,255,255,0.07)`）、紧致 `6px/8px` 圆角、内联 KPI 摘要条（`tabular-nums`） |
| 单栏居中博客式 `<main>` + 原生 `<fieldset>` 单选框 + `<details>` 折叠 | **三区桌面工作台**：固定左侧导航栏 + 主画布 + 右侧检查器 + 底部可折叠终端式 SSE 日志抽屉 |
| 装饰性渐变、霓虹发光阴影、花哨图标背景 | 高对比黑白主按钮（深色白底黑字 / 浅色黑底白字），语义色仅用于 `6px` 状态圆点与克制的低透明微标签 |
| 为单个工具硬编码专有页面 | 坚持 ADR-003：**表单由 `input_schema` 自动渲染**，结构化结果在包含 `items[]` 时自动升级为高密度数据表，其余以格式化 JSON / 键值网格展示 |

---

## 2. 视觉语言与 Design Tokens

### 2.1 色彩系统（CSS Variables）

```css
/* Default: Obsidian Dark (Multica / Orca) */
:root,
[data-theme="dark"] {
  /* Surfaces */
  --bg-canvas: #09090b;          /* 左侧导航栏 & 窗口外壳 */
  --bg-surface: #0e0e11;         /* 主工作区底色 */
  --bg-elevated: #141418;        /* 表单容器 / 浮层 / 命令面板 */
  --bg-terminal: #070709;        /* 底部 SSE 日志终端 */
  --bg-hover: rgba(255, 255, 255, 0.04);
  --bg-selected: rgba(255, 255, 255, 0.075);

  /* Hairline Borders */
  --border-subtle: rgba(255, 255, 255, 0.075);
  --border-strong: rgba(255, 255, 255, 0.14);

  /* Typography */
  --text-primary: #f4f4f5;
  --text-secondary: #a1a1aa;
  --text-muted: #71717a;

  /* Primary Monochrome Action */
  --btn-primary-bg: #f4f4f5;
  --btn-primary-fg: #09090b;
  --btn-primary-hover: #e4e4e7;

  /* Focus Ring */
  --accent-focus: #6366f1;

  /* Semantic Status (Low-saturation dots & pills ONLY) */
  --status-ok: #22c55e;
  --status-ok-bg: rgba(34, 197, 94, 0.10);
  --status-ok-fg: #4ade80;

  --status-warn: #f59e0b;
  --status-warn-bg: rgba(245, 158, 11, 0.11);
  --status-warn-fg: #fbbf24;

  --status-danger: #ef4444;
  --status-danger-bg: rgba(239, 68, 68, 0.11);
  --status-danger-fg: #f87171;

  --status-info: #818cf8;
  --status-info-bg: rgba(129, 140, 248, 0.12);
  --status-info-fg: #a5b4fc;
}

/* Optional: Crisp Porcelain Light */
[data-theme="light"] {
  --bg-canvas: #f7f7f8;
  --bg-surface: #ffffff;
  --bg-elevated: #fafafa;
  --bg-terminal: #111114;        /* 终端日志即使在浅色模式下也保持深色高可读性 */
  --bg-hover: rgba(9, 9, 11, 0.04);
  --bg-selected: rgba(9, 9, 11, 0.07);

  --border-subtle: rgba(9, 9, 11, 0.08);
  --border-strong: rgba(9, 9, 11, 0.15);

  --text-primary: #09090b;
  --text-secondary: #52525b;
  --text-muted: #8a8a93;

  --btn-primary-bg: #18181b;
  --btn-primary-fg: #ffffff;
  --btn-primary-hover: #27272a;

  --accent-focus: #4f46e5;

  --status-ok: #16a34a;
  --status-ok-bg: rgba(22, 163, 74, 0.10);
  --status-ok-fg: #15803d;

  --status-warn: #d97706;
  --status-warn-bg: rgba(217, 119, 6, 0.10);
  --status-warn-fg: #b45309;

  --status-danger: #dc2626;
  --status-danger-bg: rgba(220, 38, 38, 0.10);
  --status-danger-fg: #b91c1c;

  --status-info: #4f46e5;
  --status-info-bg: rgba(79, 70, 229, 0.10);
  --status-info-fg: #4338ca;
}
```

### 2.2 字体与字号阶梯

- **UI 字体**：`"Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", system-ui, sans-serif`
- **等宽字体**（Run ID、镜像名、Digest、时间、JSON、CLI/MCP 命令、快捷键 `kbd`）：`"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace`
- **严格克制的字号阶梯**（禁用营销站式大标题）：
  - 顶栏面包屑 / 页面标题：`13.5px`–`15px`，字重 `500`–`600`，`letter-spacing: -0.015em`
  - 分区微标题：`11px`，字重 `500`，全大写，`letter-spacing: 0.06em`，`var(--text-muted)`
  - 正文 / 表格单元格 / 侧栏项：`13px`，`line-height: 1.45`
  - 辅助说明 / Badge / 时间：`11.5px`–`12px`，数字强制 `font-variant-numeric: tabular-nums`
- **圆角与间距**：`4px` 基准栅格；按钮与输入框 `6px`，面板与弹窗 `8px`，状态圆点 `9999px`（`6px × 6px`）。

---

## 3. 工作台信息架构与空间布局

采用 **Orca / Multica 式桌面级分栏布局**（`100vh` 视口锁定，内部按需独立滚动；小于 `1024px` 时右侧检查器转为抽屉，小于 `768px` 时左侧栏收折）：

```text
┌───────────────────┬────────────────────────────────────────────┬──────────────────────────┐
│  LEFT RAIL (224px)│  TOP HEADER BAR (44px, 1px hairline)       │                          │
│                   │  Breadcrumb · Mode Pill · Reload · Run ⌘↵  │                          │
│  [◆] nas-hub      ├────────────────────────────────────────────┼──────────────────────────┤
│  QNAP · Online ●  │                                            │  RIGHT INSPECTOR (296px) │
│                   │  MAIN WORKBENCH CANVAS                     │                          │
│  [Search...  ⌘K]  │  - Action Header + Schema Form Bar         │  Run Metadata            │
│                   │  - Inline Hairline KPI Strip               │  - Run ID (copy)         │
│  WORKSPACE        │  - High-Density Result Table / List        │  - Actor (Human / Agent) │
│  ▸ Capabilities 4 │                                            │  - Mode (dry_run / live) │
│  ▸ Runs        12 │                                            │  - Concurrency Key       │
│  ▸ Approvals    1 │                                            │                          │
│  ▸ Schedules    - │                                            │  Action Contract         │
│  ▸ Notifications  │                                            │  - fqn / risk / timeout  │
│                   ├────────────────────────────────────────────┤  - CLI / MCP Parity      │
│  HOSTED TOOLS     │  BOTTOM TERMINAL / SSE LOG DRAWER (176px)  │    (1-click copy)        │
│  ● docker-check   │  ● STREAMING | all | stdout | stderr | [⤢] │                          │
│  ● ai-toolchain   │  17:50:44.026  stderr  Checking image...   │                          │
│  ○ qb-adapter     │                                            │                          │
│                   │                                            │                          │
│  [Human] [MCP:3]☀ │                                            │                          │
└───────────────────┴────────────────────────────────────────────┴──────────────────────────┘
```

### 3.1 左侧导航栏（`224px`）
1. **顶部工作区标识**：极简几何 Logo + Profile 标题（来自 `/api/v1/ui/manifest`，不再写死 `nas-hub`）+ 运行环境状态。
2. **全局搜索入口**：点击或按 `⌘K` / `Ctrl+K` 唤起命令面板。
3. **两层清晰导航结构（严禁重复入口与 `HOSTED TOOLS` 冗余区）**：
   - **上层 · 已装插件区（按 Pack 分组）**：每个已启用插件只出现**一次**，显示本地化人类名称（不暴露裸英文 ID）：
     - 拥有 L2 专属页面的插件（如「订阅账单」）点击直达其业务页面；其供 Agent/CLI 调用的底层 Actions 收纳在「能力目录」，不在侧栏重复列出。
     - 纯 L1 动作类插件（如「Docker 镜像检查」）点击直达运行面板。
   - **下层 · 工作台系统区**：`能力目录 / Capabilities`（全局检索与动作调试）、`运行记录 / Runs`、`审批队列 / Approvals`、`插件管理 / Plugins`。
4. **底部状态栏**：当前身份、**中/英文切换按钮（`中 / EN`，持久化至 `localStorage` 并支持 `⌘K` 切换）**、深/浅主题切换按钮、Token 设置入口。

### 3.2 顶栏（`44px`）
- 左侧：单行面包屑，最后一段用 `--text-primary`，前置路径用 `--text-muted`。
- 右侧：**仅放置全局级控件**——插件贡献的 `topbar.widget` 胶囊（如 `pack-nas` 注入的节点状态）、环境模式标识、`Reload` 刷新按钮、以及在存在检查器的页面显示检查器开关。
- **严禁在全局顶栏放置表单提交按钮（如 `Run Action`）**：动作执行按钮必须归位到主画布的参数表单最右侧，并与当前动作/模式动态匹配自然文案：
  - 普通执行：`执行 · <动作名>` / `Run · <Action>`（短回退：`立即运行` / `Run`）
  - 开启预演（Dry Run）：`试跑预演` / `Dry Run`
  - 高风险 `confirm` 非预演：`申请执行（需确认）` / `Request Approval`

### 3.3 右侧检查器（`296px`，按场景自动显隐）
借鉴 Multica Issue 右栏与 Orca Inspector，但遵循 **Contextual Chrome（按需呈现）**：
- **仅在「动作执行面板」与「运行记录」视图默认展开**；在「订阅账单」「插件管理」「能力目录」等非运行页面**默认隐藏**（不占用主画布宽度，绝不展示大片空白占位）。
- 展开时分为干净的 `1px` 分隔区块（随当前语言切换中/英文标题）：
  1. **运行元数据 / Run Metadata**：Run ID（一键复制）、触发者、执行模式、耗时与状态。
  2. **动作契约 / Action Contract**：`fqn`、`risk`、`timeout_seconds`、`concurrency_key`、`concurrency_policy`。
  3. **CLI / MCP 对等调用**：实时根据表单参数生成 CLI / MCP 调用片段，一键复制。

### 3.4 底部终端式 SSE 日志抽屉（按场景自动显隐，展开时 `176px`）
借鉴 Orca 内嵌终端分栏：
- **非运行页面默认收起**（仅在底部保留极细 `28px` 状态条或隐藏，避免占屏）；当用户在运行面板点击执行、或进入「运行记录」选中某条记录时自动展开。
- 固定深色终端表面（`#070709`），顶栏 `32px`：
  - 左侧：实时状态灯（`● STREAMING` / `✓ SUCCEEDED` / `✕ FAILED` / `◷ PENDING APPROVAL`）+ 流过滤分段控件（`All` / `stdout` / `stderr`）+ `Secrets Redacted` 安全微标。
  - 右侧：日志行数计数、自动滚动开关、复制日志、折叠/展开按钮。
- 日志正文：`12px` 等宽字体，三列对齐：`[HH:MM:SS.mmm]`（灰） + `[stdout|stderr]`（语义色） + 日志内容（自动换行 `overflow-wrap: anywhere`）。
- 接入真实 `GET /api/v1/runs/:run_id/logs`（SSE `EventSource` / `fetch` stream，支持 `Last-Event-ID` 断线续传；当 `Authorization: Bearer` 鉴权开启时使用 `fetch` 流式读取 SSE，避免原生 `EventSource` 无法携带 `Authorization` header 的限制）。

---

## 4. 四大核心视图交互规范

### 4.1 视图 A：Capability Workbench（能力目录 + 动作执行台）
1. **目录列表态（`/capabilities`）**：
   - 顶部紧致筛选栏：关键词搜索框 + `kind` 分段筛选（`All` / `script` / `service` / `adapter`）+ `tag` 过滤芯片。
   - **高密度工具列表**（Linear List 风格，单行或双行紧凑布局，拒绝笨重渐变大卡片）：每行展示状态点、工具名称 + `id`（等宽）、`kind` 微标签、`version`、Action 数量、Tags、以及 `manifest.ui.mode === "link"` 时的外链跳转按钮。
   - 若工具 `status === "invalid"`，行内清晰展示红点与 `errors[]` 诊断提示，不静默隐藏。
2. **工具执行态（`/capabilities/:toolId`）**：
   - **Action 切换标签栏**：当一个工具有多个 Action 时，用线性下划线 Tab 切换（同时展示每个 Action 的 `risk` 标识：`read` / `write` / `confirm`）。
   - **Schema 驱动参数栏**（严格遵循 `action.input_schema`）：
     - `string` + `enum` → 分段按钮（选项 ≤ 4）或紧凑下拉框；
     - `string`（无 enum）→ 紧凑输入框；若 `action.examples` 存在，在输入框旁提供 1 键填入快捷预设（如 `all` / `media` / `network`）；
     - `boolean` → 精致的 32×18px Toggle Switch；
     - `number` / `integer` → 等宽数字输入框；
     - `supports_dry_run: true` 时固定呈现 **`Dry Run` 开关**（对 `write`/`confirm` 动作默认开启，降低误操作风险）；
     - `risk === "confirm"` 且 `dry_run === false` 时，点击执行弹出极简二次确认对话框，展示完整参数 JSON 与风险说明。
   - **结果呈现区**：
     - **内联 KPI 摘要条**：`1px` 底边框分隔的水平指标行（如 `Checked 2` · `Updates Available 1` · `Protected 1` · `Exit 0`），绝不用厚重卡片框起来。
     - **自适应结果渲染器**：
       - 若 `run.result` 包含对象数组字段（例如 `items[]`），自动渲染 **Linear 风格高密度数据表**（`36px` 行高、可按状态筛选如 `All / Updates / Protected`、镜像/摘要字段等宽显示、状态列使用 `6px 圆点 + 文案` 微标签）；
       - 同时提供 `Table / JSON` 视图切换，确保任意工具的非表格结构化输出也能清晰检视。

### 4.2 视图 B：Runs（运行历史与流式回放）
- Linear Issue List 风格扁平行：
  `[状态图标]` · `[tool.action]` · `[run_id 短哈希]` · `[触发者: Human / @codex / @dsh]` · `[dry_run 标]` · `[耗时]` · `[相对时间]`
- 顶部筛选：按状态（`all` / `running` / `succeeded` / `failed` / `pending_approval`）、按工具筛选。
- 点击任意一行，右侧检查器与底部日志抽屉立即联动切换并加载该次运行的 `result` 与 `logs`（调用 `GET /api/v1/runs/:run_id?logs=true`；若为 `running` 则自动挂载 SSE 日志流）。

### 4.3 视图 C：Approvals（Agent 审批队列 — Multica Inbox 风格）
- 采用**左列表 + 右审阅面板**双栏结构：
  - 左侧：所有 `pending_approval` 运行单，显示发起 Agent（如 `agent:codex`）、目标 Action FQN、`risk: confirm` 红色微标签、等待时长。
  - 右侧审阅区：
    - 醒目但不刺眼的顶部提示条：「等待人工确认执行」；
    - 展示调用理由（`reason`）、精确参数（高亮 JSON 代码块）、工具包版本摘要（`package_revision`）；
    - 底部操作条：`Reject`（次要描边按钮）与 `Approve & Execute`（高对比主按钮），分别调用 `POST /api/v1/approvals/:run_id/reject` 与 `/approve`，批准后自动切换至实时 SSE 日志视图观察执行进度。
- 空态设计：当没有待审批项时，展示克制的极简空态（单色小图标 + 一句说明「当前没有待审批的 Agent 高风险请求」）。

### 4.4 全局命令面板（`⌘K` / `Ctrl+K`）
- 居中浮层（宽 `540px`，顶部距视口 `16vh`，背景 `var(--bg-elevated)`，`1px solid var(--border-strong)`，轻度阴影 `0 24px 48px rgba(0,0,0,0.5)`）。
- 支持键盘上下选择 + Enter 跳转、Esc 关闭：
  - 快速跳转视图（Capabilities / Runs / Approvals）；
  - 快速定位并打开任意工具动作；
  - 常用快捷操作（Reload Catalog、Toggle Theme）。

---

## 5. 与现有 M0 控制面 API 的精确映射与集成方式

`web/` **不引入额外后端协议**，直接对接 `control-plane/src/api.ts` 已有接口：

| 前端功能 | 已有控制面接口 | 备注 |
| --- | --- | --- |
| 健康检查 & 状态灯 | `GET /health` | 顶部/左下在线指示 |
| 能力目录与筛选 | `GET /api/v1/catalog?tag=&kind=&keyword=&enabled=` | 支持全部过滤参数 |
| 获取动作 Schema 与示例 | `GET /api/v1/actions/:fqn` | 驱动动态参数表单与右侧契约卡 |
| 触发执行 | `POST /api/v1/actions/:fqn/invoke` | 返回 `202` + `run_id` / `status` |
| 运行历史列表 | `GET /api/v1/runs?status=&tool_id=&limit=&offset=` | 驱动 Runs & Approvals 队列 |
| 运行详情与历史日志 | `GET /api/v1/runs/:run_id?logs=true&log_limit=200` | 回放结构化结果与日志 |
| 实时日志流 | `GET /api/v1/runs/:run_id/logs` | 使用 `fetch` 读取 SSE 以携带 `Authorization: Bearer` |
| 审批通过 / 拒绝 | `POST /api/v1/approvals/:run_id/approve` & `/reject` | 仅 `human_admin` Token 可用 |
| 热重载工具目录 | `POST /api/v1/catalog/reload` | 顶栏刷新按钮 |

### 5.1 同源托管与认证（单端口即开即用）
1. **生产 / 本地预览同源服务**：
   - `web/` 构建产物输出至 `web/dist/`；
   - `control-plane` 启动时若检测到 `web/dist/index.html`（或通过 `--web-dir` / `NAS_HUB_WEB_DIR` 指定），使用 `@fastify/static` 或轻量静态路由在 `/` 提供 SPA 资源，且对非 `/api/*`、非 `/health` 路径回退到 `index.html`。
   - 这样**启动一个进程、打开一个地址**即可同时使用 Web UI 与 API，无跨域问题。
2. **单管理员 Token 鉴权**：
   - Web 前端首次访问且无已保存 Token 时，展示极简的 Multica 风格居中认证卡片（输入 `human_admin` Bearer Token，保存在 `sessionStorage`，通过 `GET /api/v1/catalog` 校验有效性）；
   - 开发或本地演示模式可通过独立说明提供演示 Token，禁止把生产密钥硬编码进前端包。
3. **开发体验**：
   - `web/vite.config.ts` 配置 `/api` 与 `/health` 代理指向本地 `control-plane`（如 `http://127.0.0.1:42381`），支持热更新开发。

---

## 6. 技术栈与目录结构建议（`web/`）

- **核心栈**：Vite + React 19 + TypeScript + Tailwind CSS v4 + `lucide-react`（1.5px 极简线性图标）。
- **零重型组件库臃肿**：保持轻量，用原生语义组件 + 自定义 Design Tokens（`src/styles/tokens.css`）确保视觉 100% 贴合 Multica / Orca，不引入 Material / AntD 等厚重风格库。

```text
web/
├── index.html
├── package.json
├── vite.config.ts
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── styles/
    │   └── tokens.css            # 本文第 2 节全部 CSS 变量（Dark / Light）
    ├── lib/
    │   ├── api.ts                # 封装 control-plane HTTP API + fetch SSE 解析器
    │   └── types.ts              # 与 control-plane 协议对齐的 TS 类型
    ├── components/
    │   ├── AppShell.tsx          # 三区工作台骨架（LeftRail / TopBar / Inspector / LogDrawer）
    │   ├── CommandPalette.tsx    # ⌘K 命令面板
    │   ├── SchemaForm.tsx        # JSON Schema 自动表单渲染器 + dry_run 开关
    │   ├── ResultView.tsx        # 自适应结果渲染器（KPI 摘要条 + items[] 数据表 + JSON 切换）
    │   ├── LogDrawer.tsx         # Orca 风格底部终端 SSE 日志抽屉
    │   ├── InspectorPane.tsx     # 右侧元数据 / 契约 / CLI 对等命令检查器
    │   ├── StatusBadge.tsx       # 6px 状态圆点 + 语义微标签
    │   └── AuthGate.tsx          # 极简单管理员 Token 登录卡片
    └── views/
        ├── CapabilitiesView.tsx  # 能力目录 + 工具执行工作台
        ├── RunsView.tsx          # 运行历史列表
        └── ApprovalsView.tsx     # 待审批队列（Approve / Reject）
```

---

## 7. 验收标准（Codex 实施自检清单）

- [ ] **视觉还原度**：严格使用第 2 节 Obsidian Dark / Porcelain Light Token，零蓝青色残留，全站 `1px` 细线边框、紧致字号与等宽数字对齐。
- [ ] **真实联调**：不写死假数据，全部列表、Schema 表单、运行结果与日志均来自真实 `control-plane` API 与 SSE 流。
- [ ] **关键链路可用**：在 Web 控制台内可完成 `登录 → 查看 docker-update-check → 修改 stack / include_protected / dry_run 参数 → 点击运行 → 底部抽屉实时看到日志 → 查看结构化表格与 JSON 切换 → 切换 Runs 历史回放 → 审批模拟的 pending_approval 请求`。
- [ ] **单命令启动与预览**：`pnpm build` 构建 `web/dist` 后，`control-plane` 单端口可直接打开完整 Web UI；支持 `⌘K` 命令面板与深浅主题切换。
- [ ] **质量门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm --filter @nas-hub/web build` 全部通过。
