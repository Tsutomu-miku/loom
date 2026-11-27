# 05. 控制面内置公共服务

为了让每一个新接入的小工具（运维脚本、媒体小工具、账单服务）都不再重复造轮子，控制面内置 4 个极简、正交的公共服务。

---

## 1. 执行器与定时调度（Runner & Scheduler）

### 执行器（Runner）
- **参数校验**：执行前用 Ajv 严格校验 `input` 是否符合 Action 的 `input_schema`，自动补全 `default` 值，失败直接拒绝（不拉起子进程）。
- **并发互斥锁（`concurrency_key`）**：
  - 支持简单模板插值（如 `docker:{{input.service}}`、`ai-toolchain:global`）；
  - 同一锁键下已有 `running` 任务时，按策略排队（`queue`）或拒绝（`reject`，适合定时巡检防堆叠）。
- **超时与优雅中止**：
  - 超过 `timeout_seconds` 先发 `SIGTERM`（宽限 5~10 秒），仍未退出再发 `SIGKILL`，标记状态 `timed_out`；
  - 控制面重启时，将残留的 `running` 记录标记为 `failed`（附原因 `control_plane_restarted`），避免僵尸锁。
- **日志采集与脱敏**：
  - 按行采集 stdout/stderr 写入 `data/logs/<run_id>.ndjson`（带时间戳与流类型）；
  - 写入前经过统一脱敏管道（替换已知 secret 配置值与常见 Bearer/API Key 模式）；
  - 通过 SSE 向 Web 控制台实时推送日志。

### 定时调度（Scheduler）
- 持久化存于 SQLite `schedules` 表：`id`、`tool_id`、`action_id`、`cron_expr`、`timezone`（默认 `Asia/Shanghai`）、`input_json`、`enabled`、`misfire_policy`（`skip` | `run_once`）、`last_run_at`、`next_run_at`。
- 允许同一个 Action 既有手动入口，也可挂载多条不同参数的 Cron 规则（例如：每天检查一次 Docker 更新；每周执行一次媒体库健康扫描）。
- 默认只在已启用的工具上运行；禁用工具时自动跳过其定时任务，重新启用后恢复。

---

## 2. 统一通知网关（Notification Gateway）

通知管理不是某个普通工具，而是**底座内置服务**，同时以内置动作 `core.notify.send` 暴露给所有脚本、小服务与 Agent。

### 核心能力
1. **多渠道配置（Channels）**：
   - 支持 Webhook（通用 JSON）、飞书（Feishu）、Telegram、邮件等；
   - **推荐实现策略**：首版内置最常用的 2~3 个轻量直连适配器（飞书 Webhook / 通用 Webhook / Telegram），同时支持挂载 **Apprise** 作为可选上游网关（一条配置即可解锁数十种通知渠道，避免维护碎片化的第三方 SDK）。
2. **事件路由（Routes）**：
   - 按 `topic`（如 `ops.upgrade`、`ops.approval`、`media.imported`、`billing.renewal`）和 `severity`（`info` | `warn` | `error`）路由到一个或多个渠道；
   - 支持**静默时段**（如夜间 00:00–08:00 仅放行 `error` 与 `ops.approval`）与**短时去重（dedup_key + cooldown）**，防止定时任务连续失败轰炸消息。
3. **测试发送与投递历史**：
   - 每个渠道在 Web 面板提供「发送测试消息」按钮；
   - 持久化最近投递记录（状态、渠道、耗时、脱敏错误摘要），失败支持有限次数指数退避重试（如 3 次）。
4. **极简调用方式**：
   - 脚本工具内：`curl -sS -X POST "$NASHUB_API_URL/api/v1/notify" -H "Authorization: Bearer $NASHUB_RUN_TOKEN" -d '{...}'` 或直接调用 `nas-hub notify`；
   - 控制面自动通知：任务失败、审批待确认、定时任务超时可自动按路由推送。

---

## 3. 轻量事件总线（Lightweight Event Bus）

为了支撑「拆分后的媒体小工具之间低耦合协作」（例如：下载完成 → 自动刮削整理 → 刷新 Jellyfin → 发通知），控制面内置极简事件触发器：

- **事件来源**：
  1. 控制面自动产生：`run.succeeded`、`run.failed`、`approval.requested`；
  2. 工具主动产生：Action 执行结果 JSON 中的 `events[]` 数组，或独立服务向 `POST /api/v1/events` 推送（格式符合 `specs/event.schema.json`）。
- **事件路由规则（`event_rules` 表）**：
  - 匹配 `event.type`（支持前缀通配，如 `media.*`）与可选过滤条件；
  - 映射 payload 字段到目标 `tool.action` 的 `input`，触发下游 Run；
  - **防环路护栏**：每个事件携带 `correlation_id` 与 `depth`（默认最大深度 5），超限拒绝触发并记录告警。
- **幂等去重**：支持 `event.idempotency_key`，防止同一视频文件下载完成被重复整理多次。

---

## 4. 鉴权、密钥与审计（Auth, Secrets & Audit）

- **单用户管理鉴权**：Web 控制台支持本地管理员密码登录（Argon2/scrypt 哈希，HttpOnly Cookie Session）；支持通过环境变量初始化首次密码。
- **Scoped API Token**：CLI 与 MCP 使用独立的 Bearer Token，明确区分 `human_admin` 与 `agent:<name>`；Token 原文仅在创建时展示一次，数据库只存哈希。
- **配置与密钥管理**：工具 `config_schema` 中标记 `x-secret: true` 的字段，在控制面加密落盘（基于宿主机挂载的主密钥 `NASHUB_MASTER_KEY`），界面仅展示掩码，运行时通过环境变量注入，绝不回显。
- **全链路审计**：每一次调用（无论来自 Web、CLI、MCP、Cron 还是 Event）都在 `runs` 表留下不可篡改的记录：`actor`、`trigger`、`tool_id`、`action_id`、`dry_run`、`risk`、`approved_by`、`started_at`、`finished_at`、`status`、`summary`。
