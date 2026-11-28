# Codex 实施手册 — 通信渠道（Channels）与通知中心（Notification Center）解耦重构

本手册指导 **Codex** 按 [`docs/16-channels-and-notification-center.md`](../docs/16-channels-and-notification-center.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，在 **Loom 微内核** 中落地 `channels` 双向契约，并将原耦合的 `notifier` 插件拆分为 **3 个独立通信渠道插件** + **1 个专注网页收件箱/顶栏铃铛/分类聚合/路由触发器的 `notification-center` 插件**。

> **安全与运维纪律**：
> - 严守 `nas-ops` 红线：**绝不重启或修改 `media`、`music`、`mihomo` 等线上业务容器**；
> - 绝不在任何日志、代码、Commit、评论中泄露任何 Token、Secret 或微信扫码登录凭据；
> - 所有新增与改造插件必须严格遵守 `docs/15` 的 `.lm-*` 原语与暗/浅双主题规范；
> - 升级 QNAP 常驻工作台前必须先备份 `profile.yaml` 与 SQLite 数据库。

---

## 1. 必读真源

1. [`docs/16-channels-and-notification-center.md`](../docs/16-channels-and-notification-center.md) — 本轮 `channels` 契约与插件拆分架构真源
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与 `.lm-*` 共享原语规范

---

## 2. 分步实施清单（5 步）

### Step 1：Loom 微内核实现 `channels` 双向渠道注册表（`Tsutomu-miku/loom`）
1. 在 `control-plane/src/kernel/types.ts` 中新增 `ChannelCapabilities`、`ChannelDescriptor`、`ChannelOutboundMessage`、`ChannelSendResult`、`ChannelInboundMessage`、`ChannelRegistration`，并在 `NotifyMessage` 中向后兼容地补齐 `category`、`groupKey`、`source`；
2. 在 `control-plane/src/kernel/registry.ts`（`ContributionRegistry`）中为 `PluginContext` 实现：
   - `ctx.registerChannel(registration)`（支持 `apply` 及运行期动态注册，返回 `unregister()`，插件 `dispose` 时自动清理其全部渠道，严格校验 ID 格式与全局唯一性）；
   - `ctx.channels.list()`、`ctx.channels.get(id)`、`ctx.channels.send(id, msg)`（统一计时、捕获异常并用所属插件 `Redactor` 脱敏）；
   - `ctx.channels.emitInbound(msg)`（校验 `channelId` 归属当前插件，发射标准内核事件 `channel.message.received`）；
3. 编写 `control-plane/test/` 单元测试覆盖：多插件并发注册不同渠道、跨插件 `channels.send`、错误脱敏、重复 ID 拦截、插件 `dispose` 自动清理、`emitInbound` 归属校验与 `channel.message.received` 订阅触发。

### Step 2：在 `Tsutomu-miku/loom-plugins` 中拆建 3 个独立通信渠道插件
复用原 `plugins/notifier/` 中已经验证通过的微信 iLink（含 Canvas 二维码）、QQ Bot、OneBot、WxPusher/PushPlus/Server酱、企业微信、飞书与通用 Webhook 传输层代码，干净拆分至 `plugins/` 下三个独立插件（全部使用宿主 `.lm-*` 原语，侧栏统一归属 `通信渠道` 分组，附 `locales/en.json`）：

1. **`plugins/channel-weixin`**：
   - 页面内微信 iLink 扫码登录绑定（保持白色安静区清晰 Canvas 二维码与过期刷新）、解绑、账号状态展示与 `[发送测试消息]`；
   - 收到微信入站消息（`getupdates` 长轮询，支持开关启停与 `onDispose` 优雅中止）时更新最新 `context_token` 并调用 `ctx.channels.emitInbound(...)` 发射 `channel.message.received`；
   - 动态调用 `ctx.registerChannel(...)` 注册渠道（`capabilities: { send: true, receive: true }`），暴露 `channel-weixin.send` Action。
2. **`plugins/channel-qq`**：
   - 支持在同一插件中管理多个 QQ 渠道实例（官方 QQ Bot API 与 OneBot v11 / NapCatQQ）；
   - 预留/实现入站消息接收并调用 `ctx.channels.emitInbound(...)` 发射 `channel.message.received`（如 OneBot 入站 Webhook 路由与 QQ Bot Gateway 绑定）；
   - 动态调用 `ctx.registerChannel(...)` 注册每个启用实例，提供 `[发送测试消息]` 与 `channel-qq.send` Action。
3. **`plugins/channel-webhook`**：
   - 承载单向 HTTP 推送渠道（WxPusher / PushPlus / Server酱³、企业微信应用含自定义 `baseUrl`、飞书 Webhook、通用 JSON Webhook）；
   - 动态调用 `ctx.registerChannel(...)`（`capabilities: { send: true, receive: false }`），提供 `[发送测试消息]` 与 `channel-webhook.send` Action。

### Step 3：在 `Tsutomu-miku/loom-plugins` 中实现全新 `plugins/notification-center`（并移除旧 `plugins/notifier`）
1. **数据层与核心服务（`host.mjs`）**：
   - 在 `ctx.dataDir` 持久化通知条目（保留最近 500 条）、路由规则、免打扰/去重配置与外部渠道投递回执；
   - 通过 `ctx.provideService("notify", ...)` 提供全局通知服务（兼容 `docker-manager`、`task-board`、`subscriptions` 等全部插件，零破坏）；
   - 订阅内核 `core.run.failed`（默认 `category: "ops", level: "error"`）与 `core.approval.requested`（默认 `category: "approval", level: "warn"`）；
   - 收到通知时：先落库进网页收件箱（支持同 `groupKey` 聚合统计），再按已配置的路由规则、静默时段与去重冷却，通过 `ctx.channels.send(channelId, ...)` 触发匹配的外部渠道并记录回执；
   - 暴露 `notification-center.send`（`write`）与 `notification-center.list`（`read`）Actions，以及面向前端收件箱/顶栏铃铛的插件 API 路由。
2. **双 UI 入口（严格遵守 `docs/15` `.lm-*` 原语，中英文同步）**：
   - **顶栏铃铛挂件（`topbar.widget`）**：显示未读数徽标，点击弹出轻量未读预览浮层（标已读、一键全部已读、点击跳转 `url`、跳转通知中心主页面），并支持可选的浏览器桌面通知提醒（`Notification API`）；
   - **主页面（`page`，`/p/notification-center`）**：
     - **收件箱 Tab**：按未读/全部/已归档、分类、级别筛选；同 `groupKey` 自动聚合折叠（显示 `×N` 可展开明细）；单条标已读/归档/跳来源页/看渠道投递回执；右上角提供 `[全部标为已读]` 与 `[发送测试通知]`；
     - **路由与规则 Tab**：浏览器桌面通知开关与授权、系统事件自动订阅开关、自动发现 `ctx.channels.list()` 的已安装渠道列表（未装渠道时展示友好引导）、按「分类 + 最低级别 → 选中渠道」配置触发规则、静默时段（标明本地/UTC 时区）与去重冷却设置。
3. 从 `loom-plugins/plugins/` 移除已废弃的旧 `notifier/`（并更新 `loom-plugins/README.md` 列出新的渠道与通知中心插件结构）。

### Step 4：自动化测试与合入 `main`
- 在 `loom` 与 `loom-plugins` 分别跑通全部 `typecheck / lint / test / build`：
  - 验证 `notification-center` 在 **0 个外部渠道插件** 下完整工作（网页收件箱入库、同 `groupKey` 聚合折叠、已读/归档、未读计数）；
  - 验证接入 `channel-webhook` / `channel-weixin` / `channel-qq` 后，通知中心按分类/级别规则正确触发 `ctx.channels.send()` 并记录投递回执、静默时段不拦截网页收件箱但拦截非 error 外部推送；
  - 验证 `channel-weixin` 与 `channel-qq` 模拟收到入站消息时正确触发 `channel.message.received` 内核事件；
- 将 `loom` 与 `loom-plugins` 推送并合入 `main`。

### Step 5：QNAP 常驻工作台无缝迁移与实机视觉验收（`http://192.168.31.82:3081/`）
1. 备份当前 `profile.yaml` 与 SQLite；升级常驻工作台到 `Tsutomu-miku/loom` 最新 `main`；
2. 卸载旧 `notifier` 插件，通过页面「+ 添加插件」从 `https://github.com/Tsutomu-miku/loom-plugins` 勾选安装 **`notification-center`**、**`channel-weixin`**、**`channel-qq`**、**`channel-webhook`**（核验已有 `docker-manager`、`subscriptions`、`task-board` 数据与线上 `media`/`music`/`mihomo` 容器完全无损）；
3. 实机端到端验证：
   - 发送多条不同分类与同 `groupKey` 的测试通知，验证顶栏铃铛未读红点、点击弹出浮层、收件箱分类筛选与聚合折叠展开；
   - 在 `channel-webhook` 配一条本地测试 Webhook，在 `notification-center` 配好路由规则，验证发一条通知同时进网页收件箱并触发渠道投递回执；
   - 验证 `channel-weixin` 扫码二维码弹窗清晰可扫与 `channel-qq` 配置页正常；
4. 用 Chromium 实测并附 4~5 张截图（顶栏铃铛展开与通知中心收件箱聚合视图、通知中心路由规则页自动发现已装渠道、独立 `channel-weixin` 扫码页、独立 `channel-qq` / `channel-webhook` 页、以及浅色模式抽检），汇报各仓库最新提交链接。
