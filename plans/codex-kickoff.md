# Codex Kickoff Playbook — 如何开始编写 `nas-hub`

本文件是交给 **Codex** 的直接执行指南。请严格按阶段推进，**先完成 M0 并保证全部契约测试绿灯**，不要一开始就过度设计。

---

## 1. 启动前必读检查清单

开始写代码前，确认已通读：
1. [`AGENTS.md`](../AGENTS.md) — 红线与质量门禁
2. [`docs/02-architecture.md`](../docs/02-architecture.md) — ADR-001 ~ ADR-005 与模块边界
3. [`docs/03-capability-contract.md`](../docs/03-capability-contract.md) & [`specs/manifest.schema.json`](../specs/manifest.schema.json)
4. [`docs/04-agent-discovery-and-mcp.md`](../docs/04-agent-discovery-and-mcp.md)
5. [`docs/08-roadmap-and-milestones.md`](../docs/08-roadmap-and-milestones.md) — 聚焦 **M0** 验收标准

---

## 2. M0 推荐初始化结构

采用 **pnpm Workspace + TypeScript (Node.js 24)**：

```text
nas-hub/
├── package.json                  # 根脚本: typecheck / lint / test / build
├── pnpm-workspace.yaml           # packages: ["control-plane", "web"]
├── tsconfig.base.json            # strict: true, noUncheckedIndexedAccess: true
├── control-plane/
│   ├── package.json
│   └── src/
│       ├── index.ts              # 入口（启动 HTTP API + MCP Server）
│       ├── config.ts             # 环境变量加载（NASHUB_PORT, NASHUB_DATA_DIR, NASHUB_TOOLS_DIR 等）
│       ├── db/                   # SQLite WAL 初始化 + 版本化迁移（runs / approvals / tokens）
│       ├── contracts/            # 加载 specs/*.schema.json + Ajv 2020-12 校验器
│       ├── registry/             # 扫描 tools/*/manifest.yaml、解析、热重载、catalog 搜索
│       ├── policy/               # 身份鉴别（Human vs Agent）+ risk 裁决 + 审批状态机
│       ├── runner/               # script 执行器（参数校验 / 互斥锁 / 超时 / 日志落盘 / 脱敏 / 结果读取）
│       ├── api/                  # REST + SSE 路由
│       ├── mcp/                  # MCP Server（6 个元工具：catalog_list / describe_action / invoke_action / get_run / list_runs / validate_draft）
│       └── cli/                  # `nas-hub` CLI 入口（复用 HTTP API，支持 `--json`）
├── web/                          # M0 仅保持最小占位或脚手架；M1 实现完整控制台
└── tools/
    └── docker-update-check/      # M0 首个可运行示范工具（含 mock 模式供 CI 测试）
```

---

## 3. M0 建议编码顺序（按 PR / Commit 拆分）

建议按以下 6 个小步依次推进，每一步都有独立单元测试：

1. **Step 1：Workspace 与契约测试基座**
   - 初始化 `pnpm-workspace.yaml`、`tsconfig.base.json`、测试框架（建议 `vitest`）和 Lint。
   - 实现 `contracts/`：读取 `specs/manifest.schema.json`、`specs/action-invocation.schema.json`、`specs/event.schema.json`。
   - **立即写测试**：验证 `specs/examples/*.manifest.yaml` 全部合法，并编写至少 5 个非法 Manifest 负例（缺 `risk`、非法 `id`、不支持的 `kind`、缺少 `execution`、非法 `timeout_seconds`）。

2. **Step 2：Registry（注册中心与两级发现）**
   - 扫描指定 `tools/` 目录，加载 `manifest.yaml`；单个工具非法不得导致整个控制面崩溃，需记录为 `status: "invalid"` 并附带可读错误列表。
   - 实现 `catalog_list(filters)`（只返回摘要，不含完整 JSON Schema）与 `describe_action(fqn)`（返回完整契约）。

3. **Step 3：SQLite 存储与日志脱敏器**
   - 初始化 SQLite WAL 模式及迁移表。
   - 实现日志流式写入（`data/logs/<run_id>.ndjson`）与密钥脱敏器（按注册的 secret 值集合 + 常见 token 正则替换）。

4. **Step 4：Action Runner（脚本执行器）**
   - 完整实现 `docs/03-capability-contract.md` 第 4 节约定：
     - `input_schema` 校验与默认值填充
     - `concurrency_key` 模板插值与内存锁
     - `InvocationRequest` 通过 stdin 传入，环境变量按规范注入，`NASHUB_RESULT_FILE` 读取结构化结果
     - `timeout_seconds` 超时强杀（SIGTERM → SIGKILL）
     - `dry_run` 标志透传

5. **Step 5：Policy & Approval + HTTP API**
   - 实现 Token 鉴权（区分 `human_admin` 与 `agent:<name>`）。
   - 实现策略裁决：`confirm` + Agent + `!dry_run` → 创建 `pending_approval` 运行单；Human 调用 `/api/v1/approvals/:run_id/approve` 后才真正入队执行。
   - 暴露 REST API 与 SSE 日志流接口。

6. **Step 6：MCP Server + CLI + 首个示范工具**
   - 基于 `@modelcontextprotocol/sdk` 实现 6 个标准元工具（支持 stdio 与 Streamable HTTP 至少其一，推荐两者皆有）。
   - 实现 `nas-hub` CLI（`catalog` / `describe` / `run` / `runs get` / `validate`），确保 `--json` 下 stdout 严格为纯 JSON。
   - 实现 `tools/docker-update-check/`（支持 `NASHUB_MOCK=1` 离线测试模式），写一条完整的端到端集成测试覆盖 M0 全部验收项。

---

## 4. M0 完成时的自检命令（交付前必跑）

Codex 在提交 M0 完成前，应确保根目录下存在并全部通过以下脚本：
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- 端到端冒烟演示：启动控制面 → 用 `nas-hub catalog --json` 发现工具 → `nas-hub describe` 查看契约 → `nas-hub run` 执行只读工具与 `confirm` 审批拦截验证。
