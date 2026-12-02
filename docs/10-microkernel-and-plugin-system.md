# 10. Pi 风格微内核与「万物皆插件」架构规范

> **定位反转**：本项目不再被定义为「NAS 工具管理面板」，而是一个**零领域知识的个人能力微内核与双端插件工作台**。
> **NAS 只是其中一个插件包（`pack-nas`）带来的效果**；拔掉 `pack-nas`，它就是一个干净的通用工作台；装上 `pack-subscriptions`、`pack-media` 或 AI 现场编写的插件包，它就会立刻生长出对应的能力与界面。

---

## 1. 设计哲学（Pi 极简透明内核 + Slot 插件化）

借鉴 **Pi（`pi-mono` / `pi-coding-agent`）** 的核心信条，并结合我们已落地的安全护栏与 Multica / Orca 三栏工作台：

1. **极简、透明、零框架黑盒**
   - 不引入重型 DI/OSGi 容器框架；内核核心 `Kernel` 与 `PluginContext` 控制在约 **250–350 行清晰 TypeScript** 内。
   - 任何人类开发者或 AI Agent 读一遍 `control-plane/src/kernel/` 就能完全理解扩展机制，并能直接编写新插件装入运行。
2. **内核零业务语义（Domain-Agnostic Core）**
   - 内核**不认识** Docker、QNAP、MoviePilot、账单或订阅；代码中禁止再写死 `QNAP`、NAS 专有路径或特定业务导航。
   - 内核只提供 **6 个不可再分的原语**，其余一切（包括现有 `tools/*/manifest.yaml` 目录式脚本工具、未来的定时调度、通知网关、NAS 运维、订阅管理）一律作为**标准插件**挂载。
3. **Host + UI 双端插件，三档渐进**
   - 简单工作流/脚本（**L1**）：0 行前端代码，由 `input_schema` 自动渲染表单和表格；
   - 有状态小应用/自定义面板（**L2**）：插件提供极简标准 ESM 前端入口（共享宿主 `tokens.css` 视觉变量），通过 Slot 原生融入三栏工作台；
   - 已有独立容器/重型 Web 服务（**L3**）：通过 `link` / `embed` 挂入导航与统一事件。
4. **Pack + Profile 装配（换包即换形态）**
   - 相关插件打包为一个 **Pack**（`pack.yaml`）；
   - 实例启动时由一份 **`profile.yaml`** 声明启用了哪些 Pack 与独立 Plugin，支持在 Web 插件管理器中实时启停与重载。

---

## 2. 微内核的 6 个最小原语（`control-plane/src/kernel/`）

```text
control-plane/src/kernel/
├── types.ts        # Kernel / PluginContext / Contribution / ServiceToken / UiSlot 类型
├── events.ts       # 轻量内存事件总线（支持通配符前缀、最大递归深度 5 防环路、dispose 自动解绑）
├── kv.ts           # 基于 SQLite `plugin_kv` 表的插件命名空间隔离 KV 存储
├── registry.ts     # 统一贡献点注册表（services / actions / routes / uiSlots / skills）
└── kernel.ts       # Profile 解析、拓扑加载、apply(ctx) 执行、失败回滚与 dispose 卸载
```

### 2.1 `PluginContext` 编程接口（Host 插件 `apply(ctx)` 入参）

```ts
export interface PluginContext {
  readonly pluginId: string;
  readonly packId?: string;
  readonly pluginDir: string;
  readonly dataDir: string;                  // <data>/plugins/<pluginId>/
  readonly config: Record<string, unknown>;  // 经 config_schema 校验与默认值填充后的配置

  /** 1. Service 注入与提供（替代重型 DI 框架） */
  provideService<T>(name: string, impl: T): void;
  getService<T>(name: string): T | undefined;
  requireService<T>(name: string): T;

  /** 2. 注册可执行 Action（自动暴露给 Web / CLI / MCP，走统一审批、锁与日志管线） */
  registerAction(action: RuntimeActionDefinition): void;

  /** 3. 注册命名空间 HTTP 路由：自动挂载在 /api/v1/p/<pluginId><path> */
  registerRoute(def: PluginRouteDefinition): void;

  /** 4. 注册前端 UI Slot（与 plugin.yaml 中声明的 ui.slots 合并） */
  registerUiSlot(slot: UiSlotContribution): void;

  /** 5. 隔离持久化存储与密钥脱敏注册 */
  readonly kv: ScopedKvStore;                // get / set / delete / list(prefix?)
  registerSecret(value: string): () => void; // returned callback removes the value from redaction

  /** 6. 轻量事件总线 */
  readonly events: ScopedEventBus;           // emit(type, payload) / on(pattern, handler)

  /** 7. 清理钩子（插件停用或重载时逆序执行） */
  onDispose(fn: () => void | Promise<void>): void;
}
```

### 2.2 生命周期与失败隔离铁律

宿主插件在激活后可用 `ctx.actions.catalog/describe/validate/invoke` 查阅、校验和发起动作，通过 `ctx.runs.get/reject` 读取自己的运行或拒绝自己的待审批运行。调用以 `agent:plugin:<id>` 记账，默认无写权限。定时触发可标记 `trigger: "schedule"`，确认类动作仍走人工审批。旧节点继续收到兼容的 `agent` 触发值，中心保留实际触发来源。

`core.run.updated` 在运行写入和状态变更后发出，载荷包括运行 ID、动作、状态、操作者和触发来源。`core.approval.decided` 在审批决定持久化后发出。订阅者应在启动时读取现有运行，并在收到事件后按运行 ID 更新本地状态。

引擎通过 `capabilities` 声明工作区写入、完整权限、流式回调、图片和自定义 MCP 能力。宿主插件可在 `ctx.engines.run` 指定 `sandbox`、附件、额外 MCP 服务和各类回调。传给流式订阅者和最终返回值的内容使用相同的凭据脱敏规则。现有远端引擎仍可接受隔离工作目录内的对话调用，宿主文件和自定义 MCP 只供本机注册引擎使用。

宿主插件可以在 `apply(ctx)` 调用 `ctx.registerWebSocket({ path, connect })`。浏览器管理员先向插件的 `_socket-ticket` 路由提交路径和初始载荷，随后用返回的路径及子协议打开 WebSocket。一次性票据绑定请求来源和插件当前加载版本，插件重载或卸载会关闭该版本的连接。

宿主插件可以为 `POST` 路由声明 `webhookToken(params)`，返回该 Hook 的 64 位小写十六进制令牌。客户端可使用 `X-Webhook-Token`、Bearer 或声明为 `:secret` 的路径段。令牌只授权这条路由。请求体支持 JSON 和 URL 编码表单，上限为 128 KiB。处理器可用 `accessScope` 限制来源。插件可以在运行期间用 `registerSecret` 注册新密钥，轮换或撤销密钥时调用返回的回调。

目标节点可声明提供的双向流，控制面使用 `stream.open`、`stream.input`、`stream.output` 和 `stream.close` 交换有大小限制的 JSON 帧。终端在支持通用流的节点上使用该协议，旧节点仍可按已有协议连接。终端文档单独限制 xterm 的动态样式作用域，工作台文档使用严格样式策略。

1. **单插件故障绝不拖垮内核**：任意插件的 `plugin.yaml` 非法、依赖缺失或 `apply(ctx)` 抛错时，内核自动回滚该插件已注册的所有贡献点与清理钩子，将其标记为 `status: "error"` 并记录可读错误，其余插件与「插件管理器」照常启动。
2. **所有注册自动绑定 `dispose`**：插件通过 `ctx.register*`、`ctx.provideService`、`ctx.events.on` 写入的条目都会被内核自动追踪；当插件在 Web 上被禁用或重载时，一键自动注销，防止路由/监听器泄漏。
3. **权限隔离**：
   - `registerRoute` 默认要求有效的 Bearer Token 鉴权（可通过 `auth: "admin" | "any"` 指定，默认 `"admin"`，不允许无意暴露未鉴权写接口）；
   - `plugin_kv` 的每条读写强制带 `WHERE plugin_id = ?`，插件之间不能越权读取彼此存储；跨插件协作必须走显式 `Service` 或 `Event`。

---

## 3. 三份正式契约（`specs/`）

| 契约文件 | JSON Schema | 作用 |
| --- | --- | --- |
| `plugin.yaml` | [`specs/plugin.schema.json`](../specs/plugin.schema.json) | 描述单个插件的身份、依赖（`requires`）、提供服务（`provides`）、Host ESM 入口、UI 档位与 Slots、声明式 Actions 与 Skills |
| `pack.yaml` | [`specs/pack.schema.json`](../specs/pack.schema.json) | 将一组相关插件、默认配置、侧栏分组与 Skills 打包成可整体启停的场景包（如 `pack-nas`、`pack-subscriptions`） |
| `profile.yaml` | [`specs/profile.schema.json`](../specs/profile.schema.json) | 声明当前运行实例装配哪些 Pack 与独立 Plugin（含局部 `enabled` / `config` 覆盖），是本地持久化的真源 |

> **向后兼容承诺**：现有 `tools/*/manifest.yaml`（`api_version: "nas-hub/v1"`）通过内置基础插件 `core-tool-runner` 无缝加载；同时 `pack.yaml` 下的插件目录也兼容识别 `plugin.yaml`（优先）或旧版 `manifest.yaml`。

---

## 4. Web Shell Slot 架构（去 NAS 化的 Multica / Orca 外壳）

保持 `docs/09-web-ui-design.md` 定义的 Obsidian Dark / Porcelain Light 视觉体系与三栏布局，但将 `web/` 改造为**纯 Slot 驱动的通用工作台外壳**：

### 4.1 6 个标准前端扩展槽（UI Slots）

| Slot 名称 | 渲染位置 | 典型贡献者示例 |
| --- | --- | --- |
| `sidebar.nav` | 左侧导航栏（按 `group` 分组、`order` 排序） | 核心插件（Capabilities / Runs / Approvals / Plugins）、`pack-subscriptions`（订阅账单） |
| `page` | 中间主画布（匹配 `route`） | `plugin-subscriptions` 自定义月度看板与增删改页、`core-plugin-manager` 插件管理页 |
| `topbar.widget` | 顶栏右侧胶囊区 | `pack-nas` 的 `nas-status` 贡献 `NAS · Online` 状态胶囊（**彻底移除硬编码的 `QNAP`**） |
| `inspector.section` | 右侧检查器扩展区块 | 特定插件补充上下文元数据 |
| `result.renderer` | Action 执行结果的自定义渲染器 | 特定工具输出的可视化视图（未匹配时回退通用表格 / JSON） |
| `command` | `⌘K` 全局命令面板条目 | 任意插件注册快捷跳转或触发动作 |

### 4.2 聚合清单接口 `GET /api/v1/ui/manifest`

Web Shell 启动并完成登录后，调用 `GET /api/v1/ui/manifest` 获取当前 Profile 装配出的完整 UI 拓扑：

```json
{
  "profile": { "name": "personal", "title": "Personal Workbench" },
  "packs": [
    { "id": "pack-nas", "name": "NAS 运维套件", "enabled": true, "ui_group": { "label": "NAS", "order": 20 } }
  ],
  "plugins": [
    {
      "id": "subscriptions",
      "pack_id": "pack-subscriptions",
      "name": "个人订阅账单",
      "status": "active",
      "ui": {
        "mode": "module",
        "entry_url": "/api/v1/p/subscriptions/ui/entry.js",
        "slots": [
          { "slot": "sidebar.nav", "id": "subscriptions.nav", "label": "订阅账单", "icon": "CreditCard", "group": "生活与财务", "route": "/p/subscriptions", "order": 10 },
          { "slot": "page", "id": "subscriptions.page", "label": "订阅账单", "route": "/p/subscriptions", "export": "mountPage" }
        ]
      }
    }
  ]
}
```

### 4.3 L2 原生 ESM UI 插件协议（极简、零打包耦合、同步多语言）

为了做到像 Pi 一样轻量、让 AI 甚至不装任何前端构建工具就能直接写出一个美观的 L2 UI 插件，**L2 UI 插件约定采用标准浏览器原生 ESM + DOM/HTML 挂载接口**（不强制插件打包 React 副本，也支持插件自行构建后输出 ESM）：

```js
// packs/subscriptions/plugins/subscriptions/ui/entry.js
export function mountPage(container, ctx) {
  // ctx.apiFetch('/api/v1/p/subscriptions/items') — 自动附带管理员 Bearer Token
  // ctx.invokeAction('subscriptions.summary', {})
  // ctx.toast('已保存')
  // ctx.navigate('/runs')
  // ctx.locale — 当前语言 ("zh-CN" | "en")；ctx.onLocaleChange(cb) — 响应顶栏/侧栏中英文切换
  // 样式直接复用宿主的 var(--bg-surface), var(--border-subtle), var(--text-primary) 等 Design Tokens
  const render = (locale) => {
    container.innerHTML = `<div class="plugin-surface">...</div>`;
  };
  render(ctx.locale);
  const offLocale = ctx.onLocaleChange(render);
  return () => {
    offLocale?.();
    container.innerHTML = "";
  };
}
```

- **交互与多语言约定**：
  - Web Shell 内置轻量 `zh-CN` / `en` 双语字典（默认 `zh-CN`，持久化于 `localStorage`），左下角与 `⌘K` 均支持一键切换；
  - 侧边栏按 Pack 分组展示人类名称，**每个已启用插件只出现一次**（移除 `HOSTED TOOLS` 重复区）；
  - 非运行页面默认隐藏右侧空检查器、默认收起底部日志抽屉；表单执行按钮归位到表单最右侧，禁止悬浮在全局顶栏。
- **安全与边界**：控制面托管 `/api/v1/p/:pluginId/ui/*` 时，严格校验解析后的路径必须位于该插件的 `ui.dir` 内部（防 `..` 路径穿越与软链逃逸），并校验扩展名与 `Content-Type`；未启用或加载失败的插件不得提供静态资源。

---

## 5. 插件管理器与动态启停 API

作为内核默认启用的基础能力，提供统一的 HTTP API 与 Web 管理页（`/plugins`）：

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /api/v1/ui/manifest` | 任意已鉴权 | 返回当前 Profile 标题、启用 Pack、所有活跃 UI Slots 与 L2 入口 URL |
| `GET /api/v1/packs` | 任意已鉴权 | 列出当前 Profile 已知的所有 Pack（含启用状态、包含插件列表、分组信息） |
| `POST /api/v1/packs/:packId/toggle` | `human_admin` | 启用/停用整个 Pack，持久化回写 `profile.yaml` 并热重载内核 |
| `GET /api/v1/plugins` | 任意已鉴权 | 列出全部插件（状态 `active` / `disabled` / `error`、所属 Pack、提供的 Services/Actions/Slots、错误详情） |
| `POST /api/v1/plugins/:pluginId/toggle` | `human_admin` | 启停单个插件，持久化回写 `profile.yaml` 并热重载内核 |
| `POST /api/v1/plugins/reload` | `human_admin` | 强制重新读取 `profile.yaml` 与磁盘插件清单并重载 |
| `ALL /api/v1/p/:pluginId/*` | 路由自定（默认 `human_admin`） | 转发到该插件通过 `ctx.registerRoute` 注册的后端处理函数或 `ui/*` 静态资源 |

---

## 6. 首期双 Pack 验证模型（证明「NAS 只是其中一个插件包」）

为直观验证“万物皆插件、拔包即变身”，首期本地交付内置两个截然不同的官方 Pack：

1. **`packs/nas/`（`pack-nas` — NAS 运维包）**
   - `plugins/docker-update-check/`：迁移并保留现有 Docker 镜像检查工具（支持真实只读代理 + `NASHUB_MOCK=1` 离线模拟）；
   - `plugins/nas-status/`（L2 UI 插件）：向 `topbar.widget` 注册状态胶囊（展示主机/运行模式），向 `command` 注册快捷检查命令；**一旦停用 `pack-nas`，顶栏的 NAS 胶囊和 Docker 工具立刻完全消失**。
2. **`packs/subscriptions/`（`pack-subscriptions` — 个人订阅账单包，非 NAS 场景）**
   - `plugins/subscriptions/`（Host + L2 UI + Action 全栈示范插件）：
     - Host `apply(ctx)`：使用 `ctx.kv` 持久化订阅条目（名称、金额、币种、周期、下次扣费日），注册 `/api/v1/p/subscriptions/items` 增删查路由，并注册只读 Action `subscriptions.summary`（汇总月/年支出与即将到期项，可供 CLI / MCP / Agent 直接查询！）；
     - UI `ui/entry.js`：向 `sidebar.nav` + `page` 注册「订阅账单」页面，使用宿主 Multica/Orca Tokens 呈现极简内联 KPI 条、订阅列表与新增表单。

**验收效果**：用户在局域网浏览器打开同一个地址，进入「Plugins」页面：
- 同时开启 `pack-nas` + `pack-subscriptions` → 个人全能中枢；
- 关闭 `pack-nas` → 瞬间变成纯净的个人订阅工作台，界面零 NAS 痕迹；
- 关闭两个 Pack → 退化为纯净的空白微内核工作台（只剩插件管理与核心运行/审批壳）。
