# Codex 实施手册 —「Docker 更新管理」插件极简版瘦身重构（`hub-pack-nas`）

本手册指导 **Codex** 在独立插件包仓库 `../hub-pack-nas` 中，按 [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) 将上一轮过度复杂的 `docker-manager` v2 **大幅瘦身重构为极简版**，并补齐**独立容器（Container Station / `docker run`）统一更新与 `<原名>-prev` 留底手动切回**。

> **本地交付纪律**：
> - 继续在本地 `../hub-pack-nas`（及必要时的 `nas-hub` `dev/pi-microkernel-plugins` 分支）开发与验证，**暂不合并 `main`、不创建 PR、不擅自建远端插件仓**；
> - 严守 `nas-ops` 红线：**QA 演练绝不修改线上 `media`、`music`、`mihomo`、`debian-runtime` 或任何线上独立容器**！所有实际更新、模拟失败看日志、手动切回旧版的实操全部在**隔离测试容器**（1 个隔离 Compose 测试栈 + 1 个隔离独立测试容器）中完成；
> - **重要**：预览环境中的 `nas-docker-agent` 不再写死 `mutationRoots` 只读墙——线上 `media`、`music` 及独立容器在页面中应正常展示为可管理状态（并可在页面内开关保护，`mihomo` 默认开启保护），确保用户打开预览时看到的即真实可用体验，而 Codex 自动化/人工验证动作仅作用于隔离测试容器。

---

## 1. 必读真源

1. [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) — 本轮极简版完整架构与契约真源
2. [`docs/11-docker-plugin-and-repo-split.md`](../docs/11-docker-plugin-and-repo-split.md) — 分仓边界、外部包安装器与人机分流审批规范
3. [`docs/06-security-and-nas-ops.md`](../docs/06-security-and-nas-ops.md) — QNAP `/tmp` 64MB 限制、代理防自锁与密钥零泄露约束

---

## 2. 分步实施清单（6 步）

### Step 1：彻底清理 v2 过度设计代码（做减法，不留死代码）
在 `../hub-pack-nas`（`deploy/nas-docker-agent.mjs`、`plugins/docker-manager/` 及 L2 Web UI）中清理并移除：
- 配置卷 `tar.gz` 备份/快照体系（`/v1/backups`、`backupDir`、`backupAllowedRoots`、`backupExcludedPathPatterns`、`maxBackupSizeMb`、`maxBackupsPerService`、`manifest.json`、`failed-attempt/`、`paired_rollback`）；
- 自动回滚逻辑（任何超时/退出/不健康都不得自动强杀或降级）；
- 3 档有状态画像（`stateless` / `stateful_with_backup` / `stateful_no_backup`）、单服务策略抽屉（`service_profiles`）、自定义 HTTP/TCP 探针与单服务宽限期；
- 独立预拉取接口与按钮（`/v1/images/stage`、`stage_image`、`[预拉取]`、`[秒级更新]`）；
- 多状态恢复机（`needs_attention` 四按钮栏、`accept_current`、`image_only_rollback`、`recheck_health`）；
- 后台写死的 `mutationRoots` 只读墙与“独立容器只读”限制。
- **不实现**定时自动更新。

### Step 2：精简 `deploy/nas-docker-agent.mjs` 与统一发现（Compose + 独立容器）
- 配置精简为 `agent-config.json` 的 7 个字段：`stateDir`、`dockerBin`、`craneBin`、`composeRoots`（只读挂载即可）、`defaultProxyUrl`、`selfLockContainers`、`defaultProtectedPatterns`。
- 单一 Bearer Token 鉴权（恒定时间比对），提供 6 个极简接口：
  1. `GET /v1/capabilities`
  2. `GET /v1/inventory`：
     - 自动发现全部容器，分为 `sourceType: "compose"`（有 Compose 标签且对应 compose 文件可读并含该服务）与 `sourceType: "standalone"`（Container Station / `docker run` 等独立容器）；
     - 将 `${stateDir}/history.json` 中登记且已停止的 `<name>-prev` 留底容器自动收敛关联到父容器 `<name>` 的 `canRollback: true` + `previousVersion`，不重复占一行（若用户手工启动了 `<name>-prev` 使其 `running`，则正常显示）；
     - 实时核验 `oldImageId` / `<name>-prev` 是否仍存在于 Docker 以准确返回 `canRollback`；
     - 仅对命中 `selfLockContainers`（含 Agent 自身容器 ID）的容器返回 `selfLocked: true`。
  3. `POST /v1/registry/check`：统一走 `crane`（默认 `useProxy: true`，支持自定义 `proxyUrl` 并严格校验协议格式，通过子进程 env 传入绝不拼 shell），自动规范化省略 tag 的镜像为 `:latest`，返回精确状态与错误码。
  4. `POST /v1/updates` & `GET /v1/updates/:runId`（见 Step 3）。
  5. `POST /v1/rollback`（见 Step 4）。
  6. `GET /v1/containers/:targetKey/logs?tail=100`（脱敏容器尾日志 + `State.Health.Log` + `exitCode`/`oomKilled`/`restartCount`）。

### Step 3：实现代理拉取 + 永不删旧镜像 + Tag-Forward + 双路径切换
- **镜像拉取**：
  - 本地已存在同 `targetImageId` 直接复用跳过下载；
  - 默认走代理：`crane pull --platform <arch> <normalizedImage> <stateDir>/tmp/<runId>.tar`（严禁写 `/tmp`，默认超时 420s）→ `docker image load -i <tar>` → 校验 ID → `finally` 清理 `.tar`；
  - 关闭代理时直连拉取；
  - 切换前记下 `oldImageId` 并为旧镜像打可读标签 `<repo>:<tag>-prev`，**绝不调用 `docker rmi` / `prune`**；
  - Tag-Forward：`docker image tag <targetImageId> <repo>:<tag>`，**绝不生成 `override.json`**。
- **Compose 切换**：
  - 执行 `docker compose --project-directory <dir> -p <stack> -f <files...> up -d --no-deps --pull never --no-build --force-recreate <service>`；
  - 更新 `${stateDir}/history.json`（原子写入，`0600`）。
- **独立容器切换（Docker Engine Unix Socket API 克隆 + 改名 `<原名>-prev` 留底）**：
  - 通过 `/var/run/docker.sock` HTTP API 读取原容器与旧镜像配置，落盘克隆规格到 `${stateDir}/standalone/<name>.json`（`0600`，绝不把 `Env` 打进日志）；
  - 完整保留 `Config`（含 `Env`、`com.qnap.qcs.*` 标签等）、`HostConfig`（挂载卷、端口、重启策略、设备/权限、资源限制等）和全部自定义网络及别名；
  - **关键避坑**：对比旧容器与旧镜像的 `Entrypoint` / `Cmd`（以及 `Healthcheck`），仅在用户显式覆盖过时才保留，否则跟随新镜像默认入口；`Hostname` 等于旧容器 12 位短 ID 时不硬拷贝；
  - 停止旧容器 → 若存在已停止的旧 `<name>-prev` 容器先删除该旧容器外壳（保留镜像；若 `<name>-prev` 正在运行则报错拒覆）→ 将旧容器改名为 `<name>-prev` → 用原名 `<name>` 和推进后的 `<repo>:<tag>` 创建新容器（若 `create` 本身直接报错，立刻把 `<name>-prev` 改回原名并重启兜底）→ 挂载其余自定义网络 → 启动新容器；
  - 更新 `${stateDir}/history.json`（记录 `prevContainerName: "<name>-prev"`）。

### Step 4：实现只读观测（绝不自动回滚）与手动「切回旧版」
- **更新后只读观测**：
  - 无 `Healthcheck` 观察 10~15 秒保持 `running` → `updated`；
  - 有 `Healthcheck` 轮询至 `healthy` 即返回 `updated`，超时仍 `starting` → 返回 `starting`（保留现场不干预）；
  - 遇到 `exited` / `dead` / `OOMKilled` / `unhealthy` → 立即结束观测并返回 `check_logs` + 脱敏尾日志；
  - **严禁自动回滚！**
- **手动切回旧版（`POST /v1/rollback`）**：
  - Compose：校验 `oldImageId` 存在 → `docker image tag <oldImageId> <declaredRepoTag>` → 原生 `docker compose up -d --no-deps --pull never --no-build --force-recreate <service>`；
  - 独立容器：校验 `<name>-prev` 存在 → 停止并删除当前新容器 `<name>`（不删镜像）→ 同步把 `<declaredRepoTag>` 指回 `oldImageId` → 将 `<name>-prev` 改回 `<name>` 并 `start` → 清理 `history.json` 中的 `prevContainerName`。

### Step 5：精简 Host 插件（3 个 Actions）与一屏极简 L2 Web UI（中英文同步）
- `plugins/docker-manager/plugin.yaml` 与 `host.mjs`：
  - 配置精简为 `agent_url` + `agent_token`；
  - KV 仅存一份 `settings`（`useProxy` 默认 `true`、`proxyUrl`、`pullTimeoutSec` 默认 `420`、`protectedTargets` 默认自动保护 `mihomo`/`clash`）；
  - 仅暴露 3 个 Actions：`check_updates`（`read`）、`apply_update`（`confirm`）、`rollback_previous`（`confirm`），保留人类页面原地确认 / AI 走审批队列机制。
- L2 Web UI（中英文双语同步）：
  - 顶部：`[检查更新]`、`[批量更新 (N)]`、`[设置]`（轻量弹窗：代理开关 + 代理地址 + 超时 + 一键保护管理）+ 状态/来源筛选与搜索；
  - 列表按 Compose 项目与「独立容器 / Standalone」分组展示，**无“只读”墙**；每行直接提供：勾选框、来源标签、运行态、更新状态、**行内保护开关**（防自杀项锁定不可改）、**`[更新]`**、**`[查看日志]`**、**`[切回旧版]`**（只要 `canRollback === true` 即显示）；
  - 更新确认弹窗简洁明了（展示镜像、代理开关状态、说明「保留旧镜像/旧容器 `-prev`，失败不自动回滚」）；
  - 批量更新顺序执行，逐行实时更新 4 步进度与结果。

### Step 6：自动化测试与 QNAP 隔离实机演练
1. **自动化测试**（全部通过 `typecheck` / `lint` / `test` / `build`）：
   - Compose 容器：代理拉取 + 保留旧镜像（`<repo>:<tag>-prev` 未删除）+ Tag-Forward（零 `override.json`）+ 模拟新版本启动异常时**绝不自动回滚**保留现场 + 查看脱敏日志 + 手动点「切回旧版」恢复旧镜像并正常运行；
   - 独立容器：完整克隆 `Env` / 卷挂载 / 端口 / `com.qnap.qcs.*` 标签 / 自定义网络，验证默认 `Entrypoint`/`Cmd` 自动跟随新镜像、显式覆盖的 `Cmd` 被保留；旧容器改名 `<name>-prev` 留底（且列表中收敛不刷屏）；模拟新版失败保留现场 + 手动「切回旧版」将 `<name>-prev` 改回原名启动恢复；
   - 代理开关切换（走代理 vs 直连）、`proxyUrl` 校验、防自杀锁拦截、UI 保护名单开关持久化与批量顺序更新。
2. **QNAP 局域网实机验收**：
   - 用干净的 `nas-hub` 微内核从更新后的独立本地 Git 仓库 `../hub-pack-nas`（+ `../hub-pack-subscriptions`）安装并启动新版局域网预览，连接精简后的单一 `nas-docker-agent`；
   - **严禁改动线上 `media` / `music` / 线上独立容器**，在 QNAP 上用 **1 个隔离 Compose 测试栈 + 1 个隔离独立测试容器**（配合隔离本地 Registry）跑通全流程：
     1. 自动发现真实 `media`、`music` 与真实独立容器（如 `metube` / `jackett-1` / `yacd-1` 等），且均显示为可管理、可在行内开关保护（`mihomo` 默认受保护，`nas-hub`/`nas-docker-agent`/`debian-runtime` 防自杀锁定）；
     2. 隔离 Compose 测试容器走更新 → 模拟启动异常不自动回滚 → 行内「查看日志」可见脱敏日志 → 点「切回旧版」恢复旧镜像；
     3. 隔离独立测试容器走更新 → 验证保留 `<name>-prev` 留底容器与卷/网络/标签一致 → 点「切回旧版」恢复 `<name>-prev` 并启动通过；
   - 核对部署前后线上 `media` 容器 ID 与启动时间均未改变；
   - 用 Chromium 实测并附 3~4 张关键截图（统一发现列表含 Compose 与独立容器 + 代理与保护设置、异常保留现场与脱敏日志、手动切回旧版完成态），提供局域网访问链接、日志与停止命令。
