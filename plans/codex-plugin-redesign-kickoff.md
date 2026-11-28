# Codex 实施手册 — 独立插件仓库拆分与「Docker 更新管理」重设计

本手册指导 **Codex** 在本地完成两项关键演进：**（1）核心与插件包彻底分仓 + 外部仓库安装器**；**（2）重设计「Docker 更新管理」为直观的一屏闭环体验**。

> **本地交付纪律**：继续在本地分支 `dev/pi-microkernel-plugins`（核心仓）与独立本地插件仓库中开发和验证，**不要合并 `main`，不要创建 PR，不要自行新建远端 GitHub 仓库**；等用户在 QNAP 局域网验收并明确同意后，再统一推送插件仓并合入 `main`。

---

## 1. 必读规范

1. [`docs/11-docker-plugin-and-repo-split.md`](../docs/11-docker-plugin-and-repo-split.md) — 本轮完整设计真源
2. [`specs/profile.schema.json`](../specs/profile.schema.json) — 新增 `source_type` / `ref` / `commit` / `installed_at` 字段的外部包 Profile 契约
3. [`docs/09-web-ui-design.md`](../docs/09-web-ui-design.md) & [`docs/10-microkernel-and-plugin-system.md`](../docs/10-microkernel-and-plugin-system.md) — Multica / Orca 视觉规范、Contextual Chrome 与中英文切换

---

## 2. 分步实施清单（6 步）

### Step 1：拆分独立本地插件仓库，净化核心仓
- 在 `nas-hub` 同级目录创建两个**完全独立的本地 Git 仓库**（各有独立 `.git`、初始提交与 `README.md`）：
  - `../hub-pack-nas`：包含 `pack.yaml`、`plugins/docker-manager/`（重设计后的 Docker 更新管理插件）与 `plugins/nas-status/`；
  - `../hub-pack-subscriptions`：包含 `pack.yaml` 与 `plugins/subscriptions/`。
- 从核心仓 `nas-hub` 移除内置业务包（`packs/nas/`、`packs/subscriptions/`），核心仓内仅保留 `control-plane/test/fixtures/` 下的极小单测假插件，确保核心仓零业务耦合。

### Step 2：在核心实现外部 Pack 安装器（Git + 本地仓库）
- 实现 Pack Installer（支持 `git clone --depth 1` / `git fetch` 与本地目录校验），落盘到 `<NASHUB_DATA_DIR>/installed-packs/<pack-id>/`，并将来源元信息写入 `profile.yaml`（严格通过 `specs/profile.schema.json` 校验）。
- 在 `control-plane/src/api.ts` 新增（仅 `human_admin`）：
  - `POST /api/v1/packs/install`（`{ source, ref?, source_type? }`）
  - `POST /api/v1/packs/:packId/update`
  - `DELETE /api/v1/packs/:packId`
- 在 Web `插件管理`（`/plugins`）升级 UI：
  - 新增 **`+ 安装插件包`** 弹窗（输入 Git URL / 本地仓库路径 + 可选分支，中英文双语）；
  - 每个 Pack 展示来源徽标（如 `Git · main@a1b2c3d`）、启停开关、更新按钮与卸载按钮。

### Step 3：人机分流审批策略（消除「管理员自己审批自己」）
- 更新 `control-plane/src/hub.ts` 与 `protocol.ts`：
  - `invoke` 请求支持可选布尔字段 `confirmed?: boolean`（默认 `false`）；
  - 当 `action.risk === "confirm"` 且 `!dry_run`：
    - 若调用者是 **`agent:*`** → **始终强制拦截为 `pending_approval`**（忽略 `confirmed`，严守安全红线）；
    - 若调用者是 **`human_admin`** 且 `confirmed === true` → **立即入队执行**，同时在 SQLite 审计记录写入 `approved_by: "human:admin"`，无需跳转「审批队列」；
    - 若调用者是 **`human_admin`** 且 `confirmed !== true` → 仍可拦截为 `pending_approval`（或要求显式确认），防止误触发。
  - CLI `run` 命令配套 `--yes` 参数透传 `confirmed: true`。

### Step 4：在 `../hub-pack-nas` 中重设计 `docker-manager` 插件
严格按 [`docs/11-docker-plugin-and-repo-split.md`](../docs/11-docker-plugin-and-repo-split.md) 第四节落地：
- **一屏闭环页面（支持中英文同步切换）**：
  - 顶部筛选条：Stack 选择器（含 `全部项目`）+ 状态筛选胶囊（`全部 / 可更新 / 已最新 / 受保护 / 异常`）+ **`安全设置`** + **`更新已选 (N)`** + **`检查更新`**；
  - 高密度服务表：勾选框、服务名+项目+运行态点、镜像+8~12位简短摘要对比（完整 SHA256 收进「详情」侧滑面板）、清晰语义状态胶囊、直接操作列：
    - 允许更新且有更新 → 行内 **`更新`** 按钮（点开原地确认弹窗 → 确认后传 `confirmed: true` 原地执行，行内实时显示 `拉取镜像 → 重建容器 → 健康检查 → 已最新 / 已自动回滚` 进度 + 一键 `日志` 打开底部抽屉）；
    - 未开放写入权限的只读项目（如实机 `media` 未在执行器白名单授权写入）→ 明确显示 `只读保护` 标签与悬停/点击说明，绝不静默消失按钮；
    - 受保护服务（`mihomo` / `clash`）→ 明确显示 `受保护` 锁图标与原因；
    - 查询失败（如 Registry 超时）→ 显示简短错误原因 + 行内 **`重试`** 按钮；
  - **`安全设置` 侧滑抽屉**：展示各项目/服务的写入授权状态与受保护名单，支持管理员配置用户级保护项（持久化到插件隔离 KV），并对宿主机执行器白名单只读限制给出清晰说明。
- **批量更新**：勾选多个可更新项 → 点击 `更新已选 (N)` → 汇总确认弹窗 → 逐个串行执行并实时更新每行进度。

### Step 5：修复「运行记录」列表状态滞后 Bug
- 在 `web/` 中，当任意运行单通过 SSE `status` 事件或详情刷新到达终态（`succeeded` / `failed` / `timed_out` / `rejected`）时，同步更新 `Runs` 列表对应行状态，确保列表、右侧检查器、底部日志抽屉三者状态完全一致。

### Step 6：测试、真实安装演示与 QNAP 局域网预览
- 核心仓通过 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm --filter @nas-hub/web build`（新增外部 Pack 安装/更新/卸载、`human:admin` `confirmed: true` 直通审计 vs `agent` 强拦截、以及 `Runs` 状态同步测试）；
- 在 QNAP 上启动干净的微内核预览（先用真实安装器从独立本地 Git 仓库 `../hub-pack-nas` 与 `../hub-pack-subscriptions` 安装两个插件包！），用 Chromium 实测并附截图：
  1. **插件管理页**：展示从独立 Git 仓库安装的 `pack-nas`（含来源与 commit SHA）与 `pack-subscriptions` 及「+ 安装插件包」入口；
  2. **重设计后的 Docker 更新管理页**：展示清晰表格、简短摘要、行内 `更新` 按钮与原地确认弹窗；
  3. **原地更新/回滚完成态**：展示无需跳转审批页即可原地看到进度、完成/自动回滚结果与「安全设置」抽屉；
- 提供最新 QNAP 局域网访问地址（`http://192.168.31.82:<port>/...`）供用户验收。
