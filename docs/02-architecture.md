# 02. 系统架构与技术决策（Architecture & ADRs）

## 1. 总体分层架构

`nas-hub` 采用清晰的 **三层解耦架构**：**客户端层（Human + Agents）** → **控制面层（Control Plane）** → **托管能力层（Tools / Services / Adapters）**。

```mermaid
flowchart TB
  subgraph Clients["客户端层 (Consumers)"]
    WebUI["Web 控制台 (人类)"]
    CLI["nas-hub CLI (人类 / 宿主机脚本)"]
    DSH["DSH / Codex / Multica (AI Agents)"]
  end

  subgraph CP["nas-hub Control Plane (独立常驻进程/容器)"]
    API["HTTP API & Auth"]
    MCP["MCP Server (两级发现 + 调用)"]
    REG["Capability Registry\n(目录扫描 + Schema 校验 + 健康状态)"]
    POL["Policy & Approval Engine\n(read / write / confirm)"]
    RUN["Action Runner & Lock\n(script / http / container 代理执行)"]
    SCHED["Cron Scheduler & Event Bus"]
    NOTIF["Notification Gateway\n(路由 / 重试 / 历史 / 可对接 Apprise)"]
    DB[("SQLite (WAL)\nRuns / Logs / Schedules / Approvals / Events")]
  end

  subgraph Hosted["托管能力层 (语言无关，按契约注册)"]
    T_SCRIPT["Script / Workflow Tools\n(Shell / Python / Node, 目录即工具)"]
    T_SVC["Hosted Micro-Services\n(独立媒体小工具 / 订阅管理等)"]
    T_ADP["Existing NAS Adapters\n(qBittorrent / Jellyfin / mihomo / MoviePilot)"]
    HOST_EXEC["受控宿主机/Docker 执行代理\n(白名单动作，仅控制面可达)"]
  end

  WebUI --> API
  CLI --> API
  DSH -->|"MCP (HTTP/stdio)"| MCP
  MCP --> REG
  MCP --> POL
  API --> REG
  API --> POL
  POL --> RUN
  SCHED --> RUN
  RUN --> T_SCRIPT
  RUN --> T_SVC
  RUN --> T_ADP
  RUN --> HOST_EXEC
  RUN --> NOTIF
  RUN --> DB
  SCHED --> DB
  NOTIF --> DB
```

---

## 2. 控制面核心子模块职责

| 模块 | 目录建议 | 职责边界 |
| --- | --- | --- |
| **Registry（注册中心）** | `control-plane/src/registry/` | 扫描 `tools/` 目录与外部注册配置，使用 `specs/manifest.schema.json` 校验，维护内存索引 + 健康探针，支持热重载（reload）。 |
| **Policy & Approval（策略与审批）** | `control-plane/src/policy/` | 按调用方身份（human vs agent）与 Action `risk` 等级裁决：`allow` / `require_approval` / `deny`；管理待审批队列与过期机制。 |
| **Runner（执行器）** | `control-plane/src/runner/` | 校验入参 JSON Schema；按 `concurrency_key` 加互斥锁；按工具运行模式（`script` 子进程 / `http` 调用）执行；流式采集 stdout/stderr 并落盘；解析结构化结果与触发事件。 |
| **Scheduler（调度器）** | `control-plane/src/scheduler/` | 管理持久化 Cron 任务（关联某个 `tool.action` + 固定入参），支持启停、手动立即触发、超时与重启后状态恢复。 |
| **Event Bus（轻量事件总线）** | `control-plane/src/events/` | 接收 Run 完成事件或工具发出的自定义事件，按声明规则匹配并触发下游 Action（含防环路深度限制）。 |
| **Notification Gateway（通知网关）** | `control-plane/src/notify/` | 渠道配置、路由规则（按 topic/severity）、节流/去重、测试发送与投递记录；自身也作为一个内置核心能力暴露 `core.notify.send`。 |
| **MCP Server（Agent 入口）** | `control-plane/src/mcp/` | 基于 `@modelcontextprotocol/sdk` 暴露统一工具发现、Schema 查询、受控调用与运行结果查询。 |
| **HTTP API & SSE** | `control-plane/src/api/` | 供 Web 控制台与 CLI 使用的 REST + SSE（实时日志流）接口，统一鉴权与脱敏。 |
| **Storage（持久化）** | `control-plane/src/db/` | SQLite（WAL 模式）+ 显式版本化 SQL 迁移；大段运行日志可存文件并由 SQLite 记录索引路径，避免 DB 膨胀。 |

---

## 3. 典型数据流

### 3.1 Agent 发现并调用高危 Action（含审批闭环）

```mermaid
sequenceDiagram
  participant Agent as AI Agent (DSH / Codex)
  participant MCP as nas-hub MCP Server
  participant Pol as Policy & Approval
  participant Notif as Notification Gateway
  participant Human as 人类 (Web 面板)
  participant Runner as Action Runner

  Agent->>MCP: catalog_search("ai toolchain upgrade")
  MCP-->>Agent: 匹配工具与 Action 摘要 (含 risk=confirm)
  Agent->>MCP: describe_action("ai-toolchain.upgrade")
  MCP-->>Agent: 完整入参 JSON Schema 与说明
  Agent->>MCP: invoke_action(action, params, dry_run=true)
  MCP->>Pol: 校验 (dry_run 允许预演)
  Pol->>Runner: 执行 dry_run
  Runner-->>Agent: 返回变更预览 (将构建的新版本与影响范围)
  Agent->>MCP: invoke_action(action, params, dry_run=false)
  MCP->>Pol: risk=confirm，拦截
  Pol->>Notif: 发送审批提醒（附带参数摘要与面板链接）
  Pol-->>Agent: 返回 status=pending_approval, run_id
  Human->>Pol: 在 Web 面板审阅并点击 Approve
  Pol->>Runner: 正式执行（加互斥锁 + 实时日志）
  Runner->>Notif: 推送成功/失败与回滚信息
```

### 3.2 AI 将长流程沉淀为托管工具

1. AI 在会话中探索并跑通一条确定性流程后，按 `docs/03-capability-contract.md` 在草稿目录（如 `tools/_drafts/<tool-id>/` 或新 Git 分支）生成 `manifest.yaml` + 可执行脚本 + `README.md`。
2. 调用控制面校验接口 `validate_manifest`（或 CLI `nas-hub validate`）确保契约合法。
3. 人类在 Web 面板或 Git diff 中审阅脚本与声明权限，点击 `dry_run` 试跑确认无副作用。
4. 人类批准安装/合并到正式 `tools/` 目录，触发 Registry 重载。
5. 该流程从此脱离 LLM，支持 Web 表单、Cron 定时与未来 Agent 的标准发现调用。

---

## 4. 关键架构决策记录（ADRs）

### ADR-001：控制面技术栈选用 TypeScript（Node.js 24）+ pnpm Monorepo + SQLite
- **决策**：控制面后端、MCP Server、CLI、Web 控制台均采用 TypeScript，使用 pnpm Workspace 组织；持久化采用 SQLite（WAL 模式）。
- **理由**：
  - 官方 `@modelcontextprotocol/sdk` 对 TypeScript 支持最成熟；
  - 前后端与 CLI 可直接共享类型与 `specs/*.schema.json` 校验逻辑；
  - 与用户现有生态（Node 24、pnpm、React/Vite、TypeScript）一致，Codex 生成与维护质量高；
  - 托管工具本身通过进程 stdio / HTTP 协议交互，**保持完全语言无关**（Bash / Python / Go / Docker 均原生支持）。

### ADR-002：控制面独立于 DSH 运行，DSH 仅作为 MCP 客户端
- **决策**：`nas-hub` 部署为独立常驻服务，不以 DSH 插件作为运行宿主。
- **理由**：
  - 避免 DSH 升级/重启期间定时任务、通知和升级日志中断；
  - 避免将宿主机/Docker 写权限暴露给运行 AI Agent 的 `debian-runtime` 容器；
  - 兼容多 Agent（DSH、Codex、Multica）同时发现和操作同一套 NAS 能力。

### ADR-003：前端采用「Schema 驱动表单 + 独立应用聚合」，不做微前端插件框架
- **决策**：L2 脚本/工作流工具零手写前端，Web 面板根据 Action 的 `input_schema` 自动渲染表单；L3 有状态小应用自带 Web UI，仅通过 `manifest.ui` 配置在面板中以卡片/新标签或可选反代/iframe 展示。
- **理由**：将前端复杂度压到最低，保证新增一个工具的边际成本接近于零（只需写一份 `manifest.yaml` 和脚本）。

### ADR-004：日志落文件、元数据落 SQLite
- **决策**：Run 的元信息、状态、入参、结构化结果存入 SQLite；大体积 stdout/stderr 日志按 `data/logs/<run_id>.ndjson` 顺序追加，支持流式读取和按保留策略自动清理。
- **理由**：防止长输出脚本把 SQLite 撑大或引起写锁竞争，同时保持备份简单。

### ADR-005：不重造容器编排，Docker 写操作必须经由白名单边界
- **决策**：控制面默认**不**直接把 `docker.sock` 暴露给任意脚本；需要操作 Docker 的动作必须通过专门的受控执行器/代理，限定允许操作的 Compose 项目、服务白名单和动作集合（check / pull / recreate / rollback）。
- **理由**：Docker daemon 等价于宿主机 root 权限，必须把爆炸半径锁死在白名单内（详见 `docs/06-security-and-nas-ops.md`）。
