# Loom

> **面向人类与 AI Agent 的插件化工作台**
> 通过统一的能力契约发现、执行和审计本地工具。NAS 运维和个人订阅是可独立启停的两个插件包。

---

## 为什么做 Loom

NAS 上往往同时存在三类不断增长的需求：
1. **运维与确定性工作流**：Docker 受控升级、AI 工具链（DSH / Codex / Multica）构建切换、各类定时巡检与维护任务，以及由 AI 探索跑通后沉淀下来的「零 Token 确定性脚本」。
2. **分散的小工具与重型单体替代**：像 MoviePilot 这类「全能大单体」功能过重、维护成本高；更理想的形态是按需拆分、逐块迭代独立小工具，彼此解耦、随时可换。
3. **AI Agent 可发现、可安全操作**：借鉴 Multica「统一托管 Agent」的思路，Loom 托管 NAS 上的一切能力（脚本、独立小服务、现有容器适配器）。无论使用 DSH、Codex 还是 Multica，Agent 都只需接入一个控制面入口，就能按规范发现能力、查看 Schema、在权限与审批约束下安全调用。

## M0 本地运行

需要 Node.js 24、pnpm 10 和 Git。在仓库根目录执行以下命令，以离线模拟模式启动控制面。

```bash
pnpm install --frozen-lockfile
pnpm build
export LOOM_ADMIN_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export DEV_AGENT_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export LOOM_AGENTS="$(node -p 'JSON.stringify([{name:"local", token:process.env.DEV_AGENT_TOKEN, tags:["docker"]}])')"
LOOM_MOCK=1 pnpm start
```

先安装需要的插件包。在另一个终端让 `LOOM_TOKEN` 使用刚生成的 Agent Token，再运行下列命令。

```bash
pnpm --silent nas-hub catalog --json
pnpm --silent nas-hub describe docker-manager.check_updates --json
pnpm --silent nas-hub run docker-manager.check_updates --input '{"stack":"media"}' --json
# 将上一步返回的 run_id 保存到 RUN_ID
pnpm --silent nas-hub runs get "$RUN_ID" --logs --json
```

控制面默认监听 `127.0.0.1:3080`，数据保存在 `data/`。MCP 客户端可将 `node /path/to/loom/control-plane/dist/cli.js mcp` 配为 stdio 服务，并在该进程设置 `LOOM_API_URL` 与 `LOOM_TOKEN`。MCP 与 CLI 共用 HTTP 鉴权、审批和运行记录。参见[配置与接口](control-plane/README.md)。

本地验证命令为 `pnpm typecheck`、`pnpm lint` 和 `pnpm test`。Web 控制台与 API 共用端口。打开该地址的根路径，使用管理员 Token 登录。

默认 Profile 从空工作台启动。登录后进入「插件管理 → 安装插件包」，分别选择本地独立 Git 仓库 `../hub-pack-nas` 或 `../hub-pack-subscriptions`。Git 快照写入 `data/installed-packs/`，来源与提交写入 `data/profile.yaml`。管理员可在同一页面更新、启停或卸载。现有 `tools/` 工作目录仍支持历史工具契约。

---

## 核心理念（3 条设计原则）

1. **只统一「能力契约」，不统一「内部实现」**  
   不管是 Shell/Python 脚本、独立 Docker 媒体小服务，还是给 `qBittorrent` / `Jellyfin` / `mihomo` 套的一层薄适配器，只要提供一份 `manifest.yaml` 声明其身份、健康检查、Actions（JSON Schema）与风险等级，就能被控制面统一托管。
2. **Human + Agent 双一等公民**  
   同一份 Action Schema 同时驱动两套入口：
   - **人类**：统一 Web 控制台自动渲染参数表单、实时日志、定时调度、审批队列，并为有状态小应用提供导航/嵌入入口；
   - **Agent**：控制面自动提供两级发现的 **MCP Server** 与 **CLI**，告别「让 Agent 盲猜端口和 SSH 翻文件」。
3. **独立于单一 Agent，严格隔离权限边界**  
   工作台可独立运行。Agent 通过受控 Action 和风险策略（`read` / `write` / `confirm`）操作业务；NAS 运行环境中的宿主机 `docker.sock` 保持在 Agent 容器外。

---

## 文档与规范导航

| 路径 | 内容 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 面向 Codex / AI 开发者的工程契约、边界约束、质量门禁与提交流程 |
| [`plans/codex-kickoff.md`](plans/codex-kickoff.md) | Codex M0 实施启动手册：推荐技术栈、编码顺序与验收标准 |
| [`plans/codex-microkernel-kickoff.md`](plans/codex-microkernel-kickoff.md) | Codex 微内核与双端插件本地交付手册（Pi 风格，含双 Pack 验证） |
| [`plans/codex-docker-manager-v2-kickoff.md`](plans/codex-docker-manager-v2-kickoff.md) | Codex「Docker 更新管理」插件极简版瘦身重构实施手册（Compose + 独立容器统一） |
| [`plans/codex-github-url-install-kickoff.md`](plans/codex-github-url-install-kickoff.md) | Codex 个人插件统一单仓与 DSH 风格 GitHub 源码直装实施手册 |
| [`plans/codex-loom-board-notifier-kickoff.md`](plans/codex-loom-board-notifier-kickoff.md) | Codex Loom 品牌升级、`dsh-task-board` 双宿主复用与统一通知插件实施手册 |
| [`plans/codex-ui-system-and-qr-fix-kickoff.md`](plans/codex-ui-system-and-qr-fix-kickoff.md) | Codex Loom UI 设计系统落地、全插件样式统一与微信二维码闭环修复手册 |
| [`plans/codex-channels-and-notification-center-kickoff.md`](plans/codex-channels-and-notification-center-kickoff.md) | Codex 通信渠道（Channels）与通知中心（Notification Center）解耦重构实施手册 |
| [`plans/codex-unified-center-and-multi-daemon-kickoff.md`](plans/codex-unified-center-and-multi-daemon-kickoff.md) | Codex 单中心多 Daemon 扁平化与 QNAP 主脑 + 腾讯云反向网关拓扑反转实施手册 |
| [`docs/01-vision-and-requirements.md`](docs/01-vision-and-requirements.md) | 完整需求梳理、能力分层、非目标边界与优先级矩阵 |
| [`docs/02-architecture.md`](docs/02-architecture.md) | 总体架构图、核心模块划分、技术栈决策（ADR）与数据流 |
| [`docs/03-capability-contract.md`](docs/03-capability-contract.md) | 「万物皆可托管」核心协议：Manifest、3 种工具形态、Action Schema、风险分级与生命周期 |
| [`docs/04-agent-discovery-and-mcp.md`](docs/04-agent-discovery-and-mcp.md) | Agent 发现与操作协议：两级发现、MCP/CLI 对等设计、干跑与审批流 |
| [`docs/05-core-services.md`](docs/05-core-services.md) | 底座内置公共服务：执行器与调度器、统一通知网关、轻量事件总线、审计与凭据 |
| [`docs/06-security-and-nas-ops.md`](docs/06-security-and-nas-ops.md) | QNAP NAS 现实约束与安全红线（代理防自锁、定制状态保护、备份与回滚） |
| [`docs/07-moviepilot-migration.md`](docs/07-moviepilot-migration.md) | 绞杀者模式（Strangler Fig）：用可组合媒体小工具渐进替代 MoviePilot 的路线图 |
| [`docs/08-roadmap-and-milestones.md`](docs/08-roadmap-and-milestones.md) | 分阶段里程碑（M0 → M4）与可量化验收用例 |
| [`docs/09-web-ui-design.md`](docs/09-web-ui-design.md) | Web 控制台视觉与交互设计方案（Multica / Orca 风格，含可交互参考原型） |
| [`docs/10-microkernel-and-plugin-system.md`](docs/10-microkernel-and-plugin-system.md) | Pi 风格微内核与「万物皆插件」架构规范（Plugin / Pack / Profile / UI Slots） |
| [`docs/11-docker-plugin-and-repo-split.md`](docs/11-docker-plugin-and-repo-split.md) | 独立插件仓库架构、外部包安装器与 Docker 更新管理一屏重设计 |
| [`docs/12-docker-manager-v2-architecture.md`](docs/12-docker-manager-v2-architecture.md) | 「Docker 更新管理」插件极简版架构：单一 Host Agent、Compose + 独立容器统一、代理拉取、永不删旧镜像与手动切回旧版 |
| [`docs/13-single-repo-and-github-url-install.md`](docs/13-single-repo-and-github-url-install.md) | 个人插件统一单仓（`nas-hub-plugins`）与 DSH 风格粘贴 GitHub 源码链接直装规范 |
| [`docs/14-loom-rebrand-task-board-and-notifier.md`](docs/14-loom-rebrand-task-board-and-notifier.md) | Loom 品牌升级、`dsh-task-board` 原仓双宿主适配与统一通知插件（OpenClaw 微信/QQ 协议）规范 |
| [`docs/15-ui-design-system-and-plugin-styling.md`](docs/15-ui-design-system-and-plugin-styling.md) | Loom UI 设计系统与插件样式规范（官方 Token、`.lm-*` 原语、Shadow DOM 隔离与视觉验收门禁） |
| [`docs/16-channels-and-notification-center.md`](docs/16-channels-and-notification-center.md) | 通信渠道双向契约（`channels`）与通知中心（`notification-center`）解耦架构规范 |
| [`docs/17-memory-channels-and-loom-bot.md`](docs/17-memory-channels-and-loom-bot.md) | 插件底层透明（受控 MCP 桥接）、独立长期记忆（`memory`）、统一渠道（`channels`）、`task-board` Actions 与 `loom-bot` 规范 |
| [`docs/18-ai-engines-wechat-and-ui-polish.md`](docs/18-ai-engines-wechat-and-ui-polish.md) | AI 执行引擎抽象（`engines` / `ai-engines`）、微信双向收发闭环、全面去硬编码与 UI 美学升级规范 |
| [`docs/19-nas-dashboard-and-summary-registry.md`](docs/19-nas-dashboard-and-summary-registry.md) | NAS 看板插件（`nas-dashboard`）与插件只读态势摘要注册表（`summaries`）规范 |
| [`docs/20-nas-dashboard-v2-pro-and-disks.md`](docs/20-nas-dashboard-v2-pro-and-disks.md) | NAS 看板 v2 专业重构规范（物理磁盘、RAID 阵列拓扑、逐盘实时 I/O、多段内存与交互式趋势图表） |
| [`docs/21-external-connectors-plugin.md`](docs/21-external-connectors-plugin.md) | 外部工具统一连接器插件（`connectors`：qBittorrent / Jellyfin / Mihomo / MoviePilot + 通用声明式 HTTP）规范 |
| [`docs/22-capability-transparency-and-connectors-v2.md`](docs/22-capability-transparency-and-connectors-v2.md) | 全平台能力透明化（宿主能力工作台 + `skills`）与连接器 v2 范式重构（受控全量只读透传 + 写白名单）规范 |
| [`docs/23-connectors-managed-writes.md`](docs/23-connectors-managed-writes.md) | 连接器受控通用写通道（`connectors.mutate`）、三档写权限与 MoviePilot/`PiAgentBridge` 写指南规范 |
| [`docs/24-multi-device-nodes-phase1.md`](docs/24-multi-device-nodes-phase1.md) | Loom 多设备节点底座（Phase 1：`NodeRegistry`、反向 WSS 隧道、`loom node`、跨节点路由与插件透明透传）规范 |
| [`docs/25-unified-center-and-multi-daemon.md`](docs/25-unified-center-and-multi-daemon.md) | Loom 单中心多 Daemon 架构统一与拓扑反转规范（Phase 2：QNAP 唯一主脑、受限加密反向隧道、统一单侧边栏、中心插件编排与跨设备 `engines`/`summaries` 打平） |
| [`specs/`](specs/) | 正式 JSON Schema（`manifest` / `action-invocation` / `event` / `plugin` / `pack` / `profile`）与示例清单 |

---

## 目录骨架

```text
nas-hub/
├── docs/           # 需求、架构、协议、安全、迁移与路线图文档
├── specs/          # 正式 JSON Schema 与典型工具 Manifest 示例
├── plans/          # 面向 Codex 的实施启动手册与阶段计划
├── control-plane/  # 控制面后端（注册中心、执行器、调度、通知、事件、MCP Server、CLI）
├── web/            # 统一 Web 控制台（目录、Schema 动态表单、日志、审批、应用聚合）
├── profiles/       # 实例默认装配
└── tools/          # 可选的旧版工具安装目录
```

---

## 演进路线概览

- **M0（骨架与契约验证）**：控制面核心骨架 + Manifest 校验 + 脚本执行器 + 实时日志 + CLI/MCP 两级发现 + 第一个只读工具（Docker 镜像更新检查）。
- **M1（安全闭环与日常可用）**：Web 控制台（动态表单/历史/审批）+ Cron 定时调度 + 统一通知网关 + AI 工具链受控升级流程。
- **M2（Agent 双向闭环）**：AI 生成新工具草稿 → 人工审阅与 `dry_run` → 一键纳管上线；DSH / Codex / Multica 接入统一 MCP。
- **M3（绞杀 MoviePilot 起步）**：现有服务适配器（`qBittorrent` / `Jellyfin`）+ 轻量事件联动 + 第 1~2 个独立媒体小工具上线替换。
- **M4（扩展生态）**：白名单受控 Docker 升级、有状态独立应用（如订阅/账单）导航与通知打通、持续按需拆分剩余能力。

QNAP 常驻安装参见 [QNAP 部署说明](deploy/qnap/README.md)。NAS 运维和订阅管理分别由 [NAS Pack](https://github.com/Tsutomu-miku/hub-pack-nas) 与 [Subscriptions Pack](https://github.com/Tsutomu-miku/hub-pack-subscriptions) 提供。
