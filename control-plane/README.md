# `control-plane/` — 控制面核心（待 Codex 实现）

本目录承载 `nas-hub` 的后端控制面、MCP Server 与 `nas-hub` CLI。

## 核心职责与模块边界

详见 [`docs/02-architecture.md`](../docs/02-architecture.md) 与 [`plans/codex-kickoff.md`](../plans/codex-kickoff.md)：

- `src/contracts/`：加载并编译 `../specs/*.schema.json`（Ajv Draft 2020-12）
- `src/registry/`：扫描 `../tools/`，校验 `manifest.yaml`，维护健康状态与 `catalog_list` / `describe_action`
- `src/policy/`：Token 鉴权（Human vs Agent）、`risk`（`read` / `write` / `confirm`）裁决与审批队列
- `src/runner/`：Script / HTTP 执行器、入参校验、互斥锁（`concurrency_key`）、超时强杀、日志脱敏与流式落盘
- `src/scheduler/`（M1）：持久化 Cron 调度器
- `src/notify/`（M1）：统一通知网关与路由/投递历史
- `src/events/`（M3）：轻量内部事件总线与防环路触发器
- `src/api/`：REST + SSE 接口
- `src/mcp/`：基于 `@modelcontextprotocol/sdk` 的两级发现 MCP Server
- `src/cli/`：与 MCP 严格对等的 `nas-hub` CLI（支持 `--json`）
- `src/db/`：SQLite（WAL 模式）与显式版本化 SQL 迁移

## 实施入口

请严格从 **M0** 开始实施，先跑通契约校验、Runner、Policy/Approval 与 MCP/CLI 测试，详见 [`docs/08-roadmap-and-milestones.md`](../docs/08-roadmap-and-milestones.md)。
