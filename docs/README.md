# Loom 设计文档与架构 RFC 索引

> 想快速了解当前主分支架构，请直接阅读根目录的 **[`ARCHITECTURE.md`](../ARCHITECTURE.md)** 与 **[`README.md`](../README.md)**。
>
> 本目录完整保留了 Loom 从早期概念（`nas-hub` M0）演进至「单中心多 Daemon 微内核工作台」的 25 篇设计规范（RFC），供贡献者查阅关键设计背景与演进脉络。

---

## 一、核心底座与能力契约

| 文档 | 说明 |
| --- | --- |
| [`01-vision-and-requirements.md`](01-vision-and-requirements.md) | 项目愿景、核心痛点、能力分层与非目标边界 |
| [`02-architecture.md`](02-architecture.md) | 早期控制面三层架构与基础技术决策记录（ADR-001 ~ ADR-005） |
| [`03-capability-contract.md`](03-capability-contract.md) | 「万物皆可托管」核心协议：Manifest、Action Schema、风险分级与生命周期 |
| [`04-agent-discovery-and-mcp.md`](04-agent-discovery-and-mcp.md) | AI Agent 两级发现协议、MCP / CLI 对等设计与干跑/审批闭环 |
| [`05-core-services.md`](05-core-services.md) | 底座内置公共服务：执行器、事件总线、通知网关、审计与凭据管理 |
| [`06-security-and-nas-ops.md`](06-security-and-nas-ops.md) | 自托管 NAS 运维安全红线（代理防自锁、容器隔离、备份与回滚） |
| [`07-moviepilot-migration.md`](07-moviepilot-migration.md) | 绞杀者模式（Strangler Fig）：渐进拆分重型媒体单体的参考路线 |
| [`08-roadmap-and-milestones.md`](08-roadmap-and-milestones.md) | 阶段演进里程碑（M0 → M4）与验收用例 |

## 二、微内核、插件生态与 UI 设计系统

| 文档 | 说明 |
| --- | --- |
| [`09-web-ui-design.md`](09-web-ui-design.md) | Web 控制台视觉语言与交互规范（含 [`prototypes/web-console-prototype.html`](prototypes/web-console-prototype.html)） |
| [`10-microkernel-and-plugin-system.md`](10-microkernel-and-plugin-system.md) | 微内核与「万物皆插件」规范（Plugin / Pack / Profile / UI Slots） |
| [`11-docker-plugin-and-repo-split.md`](11-docker-plugin-and-repo-split.md) | 独立插件仓库拆分与外部插件包安装机制 |
| [`12-docker-manager-v2-architecture.md`](12-docker-manager-v2-architecture.md) | `docker-manager` 极简受控代理架构（Compose + 独立容器统一升级与安全回滚） |
| [`13-single-repo-and-github-url-install.md`](13-single-repo-and-github-url-install.md) | 统一插件单仓与粘贴 GitHub 源码链接直装规范 |
| [`14-loom-rebrand-task-board-and-notifier.md`](14-loom-rebrand-task-board-and-notifier.md) | Loom 品牌升级、`dsh-task-board` 双宿主复用与统一通知体系 |
| [`15-ui-design-system-and-plugin-styling.md`](15-ui-design-system-and-plugin-styling.md) | Loom UI 设计系统（官方 Token、`.lm-*` 原语与 Shadow DOM 全画布隔离） |

## 三、核心生态总线（渠道、记忆、引擎、看板与连接器）

| 文档 | 说明 |
| --- | --- |
| [`16-channels-and-notification-center.md`](16-channels-and-notification-center.md) | 通信渠道双向契约（`channels`）与通知中心（`notification-center`）解耦设计 |
| [`17-memory-channels-and-loom-bot.md`](17-memory-channels-and-loom-bot.md) | 受控 MCP 桥接、长期记忆（`memory`）、统一渠道与 `loom-bot` |
| [`18-ai-engines-wechat-and-ui-polish.md`](18-ai-engines-wechat-and-ui-polish.md) | AI 执行引擎注册表（`engines` / `ai-engines`）、微信双向收发闭环与去硬编码 |
| [`19-nas-dashboard-and-summary-registry.md`](19-nas-dashboard-and-summary-registry.md) | 主机看板插件（`nas-dashboard`）与插件只读态势摘要注册表（`summaries`） |
| [`20-nas-dashboard-v2-pro-and-disks.md`](20-nas-dashboard-v2-pro-and-disks.md) | 主机看板 v2（物理磁盘、RAID 拓扑、逐盘 I/O 与交互式趋势图表） |
| [`21-external-connectors-plugin.md`](21-external-connectors-plugin.md) | 外部服务统一连接器（`connectors`：qBittorrent / Jellyfin / Mihomo / MoviePilot / 通用 HTTP） |
| [`22-capability-transparency-and-connectors-v2.md`](22-capability-transparency-and-connectors-v2.md) | 全平台能力透明化（宿主能力工作台 + `skills`）与连接器受控只读透传 |
| [`23-connectors-managed-writes.md`](23-connectors-managed-writes.md) | 连接器受控通用写通道（`connectors.mutate`）与三档写权限策略 |

## 四、单中心多设备架构（Multi-Daemon）

| 文档 | 说明 |
| --- | --- |
| [`24-multi-device-nodes-phase1.md`](24-multi-device-nodes-phase1.md) | 多设备底座 Phase 1：`NodeRegistry`、出站 WSS 隧道、`loom node` 与跨节点透明透传 |
| [`25-unified-center-and-multi-daemon.md`](25-unified-center-and-multi-daemon.md) | 多设备 Phase 2：单中心主脑、受限加密反向隧道、统一单侧边栏、中心插件编排与 `engines`/`summaries` 跨设备打平 |

---

> 历史阶段实施清单归档于 [`plans/`](../plans/) 目录；正式 JSON Schema 位于 [`specs/`](../specs/) 目录。
