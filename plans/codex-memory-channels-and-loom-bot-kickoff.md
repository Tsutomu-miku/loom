# Codex 实施手册 — 独立长期记忆（Memory）、统一渠道（Channels）、任务看板透明化与 Loom Bot

本手册指导 **Codex** 按 [`docs/17-memory-channels-and-loom-bot.md`](../docs/17-memory-channels-and-loom-bot.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，分 5 个阶段完成微内核增强、渠道插件合并、独立 `memory` 插件、`task-board` 标准 Actions 补齐、`loom-bot` 落地以及 QNAP 常驻工作台实机验收。

> **安全与运维红线**：
> - **绝不重启、修改或影响 QNAP 线上 `media`、`music`、`mihomo` 容器**；
> - 绝不在代码、日志、Commit、截图或工单回复中泄露任何管理员 Token、临时 MCP Token、微信扫码凭据或第三方密钥；
> - `loom-bot` 调用 Codex / DSH 时**严禁修改用户全局 `~/.codex` 或 `~/.dsh` 配置**，MCP 注入必须通过运行期参数或插件隔离临时目录完成并在结束时清理；
> - 所有新增与改造插件 UI 必须严格遵守 `docs/15` `.lm-*` 原语与暗/浅双主题规范；
> - 升级 QNAP 常驻工作台前必须先完整备份 `profile.yaml`、SQLite 及旧 3 个渠道插件的数据目录。

---

## 1. 必读真源

1. [`docs/17-memory-channels-and-loom-bot.md`](../docs/17-memory-channels-and-loom-bot.md) — 本轮完整架构、接口契约与安全边界真源
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与 `.lm-*` 原语规范
3. [`docs/16-channels-and-notification-center.md`](../docs/16-channels-and-notification-center.md) — `channels` 双向契约与 `notification-center` 兼容参考

---

## 2. 分阶段实施清单（6 步）

### Step 1：Loom 微内核增强（`Tsutomu-miku/loom`）
1. **极薄 `MemoryService` 契约**：在 `control-plane/src/kernel/types.ts` 中新增 `MemoryCoreDocs`、`MemorySearchItem`、`MemoryWriteInput`、`MemoryService`（以及 `McpBridgeOptions`、`McpBridgeConfig`），内核零存储逻辑；
2. **受控本机 MCP 桥接（`ctx.createMcpBridge`）**：
   - 在 `Store` 中实现运行期临时令牌的注册与吊销（`registerEphemeralToken` / `revokeEphemeralToken`），不落盘至配置文件；
   - 在 `Hub` / `api.ts` / `index.ts` 中记录 Fastify 实际监听后的本机回环地址（如 `http://127.0.0.1:<actualPort>`）；
   - 在 `ContributionRegistry`（`PluginContext`）中实现 `ctx.createMcpBridge(options?)`：
     - 签发 `role: "agent"`、`actor: "agent:plugin:<pluginId>"`、`allow_write: options?.allowWrite ?? true` 的随机高熵临时 token，并立即加入共享 `Redactor` 脱敏集合；
     - 返回 `{ command: process.execPath, args: [cliEntry, "mcp"], env: { LOOM_API_URL, LOOM_TOKEN }, dispose }`；
     - 在 `bridge.dispose()` 与插件 `dispose` 时自动吊销所有临时 token；
3. **`loom mcp` 短等待优化**：
   - 在 `control-plane/src/protocol.ts` 的 `invokeSchema` 增加可选 `wait_ms`（`0`~`30000`）；
   - 在 `control-plane/src/mcp.ts` 中，调用 HTTP `/actions/:fqn/invoke` 前剥离 `wait_ms`，当状态为 `queued` / `running` 时默认短轮询 `get_run` 最多 `10000ms`（遇到 `pending_approval` 或终态立即返回），减少快动作的额外工具调用轮次；
4. 编写单元与集成测试，重点验证：`allowWrite: true/false`、**`risk: "confirm"` 即使传 `confirmed: true` 也强制落入 `pending_approval` 并触发 `core.approval.requested`**、临时 token 脱敏与 `dispose` 后返回 `401`、以及 `loom mcp` 短等待行为。

### Step 2：`task-board` 补齐标准 Loom Actions 与可选记忆联动（`Tsutomu-miku/dsh-task-board`）
1. 保持原有 DSH 插件入口、现有全部测试及 Loom 前端看板 100% 零回归；
2. 在 `hub-host.mjs` 中基于现有 `getBoard()` 注册 5 个标准 Actions：
   - `task-board.list_cards`（`read`）
   - `task-board.get_card`（`read`）
   - `task-board.create_card`（`write`）
   - `task-board.run_card`（`write`）
   - `task-board.get_run`（`read`）
3. 在 `plugin.yaml` 的 `config_schema` 新增可选 `injectMemoryContext`（默认 `true`），在派发新任务时若 `ctx.getService("memory")` 可用，将核心 `USER.md` + `MEMORY.md` 精简摘要（≤ 2000 字符）安全注入上下文；
4. 补齐针对 5 个 Actions 与可选记忆注入的自动化测试，跑通 `test / build` 并推送 `main`。

### Step 3：合并统一 `channels` 插件（`Tsutomu-miku/loom-plugins/plugins/channels`）
1. 将原 `plugins/channel-weixin`、`plugins/channel-qq`、`plugins/channel-webhook` 完整合并为单一插件 **`plugins/channels`**（侧栏只占 1 个入口 `/p/channels`，页内 3 个 Tab：`微信`、`QQ`、`Webhook`，遵循 `docs/15` `.lm-*` 原语 + `locales/en.json`）；
2. 完整保留原有渠道 ID 前缀（`weixin:*`、`qq:*`、`webhook:*`）、微信白底 Canvas 二维码与 `getupdates` 长轮询入站、QQ Bot/OneBot 双向收发、全部 Webhook 推送渠道与密钥脱敏，以及 `channels.list` / `channels.send` / `channels.test` Actions，保证 `notification-center` 零回归；
3. 移除旧的 `channel-weixin/`、`channel-qq/`、`channel-webhook/` 目录，提供无损数据迁移辅助函数/脚本以便把 QNAP 上原 3 个插件的已保存渠道配置无缝迁入 `channels`。

### Step 4：实现独立长期记忆插件 `memory`（`Tsutomu-miku/loom-plugins/plugins/memory`）
1. 在 `ctx.dataDir` 下实现透明文件 + SQLite FTS5 混合存储（`USER.md`、`MEMORY.md`、`daily/YYYY-MM-DD.md`、`memory.sqlite`）：
   - **必须实现中文友好的检索策略**（FTS5 `trigram` 或 CJK bigram + 短词 `LIKE` 权重兜底），确保纯中文子串关键词查询 100% 准确命中；
   - 文件编辑与 SQLite 索引同步一致，写入支持 `dedupKey` 防重与 `source` / `tags` 标注；
2. 同时暴露双平面能力：
   - `ctx.provideService("memory", ...)`（完整实现 `MemoryService`）；
   - 注册 5 个标准 Actions：`memory.read_core`（`read`）、`memory.search`（`read`）、`memory.remember`（`write`）、`memory.list_daily`（`read`）、`memory.forget`（`write`）；
3. 实现三 Tab Web UI（`核心记忆`、`情景日志`、`检索测试`），严格遵循 `docs/15` `.lm-*` 原语与暗/浅双主题（附 `locales/en.json`）。

### Step 5：实现个人 AI 伴侣插件 `loom-bot`（`Tsutomu-miku/loom-plugins/plugins/loom-bot`）
1. **多端会话与渠道接管**：
   - 在 `<dataDir>/bot.sqlite` 持久管理网页 + 微信/QQ 连续会话，按会话串行队列执行；
   - 订阅 `channel.message.received`，支持勾选接管的双向渠道（自动发现 `ctx.channels.list()`）与发送者白名单 / 已绑定默认对话许可，回复通过 `ctx.channels.send()` 原路返回（透传 `conversationId` / `replyTo` / `contextToken`）；
2. **Codex / DSH 双基座 + 自动挂载 `loom mcp`**：
   - 先实测本机 `codex` 与 `dsh` CLI 版本支持隔离挂载 stdio MCP Server 的确切参数（绝不改动 `~/.codex` / `~/.dsh`）；
   - 通过 `ctx.createMcpBridge({ allowWrite: config.mcpAllowWrite ?? true })` 自动注入名为 `loom` 的 MCP Server，工作目录限定在 `<dataDir>/sandbox/` 隔离只读沙箱；
   - 支持 Codex（默认）与 DSH 热切，切基座时自动带入近期对话摘要与长期记忆，不丢上下文；
   - 遇到 `pending_approval` 高危动作时，在对话中清晰展示 `run_id` 与审批提示；
3. **联动 `memory` 与快捷指令**：
   - 每轮自动从 `ctx.getService("memory")` 注入精简核心记忆与 `search` 召回片段（未装 `memory` 时优雅降级）；
   - 实现原生快捷指令：`/remember`、`/memory`、`/new`、`/engine codex|dsh`、`/tools`、`/help`；
   - 支持 `/new` 或会话轮次达阈值时自动提炼关键结论写入 `memory`（带开关，默认开启，不覆写用户手写核心文件）；
   - 注册 `loom-bot.list_sessions`（`read`）与 `loom-bot.send_message`（`write`）Actions；
4. **三 Tab Web UI**（`对话`、`人设与指令`、`渠道与安全`，遵循 `docs/15` `.lm-*` 原语与中英文），更新 `loom-plugins/README.md` 并补齐自动化测试。

### Step 6：三仓测试、合入 `main` 与 QNAP 实机端到端验收（`http://192.168.31.82:3081/`）
1. 在 `loom`、`dsh-task-board`、`loom-plugins` 分别跑通全部 `typecheck / lint / test / build` 并合入各自 `main` 分支；
2. 备份 QNAP 常驻工作台 `profile.yaml`、SQLite 与旧 3 个渠道插件数据目录；
3. 升级工作台至最新 `loom`，热更新 `task-board`，卸载旧 `channel-weixin` / `channel-qq` / `channel-webhook` 并无损迁移其已存配置至统一 `channels`，通过页面「+ 添加插件」从 `https://github.com/Tsutomu-miku/loom-plugins` 安装 **`channels`**、**`memory`**、**`loom-bot`**；
4. **实机端到端验证（绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - 在 `channels` 页核验旧微信/Webhook 配置迁入完整、二维码可解码、`notification-center` 路由仍正常投递；
   - 在 `memory` 页写入个人偏好并用中文关键词实测检索命中；
   - 在 `loom-bot` 用真实 Codex 基座发一条跨插件自然语言指令（如查订阅摘要 + 查任务看板卡片，以及用 `/remember` 写入一条记忆），**验证 Bot 确实通过 `loom mcp` 透明调用了其他插件**，并确认记忆实时落入 `memory` 插件；
   - 验证 `loom-bot` 的高危 `confirm` 安全边界（确认 agent 令牌调用 `confirm` 动作落入 `pending_approval` 并在通知中心产生提醒，而不是直接执行）；
   - 核对已有 `docker-manager`、`subscriptions`、`notification-center`、`task-board` 数据完整，以及线上 `media`、`music`、`mihomo` 容器 ID 与启动时间未变；
5. 用 Chromium 实测暗/浅主题并附 **5 张截图**（统一 `channels` 页、`memory` 核心记忆与中文检索页、`loom-bot` 跨插件调用对话流、`loom-bot` 渠道与安全设置页、浅色模式抽检），附 3 个仓库最新提交链接。
