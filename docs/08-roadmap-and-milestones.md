# 08. 分阶段路线图与验收标准（M0 → M4）

本文件为 Codex 的迭代开发提供清晰、可验证的里程碑边界。**严禁跨阶段堆砌功能**，每个里程碑必须全部通过验收用例后再进入下一阶段。

---

## M0：控制面骨架 + 契约校验 + Agent 发现闭环（MVP 基础）

**目标**：跑通「目录即工具 → Schema 校验 → 脚本执行与日志 → CLI & MCP 两级发现调用」的端到端最小闭环，暂不写复杂前端和定时调度。

### 交付物
1. pnpm Monorepo 骨架（`control-plane/`、`web/` 占位、`tools/`）与质量门禁（`typecheck`、`lint`、`test`）。
2. **Manifest 加载与校验器**：读取 `tools/*/manifest.yaml`，严格按 `specs/manifest.schema.json` 校验，暴露加载状态（`loaded` / `invalid` + 精确报错）。
3. **SQLite 存储与迁移**：`runs`、`approvals`、`tokens` 核心表；日志落盘至 `data/logs/<run_id>.ndjson`。
4. **Script Action 执行器**：入参 JSON Schema 校验、`dry_run` 透传、超时中止、`concurrency_key` 互斥锁、环境变量注入与密钥脱敏、结构化结果读取。
5. **策略与审批核心**：区分 Human Token 与 Agent Token；`read` 直接执行，`confirm` 对 Agent 自动拦截为 `pending_approval`（`dry_run` 允许预演）。
6. **HTTP API + MCP Server + CLI**：实现 `catalog_list`、`describe_action`、`invoke_action`、`get_run`、`list_runs`、`validate_draft` 的完整对等能力。
7. **首个示范工具（只读）**：`tools/docker-update-check/`（支持真实环境只读检查 + 本地 mock 模式用于自动化测试）。

### 验收标准（Definition of Done）
- [ ] `specs/examples/*.manifest.yaml` 全部通过契约校验测试；缺少 `risk` 或非法 `id` 的负例能被明确拒绝。
- [ ] 通过 CLI 和 MCP 均能完成 `catalog_list → describe_action → invoke_action(read) → get_run` 完整链路。
- [ ] Agent Token 调用 `risk: confirm` 动作且 `dry_run: false` 时，必定被拦截返回 `pending_approval`，不会执行脚本；使用 Human Token 审批后才执行。
- [ ] 相同 `concurrency_key` 并发调用时能按策略串行或拒绝；超时脚本能被可靠终止并标记 `timed_out`。
- [ ] 日志脱敏测试通过：`x-secret: true` 配置值绝不出现在日志文件和 API 返回中。

---

## M1：统一 Web 控制台 + 独立定时调度 + 统一通知 + AI 工具链受控升级

**目标**：让人类在浏览器里日常可用，且具备独立于 DSH 的定时任务、统一通知与第一个高价值变更场景（AI 工具链受控升级）。

### 交付物
1. **Web 控制台（`web/`）**：
   - 单用户登录；
   - 工具目录页（状态、标签筛选、搜索、健康状态、独立 UI 跳转卡片）；
   - Action 运行页（基于 `input_schema` 自动渲染表单、支持 `dry_run` 开关与 `confirm` 二次确认）；
   - 运行历史与 SSE 实时日志查看页；
   - 审批队列页（查看 Agent 发起的待审批请求、参数、原因，一键 Approve/Reject）。
2. **Cron 调度器**：Web 可增删改启停定时任务，支持手动立即执行，重启后自动恢复调度。
3. **统一通知网关**：渠道配置（至少支持通用 Webhook + 飞书 Webhook，可选 Apprise 上游）、按 topic/severity 路由、测试发送、投递历史、内置动作 `core.notify.send`。
4. **第二个示范工具（`confirm` 变更流）**：`tools/ai-toolchain-upgrade/`（支持 `dry_run` 预览构建参数与版本差异、容器外构建新 tag、失败不动线上、冒烟验证与回滚指引）。
5. **NAS 部署模板（`deploy/`）**：单容器或精简 Compose，持久卷映射与备份说明。

### 验收标准
- [ ] 关闭/模拟下线 DSH 后，定时任务仍准时触发并通过通知网关送达消息。
- [ ] Agent 发起 `confirm` 动作后，人类收到审批通知，在 Web 面板批准后执行并能实时看到 SSE 日志。
- [ ] `ai-toolchain-upgrade` 在模拟构建失败时保证线上容器零变动；模拟冒烟失败时走回滚流程。

---

## M2：AI 双向闭环（草稿生成 → 审阅试跑 → 纳管上线）与多 Agent 接入

**目标**：打通「AI 把长流程整理成确定性工具」的完整闭环，并提供 DSH / Codex / Multica 的标准接入配置与 Skill。

### 交付物
1. **草稿区工作流（`tools/_drafts/`）**：支持 AI 写入草稿清单与脚本，面板高亮展示草稿 diff、`validate_draft` 结果与受限 `dry_run` 试跑，人类点击「安装启用」后转入正式 `tools/`。
2. **面向 Agent 的标准 Skill 文档**：指导 DSH / Codex 在收到重复性任务时，先 `catalog_list` 查现有能力，再按需生成符合契约的工具草稿。
3. **可选薄 DSH 接入文档**：配置 DSH 连接 `nas-hub` MCP Server（及可选侧边栏快捷入口）。

### 验收标准
- [ ] AI 生成一份全新脚本工具草稿，经 `validate_draft` 校验 → 人工审阅与 `dry_run` → 面板一键启用 → 脱离 LLM 手动/定时执行成功。

---

## M3：轻量事件联动 + 绞杀 MoviePilot 起步

**目标**：验证「多形态混合托管（`script` + `adapter` + `service`）」与「可组合媒体小工具」架构。

### 交付物
1. **轻量事件总线**：支持工具返回 `events[]` 或外部 Webhook 触发下游 Action（含防环路深度限制与幂等去重）。
2. **HTTP `service` 运行模式支持**：控制面可调用常驻小服务的 HTTP Action 端点并轮询健康检查。
3. **首批存量适配器**：`tools/qb-adapter/` 与 `tools/jellyfin-adapter/`。
4. **首个独立媒体小工具**：按用户实际最痛的功能落地（例如 `media-organizer` 硬链刮削，或 `media-search` 检索），与适配器通过事件联动 + 统一通知串通闭环。

### 验收标准
- [ ] 完成一次端到端媒体事件流：`qb-adapter` / 测试事件 → 触发 `media-organizer`（先 `dry_run` 验证）→ 触发 `jellyfin-adapter` 刷新 → 触发统一通知。
- [ ] MoviePilot 中对应单个模块关闭后，该媒体链路可完全由独立小工具稳定承载。

---

## M4：受控 Docker 升级与有状态小应用聚合

**目标**：补齐原始需求中其余生态拼图，保持底座轻量。

### 交付物
1. **白名单受控 Docker 升级工具**：支持按服务白名单配置前置/后置钩子、显式排除/隔离代理容器（`mihomo`）、健康校验与失败回滚。
2. **有状态小应用接入示范**：接入个人订阅/账单管理（优先评估现成轻容器如 Wallos 或独立轻服务）到统一导航卡片，并打通到期提醒至统一通知网关。
3. **持续按需拆分剩余媒体能力**，直至 MoviePilot 可安全退役。
