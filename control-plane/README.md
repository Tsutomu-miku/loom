# `control-plane/` — 控制面核心

控制面会优先使用 `LOOM_*`，同时兼容旧的 `NASHUB_*` 环境变量。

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

## M0 运行与配置

默认使用 Linux 子进程、SQLite WAL 和本地 NDJSON 日志。每个数据目录由一个控制面实例占用。使用最小权限的 OS 用户运行服务，保持工具目录由管理员维护。脚本在该用户权限下运行，安装或更新工具前先审阅执行命令、辅助脚本和干跑逻辑。

| 环境变量 | 用途 |
| --- | --- |
| `LOOM_ADMIN_TOKEN` | 管理员 Token。使用随机值，至少 24 个可打印非空格 ASCII 字符。 |
| `LOOM_AGENTS` | Agent 凭据 JSON 数组，每项含 `name` 和 `token`，可选 `tools`、`tags` 白名单及 `allow_write`。两个白名单同时配置时取交集。 |
| `LOOM_HOST` / `LOOM_PORT` | HTTP 监听地址和端口，默认 `127.0.0.1:3080`。 |
| `LOOM_TOOLS_DIR` | 工具目录，默认仓库下的 `tools/`。 |
| `LOOM_DATA_DIR` | 数据目录，默认仓库下的 `data/`。 |
| `LOOM_PROFILE_FILE` | 可选的本地 Profile 路径。相对插件包路径以 Profile 所在目录为基准。 |
| `LOOM_TOOL_CONFIG_FILE` | 由管理员维护的私有 JSON 文件路径，按工具 ID 配置，执行前按 `config_schema` 校验。 |
| `LOOM_MOCK` | 设为 `1` 时传给工具，用于离线冒烟和 CI。 |
| `LOOM_API_URL` / `LOOM_TOKEN` | CLI 与 MCP 连接的 HTTP 地址与调用者 Token。 |

生产运行时由容器或服务管理器终止控制面及其所有子进程后再重启。
服务从启动配置同步 Token 哈希，更新配置后重启即可轮换或撤销。新工具放在 `tools/<tool-id>/`，由管理员运行 `nas-hub reload` 加载。外部接入时通过私有网络和带 TLS 的反向代理传递 Bearer Token。

`confirm` 的正式调用会持久化为 `pending_approval`，管理员使用 `nas-hub runs list --status pending_approval` 查看队列，并用 `nas-hub approve <run_id>` 或 `nas-hub reject <run_id>` 裁决。同一动作可按清单声明启用 `dry_run`；执行器把标志交给已审阅的脚本。审批记录绑定工具目录内容和工具配置。重启后保留待审批单，已在执行或排队的任务记为失败，供管理员核对后重新提交。备份时同时保留 SQLite 和 `data/db/run-key`，并限制备份访问权限。

### HTTP 接口

除 `GET /health` 外均使用 `Authorization: Bearer <token>`。

| 方法和路径 | 用途 |
| --- | --- |
| `GET /api/v1/catalog` | 查询摘要，参数为 `tag`、`kind`、`keyword`、`enabled`。 |
| `GET /api/v1/actions/:fqn` | 返回动作契约。 |
| `POST /api/v1/actions/:fqn/invoke` | 提交 `input`、`dry_run`、`reason`，返回 HTTP 202 和运行单。 |
| `GET /api/v1/runs` | 查询可见记录，支持 `tool`、`action`、`status`、`limit`、`offset`。 |
| `GET /api/v1/runs/:run_id` | 查询单次运行，`logs=true` 时包含日志尾部或请求的页。 |
| `GET /api/v1/runs/:run_id/logs` | SSE 日志。以 `Last-Event-ID` 或 `from` 续读，终态发出 `status` 事件。 |
| `POST /api/v1/drafts/validate` | 校验请求体中 `manifest` 字段包含的 YAML 文本。 |
| `POST /api/v1/approvals/:run_id/approve` 或 `/reject` | 管理员审批。 |
| `POST /api/v1/catalog/reload` | 管理员重新扫描本地清单。 |
| `GET /api/v1/ui/manifest` | 读取 Profile 和活跃 UI Slot。 |
| `GET /api/v1/packs`、`GET /api/v1/plugins` | 查看启停状态和加载错误。 |
| `POST /api/v1/packs/:id/toggle`、`POST /api/v1/plugins/:id/toggle` | 管理员提交 `{ "enabled": true }` 或 `false`。 |
| `POST /api/v1/plugins/reload` | 管理员重新加载 Profile。 |
| `/api/v1/p/:pluginId/*` | 派发插件路由，默认要求管理员。浏览器用短期 Cookie 加载该插件声明的 UI 资产。 |

M0 支持 `command` 动作执行、脚本环境变量以及 stdio MCP。配置以私有运维文件形式提供，任务回调令牌随通知和事件接入实现。

微内核同时运行进程内的 `host` 动作，继续复用目录、风控、队列、日志与运行记录。仅装配由管理员信任的本地代码。Host 插件与控制面共享 Node 进程，超时依靠插件响应 `AbortSignal`；L2 UI 模块与工作台同源。安装和卸载时应在代码中配对注册与清理。

Pack 和插件启停会原子写入显式 Profile 或 `data/profile.yaml`。切换期间若仍有运行或插件请求，服务返回 HTTP 409，待其完成后可重试。SQLite 存储插件隔离的加密 KV，备份时保留现有 `data/db/run-key` 及 Profile。
