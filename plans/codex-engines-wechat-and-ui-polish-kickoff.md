# Codex 实施手册 — AI 引擎抽象（Engines）、微信双向收发闭环、去硬编码与 UI 美学升级

本手册指导 **Codex** 按 [`docs/18-ai-engines-wechat-and-ui-polish.md`](../docs/18-ai-engines-wechat-and-ui-polish.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，一次性闭环解决用户反馈的 4 个核心问题，并在 QNAP 常驻工作台完成实机验证。

> **不可逾越的红线**：
> - **绝不重启、修改或影响 QNAP 线上 `media`、`music`、`mihomo` 容器**；
> - **绝不修改用户全局 `~/.codex` 或 `~/.dsh` 配置**，但 DSH 执行时**禁止覆写 `DSH_HOME`**，必须让 DSH 正常只读复用本机 `~/.dsh` 里的真实凭据与 Profile；
> - 绝不在代码、日志、Commit、截图或评论中泄露任何 Token、Secret 或微信/DSH 凭据；
> - 升级 QNAP 常驻工作台前必须先完整备份 `profile.yaml` 与 SQLite 数据库；
> - **本轮重点治理硬编码与视觉粗糙**：严禁再拿 `.lm-btn-primary` 当 Tab、严禁硬编码平台白名单或引擎列表、严禁静默吞掉微信入站/回复异常。

---

## 1. 必读真源

1. [`docs/18-ai-engines-wechat-and-ui-polish.md`](../docs/18-ai-engines-wechat-and-ui-polish.md) — 本轮完整契约、去硬编码清单、微信修通方案与 UI 重塑标准
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — UI 设计系统与视觉验收基础门禁

---

## 2. 分步实施清单（6 步）

### Step 1：Loom 微内核 + 宿主 UI 设计系统原语升级（`Tsutomu-miku/loom`）
1. **新增 `engines` 注册表契约**：
   - 在 `control-plane/src/kernel/types.ts` 中新增 `EngineReasoningOption`、`EngineModelDescriptor`、`EngineDescriptor`、`EngineToolCallSummary`、`EngineRunRequest`、`EngineRunResult`、`EngineRegistration`、`Engines`，并在 `PluginContext` 暴露 `engines` 与 `registerEngine()`；
   - 新增 `control-plane/src/kernel/engines.ts`（`EngineRegistry`），在 `ContributionRegistry` 中集成注册、全局唯一 ID 校验、列表、模型拉取、执行脱敏及插件 `dispose` 自动清理；
2. **补齐 `channels` 标准字段**：
   - 在 `ChannelDescriptor` / `ChannelRegistration.getStatus()` 增加可选 `receiveEnabled?: boolean`；
   - 在 `ChannelInboundMessage` 与 `ChannelRegistry.emitInbound()` 增加并透传可选标准字段 `isDefaultConversation?: boolean`；
3. **升级宿主 `web/src/styles/primitives.css`**：
   - 按 `docs/18` 第五节补齐标准原语：`.lm-tabs` / `.lm-tab`（底边框下划线导航）、`.lm-segmented`、`.lm-grid-2` / `.lm-grid-auto`、`.lm-banner`（含 `.is-ok` / `.is-info` / `.is-warn` / `.is-error`）、`.lm-prose`（暗/浅双主题高可读 Markdown 排版）、`.lm-workspace`（配合 `layout: "full"` 满高双栏容器）；
   - 如宿主工作台自有页面（插件管理 / 审批等）存在按钮当 Tab 或提示条不统一，一并收齐；
4. 补齐 `EngineRegistry` 与 `ChannelRegistry` 新增字段单元测试，跑通 `typecheck / lint / test / build`。

### Step 2：新增独立 `ai-engines` 插件（`Tsutomu-miku/loom-plugins/plugins/ai-engines`）
1. 创建 `plugins/ai-engines/`（`plugin.yaml`、`host.mjs`、`ui/entry.js`、`locales/en.json`），侧栏入口 `/p/ai-engines`（分组 `AI 协作`），暴露 `ai-engines.list` 与 `ai-engines.list_models` 标准 Actions；
2. 通过 `ctx.registerEngine()` 注册 **`codex`** 与 **`dsh`** 引擎：
   - **Codex**：复用 `codex app-server --listen stdio://` JSON-RPC 协议动态发现全部真实模型与推理强度（15 秒缓存 + 强制刷新）；执行时沿用隔离沙箱与 `-c mcp_servers.loom.*` 挂载，支持传入选定 `model` 与 `reasoningEffort`；
   - **DSH**：**绝不覆盖 `DSH_HOME`**，正常复用宿主机 `~/.dsh` 凭据与配置；通过只读 `dsh --profile headless --dump-config`（及 profile 辅助读取，绝不读取密钥文件）动态发现真实默认 `provider`（如 `deepseek-official`）与模型列表；执行时仅用临时 `--patch` 注入隔离 `mcp-loom` 与选定模型，结束后立即清理临时文件；
3. 实现简洁状态页：展示每个注册引擎的状态、CLI 版本、实时拉取到的模型列表与 `[刷新模型目录]` 按钮（使用统一 `.lm-*` 原语）。

### Step 3：修复 `channels` 微信默认入站、标准契约与页面骨架（`Tsutomu-miku/loom-plugins/plugins/channels`）
1. 微信 iLink 新建默认 `receive: true`，扫码确认与激活时自动确保 `receive: true` 并立即启动 `getupdates` 长轮询；
2. `getStatus()` 如实返回 `receiveEnabled: Boolean(account.receive)`；`emitInbound()` 如实携带标准字段 `isDefaultConversation: boolean`；**彻底移除私有 `channel-defaults` 服务**；
3. 增加快捷开关接口/按钮，让用户在渠道列表行内就能直接查看并一键切换「入站接收」开关，直观显示「正在监听入站 / 未开启入站」与最近收发时间；
4. 重构 `channels/ui` 页面骨架：顶部固定主标题「通信渠道」与副标题 → 标准 `.lm-tabs` 下划线 Tab（微信 / QQ / Webhook）→ 对应渠道列表与操作区，彻底消除悬浮无头按钮与跳变标题。

### Step 4：彻底重构 `loom-bot`（去硬编码 + 满高工作区 + 微信诊断 + Markdown）（`Tsutomu-miku/loom-plugins/plugins/loom-bot`）
1. **引擎与模型彻底依赖 `ctx.engines`**：
   - 删除硬编码的 `["codex", "dsh"]`、重复的 CLI 启动器与手写模型输入框；
   - 聊天顶栏与设置页均支持下拉选择「引擎 + 真实模型列表（含使用默认模型选项 + 刷新按钮）」，未装 `ai-engines` 时给出友好提示；
2. **渠道接管去平台硬编码 + 零黑盒诊断**：
   - 彻底删除 `["weixin", "qq"].includes(event.platform)` 硬编码与 `channel-defaults` 私有服务调用，改为完全基于微内核 `capabilities.receive` + `event.isDefaultConversation` 运作；
   - 勾选启用渠道时默认同时勾选允许已绑定私聊；若所选渠道 `receiveEnabled === false`，在行内明确警告并提供一键直达 `/p/channels` 按钮；
   - 取消空 `.catch(() => {})` 吞错：持久化并展示最近入站、最近被拒、最近回复成功/失败的可读诊断状态；当外部渠道入站执行失败时，向发送者回传脱敏的简明错误说明；
3. **动态透明能力清单 + 本地化 + Bug 修复**：
   - 删除硬编码的 4 个协作插件徽章，改为实时读取 Loom 目录展示所有已启用插件及其 Action 数量；
   - 默认会话标题与默认 `SOUL` 按当前中/英文环境友好初始化；
   - **修复前端 `record.content.split("\n").map(t)` 误翻译正文的 Bug**；
4. **满高优雅工作区（`layout: "full"`）**：
   - 使用 `.lm-workspace` + `.lm-tabs` 重建页面，对话页彻底铺满视口高度；
   - AI 回复采用安全轻量 Markdown 渲染器 + `.lm-prose` 排版（严格防 XSS，支持标题、加粗、列表、行内代码、围栏代码块）；
   - 底部一体化输入栏支持 `Enter` 发送、`Shift+Enter` 换行。

### Step 5：统一升级 `memory`、`notification-center` 及其他插件样式与去硬编码（`Tsutomu-miku/loom-plugins`）
1. **`memory`**：迁移到 `.lm-tabs` 下划线导航、宽屏 `.lm-grid-2` 并排编辑 `USER.md` / `MEMORY.md`、`.lm-banner` 状态条，**清除全部散落内联 `style="..."`**；
2. **`notification-center`**：迁移到 `.lm-tabs` + `.lm-segmented` + `.lm-banner`；动态兼容自定义通知 `category`；静默时段改为直观的**本地时区**配置（页面标明时区，向后兼容旧配置）；
3. **`docker-manager` / `subscriptions`**：检查并统一使用 `.lm-tabs` / `.lm-banner` 与规范间距，确保全站暗/浅双主题视觉一致；更新 `loom-plugins/README.md` 纳入 `ai-engines`。

### Step 6：自动化测试、合入 `main` 与 QNAP 实机全链路闭环验收（`http://192.168.31.82:3081/`）
1. 在 `loom` 与 `loom-plugins`（以及如有联动的 `dsh-task-board`）跑通全部 `typecheck / lint / test / build` 并合入 `main`；
2. 备份 QNAP 常驻工作台 `profile.yaml` 与 SQLite；升级工作台至最新 `loom`，安装 **`ai-engines`** 并更新 **`channels`**、**`loom-bot`**、**`memory`**、**`notification-center`** 等已装插件；
3. **QNAP 实机闭环验证（绝不动线上 `media`/`music`/`mihomo` 容器）**：
   - **清理与开启微信入站**：清理残留的未绑定「临时二维码验收」条目；确认用户已绑定的「微信」渠道开启 `receive: true` 且 `channels` 长轮询与 `loom-bot` 入站状态一致显示为活跃监听；通过受控端到端测试验证入站消息触发 Bot 回复与诊断记录更新（不向用户手机乱发垃圾消息，可按需用 mock/受控回路校验完整发信路径并验证真实微信账号 `receiveEnabled: true` 且 `getupdates` 轮询在线无报错）；
   - **双基座模型选择与真跑通**：在 `loom-bot` 实机拉出 Codex 与 DSH 真实模型下拉列表，**实测用 Codex 跑通一条回复，并实测用 DSH（读取本机 `~/.dsh` 凭据）真实跑通一条回复**！
   - **视觉美学门禁（Chromium 1440×900 & 1024×768，暗/浅双主题）**：核验无按钮充当 Tab、无 `channels` 悬浮按钮、`loom-bot` 满高无底部留白、Markdown 排版清晰、`memory` 双栏对称整齐；核对原有业务数据及 `media`/`music`/`mihomo` 容器 ID 与启动时间零变化；
4. 附 **5~6 张 Chromium 实机截图**（满高 `loom-bot` 对话页含引擎/模型下拉与 Markdown 回复、`loom-bot` 渠道与安全页含动态已接入能力与诊断、统一骨架的 `channels` 页含微信入站监听状态、`ai-engines` 模型目录页、双栏 `memory` 页、浅色主题抽检）及各仓库最新提交链接。
