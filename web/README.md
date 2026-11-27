# `web/` — 统一 Web 控制台（M1 实现）

本目录承载面向人类的统一 Web 管理面板（推荐 Vite + React + TypeScript + Tailwind CSS）。

## 核心设计原则（ADR-003）

- **零手写工具页面**：L2 脚本与工作流工具的运行表单完全由 `action.input_schema`（JSON Schema）动态渲染。
- **独立小应用聚合**：L3 有状态小应用（如拆分后的媒体小工具、个人账单/订阅）保持独立服务，仅通过 `manifest.ui` 在本面板中以导航卡片或可选嵌入方式聚合。
- **透明的 Agent 协作**：人类可在「审批队列」和「运行历史」清晰看到每一次由 `agent:dsh` / `agent:codex` / `agent:multica` 发起的调用、参数、理由与实时日志。

## 核心页面清单（M1 目标）

1. **登录页**：单管理员密码认证。
2. **工具目录（Catalog）**：按 `kind` / `tags` / 状态筛选，展示健康状态、Actions 列表与独立 UI 快捷跳转。
3. **动作执行页（Action Runner）**：自动生成参数表单、`dry_run` 开关、`confirm` 二次确认弹窗、实时 SSE 日志与结构化结果展示。
4. **审批队列（Approvals）**：审阅 Agent 发起的 `pending_approval` 运行单，一键 Approve / Reject。
5. **运行历史（Runs）**：按工具、状态、触发来源（human / agent / schedule / event）筛选与日志回看。
6. **定时任务（Schedules）**：Cron 规则增删改、启停与立即触发。
7. **通知管理（Notifications）**：渠道配置、路由规则、测试发送与投递历史。
8. **草稿审阅（Drafts，M2）**：审阅 AI 生成的新工具草稿、校验报告与一键启用。
