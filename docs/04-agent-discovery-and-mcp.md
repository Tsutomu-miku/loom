# 04. Agent 发现与操作协议（MCP & CLI）

本规范确保 DSH、Codex、Multica 或任意未来 Agent 都能以**低上下文开销、强类型、可审计、不可越权**的方式发现和操作整个 NAS 上的托管能力。

---

## 1. 核心设计：为什么必须用「两级发现」？

如果把每个托管工具的每个 Action 直接平铺注册成 MCP tool：
- 当 NAS 托管了 15 个工具、80 个 Action 时，光工具定义就会吃掉上万 Token 上下文，显著降低模型推理准确率；
- 每次新增或修改工具，所有已连接的 Agent 都要刷新 MCP 工具列表。

因此，`nas-hub` 的 MCP Server **只暴露一组稳定、精简的元工具（Meta-Tools）**，实现动态两级发现：

| MCP Tool 名称 | 作用 | 是否可能产生副作用 |
| --- | --- | --- |
| `catalog_list` | 按 `tag` / `kind` / `keyword` / `enabled` 检索托管工具与 Action 摘要（含 `risk` 与健康状态） | 否（只读） |
| `describe_action` | 获取指定 `<tool_id>.<action_id>` 的完整说明、`input_schema`、`output_schema`、`risk`、`supports_dry_run` 与使用示例 | 否（只读） |
| `invoke_action` | 按参数调用指定 Action，支持 `dry_run: true`；对 `confirm` 级别正式调用返回 `pending_approval` 与审批指引 | 按目标 Action 的 `risk` 受控 |
| `get_run` | 查询某次运行单（`run_id`）的状态、结构化结果、耗时与尾段日志（支持分页拉取） | 否（只读） |
| `list_runs` | 查询最近运行历史与待审批列表（可按 tool/action/status 过滤） | 否（只读） |
| `validate_draft` | 校验 AI 在草稿目录编写的 `manifest.yaml` 是否符合 `specs/manifest.schema.json`，返回精确错误定位 | 否（只读） |

> **可选增强**：对于极高频核心能力（如 `core.notify.send`），控制面可支持在配置中勾选「置顶为直连 MCP Tool」，但默认走统一的 6 个元工具。

---

## 2. MCP 与 CLI 严格对等

同一个控制面能力，必须同时支持 **MCP**（供 DSH / Codex / Claude 等协议客户端）和 **CLI**（供 Shell 里的 Agent 或人类排障）：

| 能力 | MCP Tool | 等价 CLI 命令 |
| --- | --- | --- |
| 检索工具目录 | `catalog_list` | `nas-hub catalog [--tag media] [--query qb] --json` |
| 查看动作契约 | `describe_action` | `nas-hub describe <tool.action> --json` |
| 预演（干跑） | `invoke_action(..., dry_run=true)` | `nas-hub run <tool.action> --dry-run --input '{...}' --json` |
| 正式执行 | `invoke_action(..., dry_run=false)` | `nas-hub run <tool.action> --input '{...}' --json` |
| 查看运行结果 | `get_run` | `nas-hub runs get <run_id> [--logs] --json` |
| 校验草稿清单 | `validate_draft` | `nas-hub validate <path-to-manifest.yaml> --json` |

**CLI 原则**：
- `--json` 模式只把合法 JSON 写到 `stdout`，人类提示/警告写到 `stderr`（避免混合输出破坏脚本和 Agent 解析）。
- CLI 不直接操作 SQLite 或工具文件，全部通过控制面 HTTP API（使用受限 API Token）交互，保证权限与审计路径唯一。

---

## 3. Agent 鉴权与身份标识

控制面区分两类调用身份：
1. **Human Session**：Web 控制台登录态，或本地管理员 Token；拥有查看/审批/启停工具/修改通知渠道/执行全部动作的权限。
2. **Agent Token（Scopes）**：为每个接入的 Agent 单独签发（如 `agent:dsh`、`agent:codex`、`agent:multica`），带明确的调用方标识写入每一条 Run 审计记录：
   - 可按 Token 配置允许的 `tags` 或 `tool_id` 白名单（默认全工具 `read` 可见可调，`write` 按配置，`confirm` 必走审批）；
   - 严禁 Agent Token 自行调用「批准审批单（approve）」接口——审批权只能归属 Human Session。

---

## 4. `dry_run` 与审批交互协议

当 Agent 调用 `invoke_action` 触发 `confirm` 级别动作时：

1. **推荐两步法**：Agent 先以 `dry_run: true` 调用，拿到预期变更摘要（例如：`将升级服务 media/jellyfin: old_digest -> new_digest，前置备份路径 ...`）。
2. **发起正式请求**：Agent 以 `dry_run: false` 携带 `reason`（简短说明为何发起本次操作）调用 `invoke_action`。
3. **控制面拦截并返还句柄**：
   ```json
   {
     "run_id": "run_01J...",
     "status": "pending_approval",
     "action": "ai-toolchain.upgrade",
     "risk": "confirm",
     "message": "该操作需要人工审批，已通过通知网关发送审批提醒。",
     "approval_url": "/approvals/run_01J..."
   }
   ```
4. **通知与人工裁决**：通知网关向人类推送审批提醒；人类在 Web 面板查看完整参数、触发来源（如 `agent:codex`）及原因，点击 **Approve** 或 **Reject**。
5. **非阻塞查询**：Agent 可在后续轮次通过 `get_run(run_id)` 查看最终结果，无需在审批期间死等阻塞。

---

## 5. 与 DSH / Codex / Multica 的薄集成方式

- **DSH**：在 DSH 的 MCP 客户端配置中接入 `nas-hub` MCP Server（Streamable HTTP 优先，或 stdio CLI 桥接）；再配一份简短的 Skill 教 DSH 如何「先 `catalog_list` 发现现有工具，若无则按 `specs/manifest.schema.json` 生成新工具草稿并用 `validate_draft` 校验」。
- **Codex / Multica Agent**：同样通过 MCP Server 或 `nas-hub` CLI 接入；开发新媒体小工具时，Codex 按仓库规范在 `tools/` 新增目录并跑通契约测试即可被自动纳管。
- **可选 DSH 侧边栏入口（后期）**：仅作为打开 `nas-hub` Web 面板或查看最近 Run 摘要的轻量快捷方式，不承载调度、执行或 Docker 权限。
