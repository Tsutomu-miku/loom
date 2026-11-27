# `web/` — 统一 Web 控制台（Multica / Orca 风格工作台）

本目录承载面向人类的统一 Web 管理面板（Vite + React + TypeScript + Tailwind CSS v4 + `lucide-react`）。

> **完整视觉与交互规范请见 [`docs/09-web-ui-design.md`](../docs/09-web-ui-design.md)**，可交互静态参考原型位于 [`docs/prototypes/web-console-prototype.html`](../docs/prototypes/web-console-prototype.html)。

## 核心设计原则

- **Multica / Orca 工作台美学**：纯中性 Obsidian / Zinc 暗色（默认）与 Porcelain 浅色双主题、`1px` 细线分隔、高密度桌面三栏布局（左导航 + 主工作区 + 右检查器 + 底部终端式 SSE 日志抽屉）、`⌘K` 全局命令面板。
- **零手写工具页面（ADR-003）**：L2 脚本与工作流工具的运行表单完全由 `action.input_schema`（JSON Schema）动态渲染；包含 `items[]` 的结构化输出自动以高密度数据表呈现并支持切换原始 JSON。
- **同源托管**：构建产物输出至 `web/dist/`，由 `control-plane` 直接在 `/` 提供 SPA 访问，单端口即开即用。
- **透明的 Agent 协作**：人类可在「审批队列」和「运行历史」清晰看到每一次由 `human` / `agent:dsh` / `agent:codex` / `agent:multica` 发起的调用、参数、理由与实时 SSE 日志。

## 核心视图清单

1. **认证卡片（AuthGate）**：单管理员 Bearer Token 登录（存储于 `sessionStorage`）。
2. **能力目录与执行工作台（Capabilities）**：按 `kind` / `tags` / 状态筛选，动态表单、`dry_run` 开关、`confirm` 二次确认、结构化结果表与底部实时 SSE 日志抽屉。
3. **运行历史（Runs）**：按工具、状态、触发来源筛选，点击即在右侧检查器与底部抽屉回放结果和日志。
4. **审批队列（Approvals）**：Multica Inbox 风格双栏审阅 Agent 发起的 `pending_approval` 请求，一键 Approve / Reject。
5. **命令面板（`⌘K`）**：全局快速跳转视图、搜索工具与触发常用操作。
6. **定时任务 / 通知管理 / 草稿审阅**：随 M1 / M2 控制面后端能力落地逐步激活。
