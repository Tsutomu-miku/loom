# Codex 实施手册 — 个人插件统一单仓与 DSH 风格 GitHub 源码直装

本手册指导 **Codex** 按 [`docs/13-single-repo-and-github-url-install.md`](../docs/13-single-repo-and-github-url-install.md) 完成两件事：
1. 在 `nas-hub` 核心与 Web 控制台中落地 **DSH 风格「直接粘贴 GitHub 源码链接即可解析、预览、安装、更新、卸载插件」**（同时支持单插件子目录链接、整仓多插件勾选安装、Pack 兼容以及私有 GitHub 仓库安全鉴权）；
2. 创建并推送个人插件统一单仓 **`Tsutomu-miku/nas-hub-plugins`**（将现有 `docker-manager`、`nas-status`、`subscriptions` 合并进去），并将 QNAP `debian-runtime` 上常驻运行的 `nas-hub` 平滑升级与迁移，确保**零数据丢失、线上业务容器零干扰**。

> **安全与运维纪律**：
> - 严守 `nas-ops` 红线：**绝不重启或修改 `media`、`music`、`mihomo` 等线上业务容器**；
> - 绝不在任何日志、注释、Commit、评论或 `profile.yaml` 中打印或泄露 `github.token`、`admin.token`、`tool-config.json` 密钥；
> - 先完整跑通自动化测试（`typecheck` / `lint` / `test` / `build`），再更新 QNAP 常驻服务并用浏览器实测验证。

---

## 1. 必读真源

1. [`docs/13-single-repo-and-github-url-install.md`](../docs/13-single-repo-and-github-url-install.md) — 本轮单仓结构、URL 解析器、私有仓鉴权与 DSH 风格安装交互真源
2. [`docs/10-microkernel-and-plugin-system.md`](../docs/10-microkernel-and-plugin-system.md) — 微内核插件协议与 UI Slots
3. [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) — 当前极简版 `docker-manager` 规范（迁移到单仓时保持其功能与极简契约完整）

---

## 2. 分步实施清单（6 步）

### Step 1：扩展 `profile.schema.json` 与核心类型，支持受管独立插件与 `subpath`
- 更新 `specs/profile.schema.json` 与 `control-plane/src/kernel/types.ts`：
  - `packs[]` 增加可选 `subpath`（严格相对路径约束，拒绝 `..` / 前导 `/`）；
  - `plugins[]` 增加可选 `source_type`（`"local" | "git"`）、`ref`、`subpath`、`commit`、`installed_at`；
- 更新 `control-plane/src/kernel/kernel.ts`：
  - 独立插件支持从 `<data>/installed-plugins/<id>/<commit>/` 加载；对受管独立插件以 `plugin.yaml` 的 `id === entry.id` 校验，不再错误要求末级目录名（`<commit>`）等于 `id`；
  - 为独立插件加载可选的 `locales/en.json`（与 Pack 机制一致），在 `listPlugins()` 与 `uiManifest()` 中返回 `translations`（并对 `human_admin` 在 `GET /api/v1/plugins` 返回 `source`, `source_type`, `ref`, `subpath`, `commit`, `installed_at`）。

### Step 2：实现 GitHub 源码链接解析器与通用来源安装器（`source-installer.ts`）
在 `control-plane/src/kernel/` 中演进 `pack-installer.ts`（或拆出 `source-resolver.ts` + `source-installer.ts`）：
- **统一链接解析（支持 7 类常见粘贴格式）**：
  - `https://github.com/<owner>/<repo>`（含可选 `.git`、尾斜杠、无害 `?query`/`#hash`）
  - `https://github.com/<owner>/<repo>/tree/<ref>[/<subpath>]`（**通过 `git ls-remote --heads --tags` 最长前缀匹配正确拆分含 `/` 的分支名与子目录**，40 位 SHA 直接识别为 commit）
  - `https://github.com/<owner>/<repo>/blob/<ref>/<subpath>/<file>`（自动剥离末段文件名定位至所在目录）
  - `github:<owner>/<repo>[/<subpath>][#<ref>]`
  - `git+https://...[#ref]`、`ssh://...`、`git@github.com:owner/repo.git`
  - 本地绝对路径与 `file://` URL
  - 严格拒绝内嵌明文凭据（`https://user:pass@...`）与越界 `subpath`；
- **私有 GitHub 仓安全鉴权与代理透传**：
  - 在 `control-plane/src/config.ts` 增加可选 `githubToken`（支持 `NASHUB_GITHUB_TOKEN_FILE` / `NASHUB_GITHUB_TOKEN`，注册进 `Redactor`）；
  - 拉取 `https://github.com/...` 且存在 `githubToken` 时，通过临时 `GIT_ASKPASS` 脚本读取环境变量注入凭据（绝不拼进 URL/CLI 参数，调用完在 `finally` 中删除临时脚本）；
  - 透传 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`（支持可选 `NASHUB_GIT_PROXY` 覆盖）；
  - 将常见 Git 错误归类返回清晰提示（私有仓鉴权失败 / GitHub 网络超时 / 路径或分支不存在 / 清单无效）；
- **实现 `inspect`（只读预览）与 `install` / `update` / `uninstall`**：
  - `inspect(input, ref?)`：浅拉取并识别 `kind: "plugin"`、`kind: "pack"` 或 `kind: "collection"`（扫描 `plugins/*/plugin.yaml`、`*/plugin.yaml` 及 `packs/*/pack.yaml`），标明每项是否已安装与当前 commit，完成后立刻清理临时目录；
  - `installSource(input, ref?, selectedSubpaths?)`：支持单插件直装、多插件单仓单次克隆批量原子安装、以及 Pack（含子目录 Pack）安装；
  - `updatePlugin(id)`：按已记录 `source` + `ref` + `subpath` 拉取更新，保留 `enabled` 与 `config` 及插件 KV/数据目录，激活失败自动回退；
  - `uninstallPlugin(id)`：停用 `dispose`、清理 `profile.yaml` 与 `installed-plugins/<id>`，保留用户 KV/数据目录。

### Step 3：暴露控制面 HTTP API（`control-plane/src/kernel/http.ts`）
新增以下 `human_admin` 端点并保持原有 Pack 接口向后兼容：
- `POST /api/v1/sources/inspect`（入参 `{ input, ref? }`）
- `POST /api/v1/sources/install`（入参 `{ input, ref?, selected_subpaths? }`）
- `POST /api/v1/plugins/:id/update`
- `DELETE /api/v1/plugins/:id`
- 并在 `deploy/qnap/workbench.sh` 中增加对 `$root/secrets/github.token` 的可选检测导出（文件存在可读时自动设置 `NASHUB_GITHUB_TOKEN_FILE`）。

### Step 4：升级 Web 侧栏分组、插件词典与 DSH 风格「添加插件」弹窗（中英文同步）
- `web/src/locale.tsx` 与 `web/src/workspace-navigation.ts`：
  - 支持读取独立插件自身 `translations.en`（优先插件词典，其次 Pack 词典）；
  - 侧栏分组优先使用 `slot.group`（再回退 Pack 名或 `个人插件 / Personal Plugins`），保证从单仓安装的独立插件在侧栏依然分组整齐、双语完整；
- `web/src/plugins-view.tsx` 与 `web/src/api.ts`、`web/src/translations.ts`：
  - 顶部主按钮改为 **`+ 添加插件`**，弹窗升级为 **DSH 风格两步闭环**：
    1. **Step 1**：单一粘贴输入框 + 折叠式「安装示例」（支持一键填入仓库根 / 单插件子目录链接 / 本地路径）+ **`[解析来源]`**；
    2. **Step 2**：按解析结果展示单插件卡片 / 多插件勾选列表（默认勾选未安装项，已装项显示状态）/ Pack 卡片 + **`[确认安装]`** / **`[安装所选 (N)]`**；报错展示清晰中文/英文诊断与返回重试；
  - 独立插件卡片展示来源徽标（`Git · main@a1b2c3d · plugins/docker-manager`）与 **`[启用/停用]`**、**`[检查并更新]`**、**`[卸载]`** 按钮；无已装 Pack 时不显示空的「插件包」区块。

### Step 5：创建个人插件统一单仓 `Tsutomu-miku/nas-hub-plugins`
- 在 GitHub 创建（或同步推送到）统一个人插件仓库 **`Tsutomu-miku/nas-hub-plugins`**（保持与现有个人仓库一致的可见性，默认分支 `main`）；
- 将当前 `hub-pack-nas`（`docker-manager`、`nas-status` 及 `deploy/nas-docker-agent.mjs`）和 `hub-pack-subscriptions`（`subscriptions`）完整整合进 `plugins/docker-manager`、`plugins/nas-status`、`plugins/subscriptions` 与 `deploy/`：
  - 保持 3 个插件的 `id` 完全不变（`docker-manager`、`nas-status`、`subscriptions`）；
  - 为每个插件补充自包含的 `locales/en.json` 以及 `plugin.yaml` 中清晰的 `ui.slots[].group`（如 `NAS 运维`、`生活账单`）；
  - 确保单仓自身测试与 `README.md` 完整清晰（含「如何新增一个个人插件并粘贴链接安装」的简明示例）。

### Step 6：自动化测试、合入 `main` 与 QNAP 常驻工作台无缝迁移验收
1. **自动化测试**（全部通过 `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build`）：
   - URL 解析单测：GitHub 根链接、`/tree/main/plugins/foo`、`/blob/main/plugins/foo/plugin.yaml`、含 `/` 的分支名 `feat/a/b`、40 位 SHA、`github:owner/repo`、SSH、本地路径、拒绝带明文凭据 URL 与 `..` 越界路径；
   - 集成测试：使用本地临时 Git 仓模拟多插件单仓——测试 `inspect`（单插件 / 多插件集合 / Pack）、单插件直装、多插件勾选批量安装、插件单条更新（含保留 `config`/KV 与失败回滚）、独立插件卸载（保留业务数据）、以及 `GIT_ASKPASS` 鉴权路径不泄露 Token。
2. **推送与合入 `main`**：
   - 将 `nas-hub` 变更合入 `main` 并推送至 `Tsutomu-miku/nas-hub`；确认 `Tsutomu-miku/nas-hub-plugins` 的 `main` 分支已推送。
3. **QNAP 常驻工作台平滑升级与实机验证**（`http://192.168.31.82:3081/`）：
   - 备份当前 `/home/node/workspaces/nas-hub-service/data/profile.yaml`；
   - 部署新版 `nas-hub` release 到常驻工作台，按需配置 `$root/secrets/github.token`（`0600`，严禁打印），确认 `debian-runtime` 走 `mihomo` 代理可正常鉴权拉取 `Tsutomu-miku/nas-hub-plugins`；
   - **真实演示 DSH 风格粘贴 GitHub 源码链接安装**：将常驻工作台从旧的 2 个本地 Pack 迁移为直接从 `https://github.com/Tsutomu-miku/nas-hub-plugins`（单仓链接与子目录链接）安装的 `docker-manager`、`nas-status`、`subscriptions` 三个独立插件；
   - 验证：
     - 已有订阅数据与 `docker-manager` 保护/代理设置与 `nas-docker-agent` 连通性 **100% 完好无损**；
     - 侧栏分组、中文/英文切换正常；
     - 线上 `media` 容器 ID 与启动时间零变化；
     - 用 Chromium 实测并附 2~3 张关键截图（粘贴 GitHub 链接解析预览单仓插件列表、安装后插件管理页展示 Git 子目录来源与更新/卸载按钮、侧栏分组与插件正常运行状态），汇报各仓库最新提交链接。
