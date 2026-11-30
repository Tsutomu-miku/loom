# `web/` — Loom Web 控制台

Loom Web 控制台与 `control-plane` 共用同一 HTTP 端口，基于 **React 19 + TypeScript + Vite + Tailwind CSS v4 + Lucide** 构建。

## 核心视图

- **统一单侧边栏**：合并展示中心本机插件与所有在线远程 `loom node` 插件（远程插件带轻量设备角标），支持 `⌘K` / `Ctrl+K` 全局命令面板快速跳转。
- **插件管理（`/plugins`）**：支持切换目标设备（本机或任意在线 Daemon），粘贴 GitHub 链接即可预览、安装、更新、启停与卸载插件。
- **设备管理（`/nodes`）**：注册与配对远程设备、轮换节点 Token、查看实时在线状态与往返延迟。
- **能力工作台（`/capabilities`）**：按 JSON Schema 自动渲染参数表单、展示插件 Skills、支持干跑预演（`dry_run`）、审批队列（`/approvals`）、运行历史（`/runs`）与 SSE 实时日志抽屉。

## 本地开发与构建

```bash
# 生产构建（产物写入 web/dist，由 control-plane 自动托管）
pnpm build
pnpm start

# 前端热更新开发（默认将 /api 与 /health 代理至 http://127.0.0.1:3080，可用 LOOM_DEV_API_URL 覆盖）
pnpm --filter @nas-hub/web dev
```

登录地址默认为 `http://127.0.0.1:3080`，使用 `LOOM_ADMIN_TOKEN` 登录（Token 仅保存在浏览器当前会话存储中）。
