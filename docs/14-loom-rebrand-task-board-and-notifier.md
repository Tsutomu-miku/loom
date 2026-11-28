# 14. Loom 品牌升级、`dsh-task-board` 双宿主复用与统一通知插件规范

> **本轮三大目标（经用户确认）**：
> 1. **品牌与仓库更名（方案 C）**：主仓库 `nas-hub` → **`loom`**，个人插件单仓 `nas-hub-plugins` → **`loom-plugins`**，彻底摆脱“仅限 NAS”的命名束缚；
> 2. **任务看板双宿主复用**：直接在 `Tsutomu-miku/dsh-task-board` 原仓库做薄适配，实现**一套代码同时支持 DSH Web 与 Loom 工作台**（粘贴 GitHub 源码链接即可安装）；
> 3. **统一通知体系（内核服务契约 + 外部通知插件）**：在微内核定义极薄的 `notify` 服务契约与事件，在 `loom-plugins/plugins/notifier/` 中落地统一通信通知插件，优先调研复用 **OpenClaw 生态的微信（iLink / ClawBot）与 QQ（QQ Bot API）** 接入协议，并附带轻量 HTTP 兜底渠道。

---

## 一、品牌与仓库升级：`loom` + `loom-plugins`

### 1.1 仓库映射（零破坏、渐进兼容）

| 原名称 | 新名称 | 说明 |
| --- | --- | --- |
| `Tsutomu-miku/nas-hub` | **`Tsutomu-miku/loom`** | 核心微内核与 Web 工作台 |
| `Tsutomu-miku/nas-hub-plugins` | **`Tsutomu-miku/loom-plugins`** | 个人插件统一单仓（`docker-manager`、`nas-status`、`subscriptions`、`notifier` 等） |
| `hub-pack-nas` / `hub-pack-subscriptions` | 保持不动 / 归档留存 | 历史仓库不删除 |

### 1.2 兼容性红线（不折腾现有数据与插件）
1. **协议版本不动**：`hub-plugin/v1`、`hub-pack/v1`、`hub-profile/v1` 本身就不含 `nas`，保持原值确保所有插件零破坏兼容。
2. **环境变量双兼容**：控制面优先读取 `LOOM_*`（如 `LOOM_DATA_DIR`、`LOOM_ADMIN_TOKEN`、`LOOM_TOOL_CONFIG_FILE`、`LOOM_GITHUB_TOKEN_FILE`），缺失时自动回退读取既有 `NASHUB_*`，保证旧脚本无缝运行。
3. **品牌展示统一**：Web 控制台默认标题、登录页、CLI 帮助文案与 README 统一更新为 **Loom**（`Loom` / `Loom 工作台`）。
4. **常驻环境平滑更新**：更新 GitHub 仓库名后，同步更新 QNAP 常驻工作台 `profile.yaml` 中已安装插件的 `source` URL 指向 `https://github.com/Tsutomu-miku/loom-plugins.git`（GitHub 也会自动保留旧 URL 301 重定向，同步更新保证后续 `git fetch` 与 Deploy Key 干净一致）。

---

## 二、`Tsutomu-miku/dsh-task-board` 原仓双宿主适配（一套代码两处用）

### 2.1 架构切分：共享核心 + 双宿主薄适配

`dsh-task-board` 的领域模型（`server/domain/*`）、SQLite 存储（`server/storage/*`）、Codex CLI 执行器（`server/runners/codex/*`）与 React 前端（`AppShell`）已天然与 DSH 解耦。通过极薄的双宿主适配层，无需分叉两套代码：

```text
dsh-task-board/
├── package.json              # DSH 入口保持不变（"dsh": { ... }, "main": "./index.mjs"）
├── cordis.patch.yml          # DSH 声明保持不变
├── index.mjs                 # DSH 宿主薄适配（保持不变，复用抽出的路由处理逻辑）
├── plugin.yaml               # [新增] Loom 宿主插件声明（id: task-board）
├── hub-host.mjs              # [新增] Loom 宿主薄适配（注册路由、dataDir、执行器调度）
├── server/
│   ├── domain/               # [100% 共享] 卡片、队列、工作流、协作、附件
│   ├── storage/              # [100% 共享] SQLite 持久化
│   ├── http/
│   │   ├── handlers.mjs      # [重构抽出] 宿主无关 HTTP 业务逻辑
│   │   └── router.mjs        # DSH connection.fetch 绑定（薄封装）
│   └── runners/
│       ├── codex/            # [100% 共享] 本机 codex exec --json
│       ├── dsh/              # DSH 宿主机内 sessionController Runner
│       └── dsh-cli/          # [新增] Loom 宿主下基于本机 `dsh` CLI 子进程的 Runner
├── src/
│   ├── client.tsx            # DSH 前端入口（保持不变）
│   ├── hub-client.tsx        # [新增] Loom 前端 ESM 入口（mount(container, sdk)）
│   └── features/...          # [100% 共享] 完整任务看板 UI（AppShell）
└── dist/
    ├── styles.css            # [100% 共享] Tailwind 编译样式
    ├── client.js             # DSH CJS 模块产物（保持不变）
    └── hub-client.js         # [新增] Loom 标准 ESM 产物（内联 React，零外部运行依赖）
```

### 2.2 关键技术约束与避坑点
1. **声明与构建零冲突**：
   - DSH 认 `package.json` + `cordis.patch.yml` + `index.mjs` + `dist/client.js`；
   - Loom 认 `plugin.yaml` + `hub-host.mjs` + `dist/hub-client.js`；
   - 运行面板不导入 `server/mcp/main.mjs`（从而不依赖 `@modelcontextprotocol/sdk`），因此在 Loom 工作台粘贴 `https://github.com/Tsutomu-miku/dsh-task-board` 即可**免 `npm install` 直接安装热加载**！
2. **双执行器支持（Codex + DSH CLI）**：
   - **Codex 执行器**：100% 复用 `server/runners/codex/`（在 `debian-runtime` 内直接调用 `codex exec --json`）；
   - **DSH CLI 执行器**：在 Loom 宿主下无 DSH 内存 `ctx.sessionController`，新增 `server/runners/dsh-cli/`，通过子进程调用本机 `dsh headless`（或对应非交互 CLI 模式，Codex 需结合 `debian-runtime` 实装的 `dsh 0.2.2-rc.5` 参数验证），支持模型选择、工作目录与流式输出采集；
   - **前端宿主能力降级**：当运行在 Loom 宿主下时，`openSession` 设为可选（无原生会话时隐藏“打开原生会话”按钮，或按配置跳转 DSH Web URL）。
3. **Loom 微内核路由最小增强（`loom/control-plane/src/kernel/`）**：
   - 当前插件路由仅允许固定纯 JSON 返回与 512KB Body 限制，需对插件路由补齐 3 项通用基础设施能力（面向所有复杂插件受益）：
     1. **支持非 JSON / 二进制 / 流式响应（含 SSE `text/event-stream` 与 CSS/图片附件）**：允许 `PluginRouteDefinition.handler` 返回 `{ raw: Response | Readable | Buffer, contentType, headers?, status? }` 或标准 JSON；
     2. **支持合理的路由级请求体上限**：如允许路由声明 `maxBodyBytes`（上限封顶如 12MB），用于看板图片/文件附件上传；
     3. **放宽合法路径段匹配**：允许包含合法扩展名字符（如 `styles.css`、`attachment.png`，仍严格拦截 `..`、`/`、`\`、`%` 等路径穿越字符）与通配/多段路径。
4. **通知联动预留**：看板每轮任务结束/失败/需人工接管时，通过 `ctx.getService("notify")?.send(...)` 发出可选通知（未安装通知插件时静默跳过）。

---

## 三、统一通知架构：微内核服务契约 + 外部插件 `plugins/notifier/`

### 3.1 为什么不把微信/QQ 写死进微内核？
遵循 Pi / DSH「万物皆插件」理念，拆为两层：
1. **微内核层（极薄契约，零外部通道依赖）**：
   - 在 `control-plane/src/kernel/types.ts` 中固化标准的 `NotifyService` 接口约定（服务名 `"notify"`）：
     ```ts
     export interface NotifyMessage {
       title: string;
       body: string;
       level?: "info" | "warn" | "error";
       topic?: string;          // e.g. "docker.update", "task.done", "billing.due", "run.failed"
       channels?: string[];     // 可选指定渠道 ID；不传则按路由规则发送全部启用渠道
       dedupKey?: string;       // 可选防刷屏去重键
       url?: string;            // 可选跳转链接
     }
     export interface NotifyResult {
       ok: boolean;
       delivered: { channelId: string; type: string; ok: boolean; error?: string; latencyMs: number }[];
     }
     export interface NotifyService {
       send(message: NotifyMessage): Promise<NotifyResult>;
     }
     ```
   - 控制面在关键运行事件发生时向内核事件总线广播标准系统事件（如 `core.run.failed`、`core.approval.requested`），供通知插件按需订阅；
   - 任何插件通过 `await ctx.getService<NotifyService>("notify")?.send(...)` 发通知，体验上完全等同内置能力，未装通知插件时零报错、零副作用。
2. **插件层（`loom-plugins/plugins/notifier/`）**：
   - 作为标准独立插件托管在 `loom-plugins`，在 `apply(ctx)` 中调用 `ctx.provideService("notify", service)`；
   - 暴露标准 Actions：`notifier.send`（`write`）与 `notifier.test_channel`（`write`），让 **AI Agent（MCP/CLI）、其他插件、定时任务与人类页面** 共用同一通知入口。

### 3.2 微信 & QQ 接入方案（优先调研复用 OpenClaw 协议 + 轻量 HTTP 兜底）

要求 Codex 在编码前先**实测调研 OpenClaw 生态的微信与 QQ 官方通道实现**，确认协议细节与主动推送边界后直接复用实现，坚决不碰非官方个人微信外挂协议（防封号）：

| 渠道类型 | 适配器 ID | 协议来源与调研重点 | 适用场景 |
| --- | --- | --- | --- |
| **微信 · OpenClaw iLink（优先调研）** | `weixin-ilink` | 调研 `@tencent-weixin/openclaw-weixin`（腾讯官方 `ilinkai.weixin.qq.com` ClawBot 协议）：核实二维码登录流、token 持久化、长轮询/心跳及主动推送是否依赖 `context_token`（若需用户先给 Bot 发消息激活会话，则在插件 UI 中提供「扫码绑定 → 发送激活消息 → 测试推送」完整向导） | 个人微信直收消息，零公网 IP、官方安全 |
| **QQ · OpenClaw QQBot（优先调研）** | `qq-bot` | 调研 `@openclaw/qqbot`（腾讯官方 QQ Bot API）：核实 `AppID + AppSecret` 换取 `access_token`、WebSocket Gateway / 事件绑定拿到用户/群 `openid` 以及主动消息发送 API 与频率/条数限制，在 UI 清晰提示配置步骤 | 官方合规 QQ 机器人，无需自建小号容器 |
| **微信 · 轻量推送网关（兜底标配）** | `wechat-gateway` | 纯 HTTP 支持 **WxPusher / PushPlus / Server酱³**（填 `token` / `sendKey` 即发个人微信） | 零部署、无需扫码保活、家庭宽带开箱即用 |
| **微信 · 企业微信应用（兜底标配）** | `wecom-app` | 官方 `corpId` / `agentId` / `secret` + 可选自定义 `baseUrl`（适配固定 IP 反代） | 已有企业微信与固定出口 IP 时 |
| **QQ · OneBot v11（兜底标配）** | `qq-onebot` | 纯 HTTP 对接自建 **NapCatQQ / Lagrange**（`/send_private_msg`、`/send_group_msg` + `accessToken`） | 已有自建 QQ 容器、高频无限制通知 |
| **飞书 & 通用 Webhook** | `feishu-webhook` / `generic-webhook` | 飞书机器人 Webhook（支持可选签名密钥）与通用 JSON Webhook | 复用既有飞书习惯或对接 Apprise/Bark |

> **调研落地原则**：
> - 若 OpenClaw 的 `weixin-ilink` / `qq-bot` 协议可在 Node 24 环境下用轻量代码（无重型 OpenClaw Gateway 运行时依赖）干净复用，则直接作为一等渠道上线并在 UI 提供完整引导与测试按钮；
> - 若调研中发现官方协议对「纯单向主动推送」存在硬性前置条件（如必须先由用户在微信/QQ 发消息配对、或存在主动推送次数限制），**必须在文档与 UI 表单中如实说明前置条件和配额**，并保证其余轻量 HTTP 渠道 100% 随时可用！

### 3.3 `notifier` 插件能力与 L2 Web UI（中英文同步）
1. **渠道管理**：一屏增删改查多个通知渠道、启停开关、按 `topic` / `level` 配置路由、密钥类字段（`secret` / `token` / `sendKey` / `appSecret`）加密/脱敏存储绝不回显明文；支持微信 iLink 扫码二维码直接渲染在页面弹窗内。
2. **一键测试与防刷屏**：每个渠道行内提供 **`[发送测试消息]`** 按钮；支持全局**静默时段**（如 `00:00–08:00` 仅放行 `error`）与基于 `dedupKey` 的短时去重冷却（默认 5 分钟）。
3. **投递历史**：在插件隔离 KV / SQLite 中记录最近 100 条发送日志（时间、标题、来源 topic、渠道、成功/失败、耗时、脱敏错误详情）。
4. **首期内置联动**：
   - `notifier` 订阅核心 `core.run.failed`（可在插件设置里一键开关「任务失败自动通知」）；
   - `docker-manager` 与 `subscriptions` 可选在关键节点调用 `ctx.getService("notify")?.send(...)`（或通过 `notifier.send` 验证跨插件服务调用链路）。
