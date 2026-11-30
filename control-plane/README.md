# `control-plane/` — Loom 控制面核心

本目录承载 **Loom** 的后端控制面、微内核插件宿主、多设备 `NodeRegistry` / `loom node` 守护进程、stdio MCP Server 与 CLI。

控制面环境变量优先读取 `LOOM_*`，同时向后兼容 `NASHUB_*`。完整架构设计请参阅 [`ARCHITECTURE.md`](../ARCHITECTURE.md)。

## 核心模块

- `src/api.ts` / `src/hub.ts`：Fastify HTTP/SSE 服务、Bearer 鉴权、目录聚合、执行调度、审批流与临时 MCP Bridge
- `src/contracts.ts` / `src/registry.ts` / `src/runner.ts`：JSON Schema（Ajv Draft 2020-12）校验、能力注册表、子进程与 Host Action 执行器、`concurrency_key` 互斥与 NDJSON 日志流
- `src/store.ts` / `src/secrets.ts`：SQLite（WAL 模式）存储、版本化迁移、`AES-256-GCM` 插件加密 KV 与凭据脱敏器
- `src/kernel/`：微内核与六大总线（`actions`、`routes / ui slots`、`kv`、`events`、`engines`、`channels`、`summaries`）以及 GitHub URL 源码解析与插件安装器
- `src/nodes/`：单中心多 Daemon 反向 WSS 隧道、节点管理、远程插件编排与跨设备 `actions` / `http` / `engines` / `summaries` 透明路由
- `src/mcp.ts` / `src/cli.ts`：基于 `@modelcontextprotocol/sdk` 的两级发现 MCP Server 与对等 CLI

## 运行配置（环境变量）

| 环境变量 | 用途 |
| --- | --- |
| `LOOM_ADMIN_TOKEN` | 管理员 Token，建议使用随机值（至少 24 个可打印非空格 ASCII 字符）。 |
| `LOOM_AGENTS` | Agent 凭据 JSON 数组，每项含 `name`、`token`，可选 `tools`、`tags` 白名单与 `allow_write`。 |
| `LOOM_HOST` / `LOOM_PORT` | HTTP 监听地址和端口，默认 `127.0.0.1:3080`。 |
| `LOOM_DATA_DIR` | 持久化数据目录（SQLite、加密密钥、运行日志、已装插件与 `profile.yaml`），默认 `data/`。 |
| `LOOM_TOOLS_DIR` | 静态脚本工具目录，默认 `tools/`。 |
| `LOOM_PROFILE_FILE` | 可选的本地 Profile 路径；相对插件包路径以 Profile 所在目录为基准。 |
| `LOOM_TOOL_CONFIG_FILE` | 私有工具配置 JSON 文件路径，按工具 ID 配置并在执行前按 `config_schema` 校验。 |
| `LOOM_NODE_NAME` | 本机中心节点在多设备视图中的显示名称（默认取 `os.hostname()`）。 |
| `LOOM_MOCK` | 设为 `1` 时启用离线模拟模式，用于本地冒烟测试与 CI。 |
| `LOOM_API_URL` / `LOOM_TOKEN` | CLI 与 MCP 连接控制面的地址与调用者 Token。 |
| `LOOM_HUB_URL` / `LOOM_NODE_TOKEN` / `LOOM_NODE_TOKEN_FILE` | `loom node` 守护进程连接中心的地址与节点令牌配置。 |

## 核心 HTTP & WebSocket 接口

除 `GET /health` 与签名 Webhook 外，均需通过 `Authorization: Bearer <token>` 鉴权。

| 方法和路径 | 用途 |
| --- | --- |
| `GET /api/v1/catalog` | 聚合查询本机与在线远程设备的能力目录（支持 `node_id`、`tag`、`kind`、`keyword`、`enabled`）。 |
| `GET /api/v1/actions/:fqn` | 查询指定 Action 的完整 Schema 契约与 Skills 指南（支持 `?node_id=`）。 |
| `POST /api/v1/actions/:fqn/invoke` | 提交执行请求（支持 `input`、`dry_run`、`confirmed`、`node_id`），返回 `202` 与运行记录。 |
| `GET /api/v1/runs` / `GET /api/v1/runs/:run_id` | 查询运行历史与单次运行详情（`logs=true` 附带分页日志）。 |
| `GET /api/v1/runs/:run_id/logs` | SSE 实时日志流，支持 `Last-Event-ID` 或 `from` 断点续读。 |
| `POST /api/v1/approvals/:run_id/approve` 或 `/reject` | 管理员审批或拒绝 `confirm` 级待执行请求。 |
| `GET /api/v1/ui/manifest` / `GET /api/v1/nodes/manifests` | 获取本机及所有在线远程节点的 UI Manifest 与短期模块 Cookie。 |
| `GET/POST/DELETE /api/v1/packs*`、`/api/v1/plugins*`、`/api/v1/sources/*` | 管理本机插件包、独立插件及 GitHub 源码检查/安装/更新/启停/卸载。 |
| `GET/POST/PATCH/DELETE /api/v1/nodes*` | 节点注册、Token 轮换、在线状态查询、远程插件管理及 `/api/v1/nodes/:nodeId/p/:pluginId/*` 透传代理。 |
| `WS /api/v1/nodes/connect` | 远程 `loom node` 守护进程出站反向 WebSocket 隧道入口。 |
| `/api/v1/p/:pluginId/*` | 本机插件注册的 HTTP 路由与 ESM 静态界面资源。 |

## 持久化与安全提示

- 每个数据目录同一时间仅允许一个控制面实例持有 SQLite 文件锁（`data/db/instance.sqlite`）。
- 备份时请一并妥善保存 `data/db/runs.sqlite`、`data/db/run-key` 与 `data/profile.yaml`，并限制备份文件权限。
- 携带 `X-Forwarded-For` / `Forwarded` 的反向代理请求无法使用仅限本机回环 MCP 进程的临时 `loom_mcp_*` Token。
