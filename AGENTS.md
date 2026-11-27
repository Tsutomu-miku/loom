# AGENTS.md — Codex & AI Developer Guide

本文件是 `nas-hub` 仓库面向 **Codex 及其他编码 Agent** 的工程契约。编写任何代码前，请先阅读本文件与 [`plans/codex-kickoff.md`](plans/codex-kickoff.md)。

---

## 1. 必读上下文顺序

1. [`docs/01-vision-and-requirements.md`](docs/01-vision-and-requirements.md) — 明确做什么与**不做什么**
2. [`docs/02-architecture.md`](docs/02-architecture.md) — 模块边界与技术栈 ADR
3. [`docs/03-capability-contract.md`](docs/03-capability-contract.md) & [`specs/manifest.schema.json`](specs/manifest.schema.json) — 唯一真相源协议
4. [`docs/04-agent-discovery-and-mcp.md`](docs/04-agent-discovery-and-mcp.md) — Agent 发现、风险分级与审批模型
5. [`docs/06-security-and-nas-ops.md`](docs/06-security-and-nas-ops.md) — 安全与 NAS 运维硬红线
6. [`docs/08-roadmap-and-milestones.md`](docs/08-roadmap-and-milestones.md) — 当前里程碑的验收标准

---

## 2. 不可违背的架构红线

1. **契约先行（Schema is Source of Truth）**  
   - 所有托管工具（`script` / `service` / `adapter`）必须通过 `specs/manifest.schema.json` 校验。
   - 任何涉及协议字段变更的 PR，必须**同步更新** `specs/*.schema.json`、示例 `specs/examples/*.manifest.yaml` 与对应文档，并运行 Schema 校验测试。
2. **禁止把控制面耦死在 DSH 或某个具体 Agent 上**  
   - `control-plane/` 必须独立运行、独立持久化（SQLite），对外仅通过标准 HTTP API、CLI 和 MCP Server 暴露能力。
3. **默认安全（Deny by Default）与权限隔离**  
   - Action 必须显式声明 `risk`: `read` | `write` | `confirm`。未声明时拒绝加载，不得默认降级为 `read`。
   - `confirm` 级别 Action 绝不允许由 Agent 绕过审批直接执行；只能创建 `pending_approval` 运行单或以 `dry_run: true` 预览。
   - **绝对禁止**将宿主机 `docker.sock` 挂载进运行 AI Agent 的容器；Docker 操作只能由具备白名单校验的受控执行器或外部代理执行。
4. **不重造容器编排器**  
   - 控制面负责注册、发现、调用、调度、日志、事件与通知；不要在 `control-plane/` 里实现完整的 Docker Compose 解析/网络/卷编排器。
5. **绝不泄露密钥**  
   - 任何日志、审计记录、API 返回、MCP 响应与错误堆栈都必须对标记为 `secret` 的配置项和常见凭据字段做脱敏处理。
   - 仓库内绝不提交真实 token、密码、Cookie、私有内网/Tailscale 地址或宿主机备份数据。
6. **严禁破坏性静默操作**  
   - 所有变更类脚本/工具必须支持幂等或前置检查；Docker/工具链升级类动作必须保留回滚路径与健康校验。

---

## 3. 推荐工程栈与目录约定（ADR-001）

除非用户另有明确指示，统一采用 **TypeScript + Node.js 24 + pnpm Workspace** 单仓架构：

- `control-plane/`：Node.js 24 + TypeScript（strict）+ Fastify/Hono + SQLite（WAL 模式）+ Ajv（JSON Schema 2020-12）+ `@modelcontextprotocol/sdk`
- `web/`：Vite + React + TypeScript + Tailwind CSS（基于 JSON Schema 动态渲染表单，不给每个脚本工具手写独立页面）
- `tools/`：托管工具目录（语言无关：Bash / Python / Node / HTTP Adapter 均可），严格遵循「目录即工具」规范
- `specs/`：JSON Schema 与示例清单（被前后端与测试共同引用）
- `deploy/`：QNAP NAS `docker-compose.yml` 与部署运维说明

---

## 4. 编码与交付规范

- **按里程碑小步提交**：严格遵循 `docs/08-roadmap-and-milestones.md` 的阶段顺序（M0 → M1 → M2 → M3 → M4），不要在 M0 就提前实现 M3/M4 的复杂业务。
- **契约测试必过**：
  - Schema 校验：`specs/examples/*.manifest.yaml` 必须全部通过 `specs/manifest.schema.json` 校验，并覆盖至少一组非法 manifest 负例测试。
  - 执行器测试：必须覆盖超时中止、并发互斥锁（`concurrency_key`）、非零退出码、stderr/stdout 流式落盘、密钥脱敏。
  - 权限与审批测试：必须覆盖 `read` 直接执行、`confirm` 拦截并生成审批单、审批后执行、`dry_run` 不产生副作用。
  - MCP / CLI 对等测试：同一套 `discover` / `describe` / `invoke` 逻辑在 MCP 与 CLI 下行为一致。
- **质量门禁（每个 PR 提交前）**：
  - TypeScript 严格类型检查无报错（`typecheck`）
  - Lint & Format 通过
  - 单元与集成测试全绿
  - 文档与 Schema 同步更新
- **非破坏性默认值**：
  - 所有工具示例与测试用例在本地 CI/开发机上必须可在**不连接真实 NAS / 不操作真实 Docker** 的 mock 模式下完整跑通测试。

---

## 5. 当需求存在歧义时

遇到以下情况时，不要自行猜测，先在 Issue 或 PR 中标注并向用户确认：
- 是否需要新增超出 `docs/03-capability-contract.md` 的 Manifest 顶层概念
- 涉及真实 QNAP NAS 路径、端口暴露、Container Station Compose 修改或 MoviePilot 实时数据迁移
- 第三方依赖选型偏离 `docs/02-architecture.md` 的 ADR 结论
