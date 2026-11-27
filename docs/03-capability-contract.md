# 03. 能力托管契约（Capability Contract）

本规范定义「万物皆可托管」的唯一真相源。正式校验文件见 [`specs/manifest.schema.json`](../specs/manifest.schema.json)。

---

## 1. 三种托管形态（`kind`）

控制面不限制工具的编程语言和内部实现，只将托管对象归纳为三种形态：

| `kind` | 适用场景 | 执行方式 | UI 呈现 |
| --- | --- | --- | --- |
| **`script`** | 运维脚本、确定性工作流、AI 整理的长流程、一次性/定时批处理任务 | 控制面按需拉起子进程（Shell / Python / Node / 二进制），通过 JSON 传参并读取结构化结果 | 按 Action 的 `input_schema` 自动生成表单 |
| **`service`** | 独立常驻的有状态小工具（如拆分后的媒体小工具、订阅/账单服务） | 工具自身作为常驻进程/容器运行；控制面调用其 HTTP Action 端点与健康检查端点 | 支持自动表单 + 可选独立 Web UI 入口（`ui.url` / 卡片） |
| **`adapter`** | 给现有 NAS 容器/系统套的薄封装（如 `qBittorrent`、`Jellyfin`、`mihomo`、`MoviePilot`） | 既可通过本地适配器脚本，也可通过 HTTP 桥接调用目标服务 API | 支持自动表单 + 可选跳转原服务面板 |

> **关键设计**：对人类和 Agent 来说，三种形态在发现和调用层**完全同构**——都是 `<tool_id>.<action_id>`。

---

## 2. 目录即工具（Directory-as-Tool 约定）

本地托管工具统一放在 `tools/<tool-id>/` 下（`service` 与 `adapter` 同样用一个小目录存放清单与胶水代码）：

```text
tools/
└── docker-update-check/
    ├── manifest.yaml      # 必填：符合 specs/manifest.schema.json
    ├── README.md          # 推荐：给人类和 AI 阅读的背景与注意事项
    ├── run.sh             # 可选：script/adapter 入口脚本（可为 .py / .mjs / 可执行文件）
    └── tests/             # 推荐：mock 模式下的自测用例
```

命名约定：
- `tool.id`：小写字母、数字与连字符，正则 `^[a-z][a-z0-9-]{1,48}$`（如 `docker-update-check`、`media-organizer`）。
- `action.id`：小写字母、数字、下划线或连字符，正则 `^[a-z][a-z0-9_-]{1,48}$`（如 `check_updates`、`upgrade_service`）。
- 全局唯一动作标识符（FQN）：`<tool.id>.<action.id>`（如 `docker-update-check.check_updates`）。

---

## 3. Manifest 核心结构

完整字段定义以 `specs/manifest.schema.json` 为准，核心结构如下：

```yaml
api_version: "nas-hub/v1"
id: "example-tool"
name: "示例工具"
version: "0.1.0"
kind: "script" # script | service | adapter
description: "一句话说明该工具解决什么问题（同时作为 Agent 检索摘要）"
tags: ["ops", "docker"]
enabled: true

# 工具级运行配置（支持引用控制面管理的环境变量/密钥，绝不明文写死）
config_schema:
  type: object
  properties:
    target_url:
      type: string
      title: "服务地址"
    api_token:
      type: string
      title: "API Token"
      x-secret: true

# 可选：常驻服务或外部服务的健康检查
healthcheck:
  type: "http" # http | command | none
  url: "http://127.0.0.1:8080/health"
  interval_seconds: 60

# 可选：独立 Web UI 入口（面向有状态小应用或现有服务）
ui:
  mode: "link" # none | link | embed
  url: "http://nas.local:8080"
  label: "打开管理页"

# 工具暴露的标准动作列表（人类与 Agent 共用）
actions:
  - id: "check"
    name: "检查更新"
    description: "只读检查目标服务镜像是否有更新"
    risk: "read" # 必填：read | write | confirm
    supports_dry_run: true
    timeout_seconds: 120
    concurrency_key: "docker:{{input.stack}}" # 可选：同 key 串行互斥
    input_schema:
      type: object
      properties:
        stack:
          type: string
          default: "all"
    output_schema:
      type: object
      properties:
        updates_available:
          type: integer
    execution:
      type: "command" # command | http
      command: ["./run.sh", "check"]
```

---

## 4. `script` / `command` 运行时通信协议（语言无关）

为了让 Bash、Python、Node、Go 都能零门槛写工具，约定极简的 **JSON + 环境变量 + 退出码** 协议：

### 4.1 控制面传给子进程的输入
1. **标准输入（stdin）**：传入一份合法 JSON（符合 `specs/action-invocation.schema.json` 中的 `InvocationRequest`），包含：
   - `run_id`、`tool_id`、`action_id`
   - `dry_run`（布尔值）
   - `trigger`（`human` | `agent` | `schedule` | `event`）
   - `input`（经 `input_schema` 校验并补全默认值后的参数对象）
2. **环境变量**：
   - `NASHUB_RUN_ID`、`NASHUB_TOOL_ID`、`NASHUB_ACTION_ID`、`NASHUB_DRY_RUN`（`"true"` / `"false"`）
   - `NASHUB_DATA_DIR`（该工具专属持久化数据目录，自动创建）
   - `NASHUB_API_URL`、`NASHUB_RUN_TOKEN`（短期作用域令牌，允许脚本回调统一通知或发事件）
   - `NASHUB_CFG_<KEY>`（来自工具配置，其中 `x-secret: true` 的值会自动注册进日志脱敏器）

### 4.2 子进程返回给控制面的输出
- **过程日志**：所有人类可读的进度与诊断日志输出到 **`stderr`**（或按行输出普通文本），控制面按行实时采集并推送至 SSE 日志流。
- **结构化结果**：推荐将最终 JSON 结果写入环境变量 `NASHUB_RESULT_FILE` 指定的路径（最不容易被意外 stdout 污染）；若未写该文件且 stdout 最后一段为合法 JSON，控制面可作为兼容回退解析。
- **退出码**：
  - `0`：成功（`succeeded`）
  - 非 `0`：失败（`failed`）
  - 控制面超时强杀：`timed_out`；人工取消：`cancelled`。

---

## 5. `service` / `http` 运行时通信协议

对于常驻小服务（如拆出来的独立媒体小工具），控制面通过 HTTP 调用其声明的 Action 端点：
- `POST <base_url><path>`
- Header：`Content-Type: application/json`、`X-Nashub-Run-Id: <run_id>`、可选签名/Bearer Token
- Body：`InvocationRequest` JSON
- Response：`200 OK` 返回 `InvocationResult` JSON（包含 `ok`、`summary`、`data`、`events` 等字段）；长时间任务可返回 `202 Accepted` + 回调/轮询（M0/M1 先支持同步长连接，M3 按需扩展异步回调）。

---

## 6. 风险分级（`risk`）语义

每个 Action **必须显式声明** `risk`，控制面据此强制执行访问控制：

| 风险级别 | 含义 | 人类直接调用 | Agent 调用 |
| --- | --- | --- | --- |
| **`read`** | 纯只读查询、检查、统计，无任何副作用 | 直接执行 | 直接执行 |
| **`write`** | 可逆、低影响变更（如发送测试通知、触发只读缓存刷新、写入工具自有草稿数据） | 直接执行 | 按控制面策略决定（默认允许但记录审计，可配置为需审批） |
| **`confirm`** | 影响运行中服务、容器、宿主机状态或不可逆数据变更（如升级容器、重建 AI 工具链、删除文件） | 面板二次确认后执行 | **禁止直接执行**；若 `dry_run=true` 且支持干跑则允许预演，正式执行强制进入 `pending_approval` 等待人工批准 |

---

## 7. 生命周期与状态机

### 工具状态
- `loaded`（正常启用）
- `disabled`（已停用，对调度和 Agent 不可调用）
- `invalid`（Manifest 校验失败，面板高亮展示具体 Schema 错误）
- `draft`（位于待审区，仅支持审阅与受限 `dry_run`，不对外生效）

### 运行单（Run）状态机

```mermaid
stateDiagram-v2
  [*] --> pending_approval : Agent 调用 confirm 动作
  [*] --> queued : 校验通过 / 人类直接触发
  pending_approval --> queued : 人类批准 (Approve)
  pending_approval --> rejected : 人类拒绝 / 超时过期
  queued --> running : 获取并发锁开始执行
  running --> succeeded : 退出码 0
  running --> failed : 非零退出 / 异常
  running --> timed_out : 超过 timeout_seconds
  running --> cancelled : 人工取消
```
