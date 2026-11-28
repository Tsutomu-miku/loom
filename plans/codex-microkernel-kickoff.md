# Codex 实施手册 — Pi 风格微内核与双 Pack 本地交付

本手册用于指导 **Codex** 在分支 `dev/pi-microkernel-plugins` 上完成「万物皆插件」微内核重构与本地验证交付。

> **交付纪律（严格遵守用户要求）**：
> - **仅在本地开发、构建与运行验证，不要合并到 `main`，也不要创建 GitHub PR**；
> - 在用户亲自打开局域网预览并明确同意后，再按指示合入 `main`。

---

## 1. 必读规范与契约

开始编码前请先阅读（均已在分支 `dev/pi-microkernel-plugins` 上就绪）：
1. [`docs/10-microkernel-and-plugin-system.md`](../docs/10-microkernel-and-plugin-system.md) — 微内核 6 大原语、Slot 协议、API 与双 Pack 验证目标
2. [`specs/plugin.schema.json`](../specs/plugin.schema.json) — 插件契约 Schema
3. [`specs/pack.schema.json`](../specs/pack.schema.json) — 插件包契约 Schema
4. [`specs/profile.schema.json`](../specs/profile.schema.json) — 运行时 Profile 契约 Schema
5. [`specs/examples/`](../specs/examples/) — `plugin-subscriptions.plugin.yaml`、`pack-nas.pack.yaml`、`profile-personal.profile.yaml`
6. [`docs/09-web-ui-design.md`](../docs/09-web-ui-design.md) — 保持 Multica / Orca 视觉一致性

---

## 2. 推荐目录演进结构

保持现有 `control-plane/` 与 `web/` Workspace 结构不变，新增极简 `kernel/` 模块与 `packs/` 目录：

```text
nas-hub/
├── control-plane/src/
│   ├── kernel/
│   │   ├── types.ts        # Kernel / PluginContext / Contribution / UiSlot 类型
│   │   ├── events.ts       # 轻量事件总线（防环路深度上限 5）
│   │   ├── kv.ts           # 基于 SQLite plugin_kv 表的命名空间隔离 KV
│   │   ├── registry.ts     # services / actions / routes / uiSlots / skills 注册表
│   │   └── kernel.ts       # Profile 加载、Pack 展开、拓扑依赖、apply/dispose 热重载
│   ├── plugins/
│   │   └── core-tool-runner.ts  # 内置插件：将现有 tools/*/manifest.yaml 纳入统一 Action 体系
│   └── ...                 # 复用既有 api.ts / hub.ts / runner.ts / store.ts / mcp.ts / cli.ts
├── packs/
│   ├── nas/
│   │   ├── pack.yaml
│   │   └── plugins/
│   │       ├── docker-update-check/  # 保留现有逻辑与 mock 模式，作为 pack-nas 插件
│   │       └── nas-status/           # L2 UI 插件：向 topbar.widget 贡献节点状态胶囊
│   └── subscriptions/
│       ├── pack.yaml
│       └── plugins/
│           └── subscriptions/        # Host(KV+Route+Action) + L2 UI 全栈示范插件
├── profiles/
│   └── default.profile.yaml          # 默认本地 Profile（装配 pack-nas + pack-subscriptions）
└── web/src/
    ├── slots.tsx                     # UI Slot 容器 + L2 ESM 动态加载与 unmount 清理
    └── plugins-view.tsx              # 插件与 Pack 管理页面（查看状态/贡献点/错误 + 一键启停）
```

---

## 3. 分步实施顺序（6 步）

### Step 1：扩展契约校验（`contracts.ts`）
- 加载 `specs/plugin.schema.json`、`specs/pack.schema.json`、`specs/profile.schema.json`（注意 `plugin.schema.json` 引用了 `manifest.schema.json#/$defs/Action`，确保 `manifest.schema.json` 先注册到 Ajv）。
- 补齐契约单元测试：验证 `specs/examples/plugin-subscriptions.plugin.yaml`、`pack-nas.pack.yaml`、`profile-personal.profile.yaml` 全部合法，并覆盖非法负例（如 `ui.mode: module` 缺少 `entry`、非法 `id`、`api_version` 不匹配）。

### Step 2：实现极简微内核（`control-plane/src/kernel/`）
- 在 `store.ts` 新增轻量表 `plugin_kv(plugin_id TEXT, key TEXT, value TEXT, updated_at TEXT, PRIMARY KEY (plugin_id, key))`。
- 实现 `Kernel`：
  - 读取 `NASHUB_PROFILE_FILE`（未指定时默认使用工作区/数据目录的 `profile.yaml`，或回退兼容纯 `NASHUB_TOOLS_DIR` 模式以保证旧测试全绿）；
  - 解析 `packs` 与 `plugins`，展开每个 Pack 内的插件并合并 `default_config` 与 `plugin_overrides`；
  - 按 `requires` 做拓扑排序，遇到循环依赖或缺失依赖时仅将受影响插件标为 `error`，不阻断内核启动；
  - 执行 `host.entry`（动态 `import()`，重载时用 query cache-buster 或干净上下文重挂）并自动收集所有注册项到 `disposers[]`；
  - `togglePack(packId, enabled)` / `togglePlugin(pluginId, enabled)`：原子写回持久化 `profile.yaml` 并调用 `reload()` 热切换。

### Step 3：接入现有控制面与 HTTP / CLI / MCP 网关
- 将 `core-tool-runner` 接入内核，所有插件注册的 `actions`（无论是 `plugin.yaml` 声明式还是 `ctx.registerAction` 编程式，还是旧 `tools/` 目录）**统一进入 `catalog` / `describe` / `invoke` / `runs` / `approvals` / CLI / MCP**！
- 在 `api.ts` 新增接口：
  - `GET /api/v1/ui/manifest`
  - `GET /api/v1/packs`、`POST /api/v1/packs/:packId/toggle`（仅 `human_admin`）
  - `GET /api/v1/plugins`、`POST /api/v1/plugins/:pluginId/toggle`（仅 `human_admin`）、`POST /api/v1/plugins/reload`（仅 `human_admin`）
  - `ALL /api/v1/p/:pluginId/*`：优先匹配 `/api/v1/p/:pluginId/ui/*` 安全静态托管（严格 `realpath`/前缀防越界），否则分派给该插件通过 `ctx.registerRoute` 注册的处理函数。

### Step 4：落地两个官方示范 Pack
- **`packs/nas/`**：
  - `docker-update-check`（复用原 `tools/docker-update-check/` 的检查逻辑与离线 mock；原有 `tools/docker-update-check` 可保留做兼容测试或由 Profile 控制不重复冲突）；
  - `nas-status`（L2 UI 插件，注册 `topbar.widget` 胶囊，显示当前节点状态与模式）。
- **`packs/subscriptions/`**：
  - `subscriptions` 插件（Host + L2 UI + Action）：
    - `ctx.kv` 持久化订阅列表（首次启动在空状态下可提供少量演示数据或支持前端一键添加）；
    - 注册路由 `GET /items`、`POST /items`、`DELETE /items/:id`；
    - 注册只读 Action `subscriptions.summary`（输入可选 `currency`，输出月度折合总额、年支出及即将到期列表，**验证非 NAS 插件也能被 Web Runner / CLI / MCP 统一发现调用**）；
    - 提供原生 ESM `ui/entry.js`，遵循 Multica/Orca `tokens.css` 样式呈现高密度订阅看板与新增表单。

### Step 5：改造 `web/` 为去 NAS 化的 Slot 工作台外壳（含交互精修与中英文切换）
- 清理 `web/` 中写死的 `QNAP` 标识与硬编码侧栏（将其改为由 `GET /api/v1/ui/manifest` 驱动的 Slot 渲染）。
- **执行按钮归位与动态文案**：彻底从全局顶栏移除 `Run Action`，将执行按钮放回参数表单最右侧；文案随动作名与模式切换（中文：`执行 · <动作名>` / `试跑预演` / `申请执行（需确认）`；英文：`Run · <Action>` / `Dry Run` / `Request Approval`）。
- **左侧导航去重**：移除 `HOSTED TOOLS` 冗余区；改为「已装插件（按 Pack 分组、显示可读名称、每个插件只出现一次）」+「工作台系统（能力目录 / 运行记录 / 审批队列 / 插件管理）」。有 L2 页面的插件（如「订阅账单」）直达业务页，其后台 Action 仅在「能力目录」呈现。
- **按场景显隐检查器与日志抽屉（Contextual Chrome）**：在「订阅账单」「插件管理」「能力目录」等非运行页面默认隐藏右侧检查器并收起底部日志栏；仅在「动作执行面板」和「运行记录」展开。
- **内置中英文切换（`zh-CN` / `en`）**：
  - 轻量字典实现全站外壳（导航、顶栏、检查器、状态标签、空态、弹窗、`⌘K`）中英文一致切换，持久化于 `localStorage`（默认 `zh-CN`），左下角放置 `中 / EN` 快捷按钮且支持 `⌘K` 切换；
  - 通过 `uiCtx.locale` 与 `uiCtx.onLocaleChange(cb)` 同步通知 L2 UI 插件（`nas-status`、`subscriptions` 均同步支持中英文切换）。
- **细节修复**：日期输入框留足最小宽度（`>= 148px`）避免 `mm/dd/yyyy` 被图标遮挡；空能力目录增加一键跳转「插件管理」的引导按钮。
- 新增 **Plugins 页面（`/plugins`）**：
  - 分区展示 **Packs（场景插件包）** 与 **Plugins（已加载插件）**，展示每个插件的状态灯（`active` / `disabled` / `error`）、贡献的 Services/Actions/UI Slots 与错误信息；
  - 提供一键启停开关，切换后刷新 `/api/v1/ui/manifest` 与目录，**页面上的导航、顶栏胶囊和工具列表即时生灭**！
- 实现 L2 ESM Slot 挂载器（`mount(container, uiCtx)` + 路由切换/插件停用时调用返回的 `unmount` 清理），并支持插件注册的 `⌘K` 命令。

### Step 6：验证与本地预览交付
- 质量门禁全部通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（确保原有 M0/Web 测试全部通过 + 新增微内核/契约/双 Pack 启停/KV 隔离/UI 静态路径穿越防护测试）、`pnpm --filter @nas-hub/web build`。
- 在 QNAP 局域网环境启动新版预览（`http://192.168.31.82:<port>/...`），通过真实浏览器核验：
  1. 同时开启 `pack-nas` + `pack-subscriptions` 时，顶栏有 NAS 胶囊、侧栏同时有「订阅账单」与 Docker 工具；
  2. 在「Plugins」页关闭 `pack-nas` → 顶栏 NAS 胶囊与 Docker 工具即时消失，工作台变为纯净个人订阅面板；
  3. 在「订阅账单」页新增一条订阅并在 Capabilities / CLI 中调用 `subscriptions.summary` 拿到实时汇总；
  4. 附上局域网可访问地址与关键状态切换截图供用户验收。
