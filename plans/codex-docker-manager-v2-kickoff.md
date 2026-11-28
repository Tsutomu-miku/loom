# Codex 实施手册 —「Docker 更新管理」插件 v2 重构（`hub-pack-nas`）

本手册指导 **Codex** 在独立插件包仓库 `../hub-pack-nas`（及必要时的核心微内核最小配合）中落地 [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) 定义的 `docker-manager` v2 架构，彻底解决 MoviePilot 升级事故暴露出的 6 类设计问题。

> **本地交付纪律**：
> - 继续在本地 `../hub-pack-nas`（及 `nas-hub` 的 `dev/pi-microkernel-plugins` 分支）开发与验证，**暂不合并 `main`、不创建 PR、不擅自建远端插件仓**；
> - 严守 `nas-ops` 红线：**绝不修改线上 `media`、`mihomo`、`debian-runtime` 等业务容器**；所有写操作、数据库迁移模拟、慢启动模拟、成对回滚验证全部在**隔离测试项目**中完成！

---

## 1. 必读真源

1. [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) — 本轮 v2 完整架构与协议真源
2. [`docs/11-docker-plugin-and-repo-split.md`](../docs/11-docker-plugin-and-repo-split.md) — 分仓边界、外部包安装器与人机分流审批规范
3. [`docs/06-security-and-nas-ops.md`](../docs/06-security-and-nas-ops.md) — QNAP `/tmp` 64MB 限制、代理防自锁与密钥零泄露约束

---

## 2. 分步实施清单（7 步）

### Step 1：合并宿主机双代理为单一 `deploy/nas-docker-agent.mjs`
在 `../hub-pack-nas/deploy/` 中以单一进程 `nas-docker-agent.mjs` 替代原有的 `docker-inventory-bridge.mjs` 与 `docker-update-executor.mjs`：
- 读取最小安全围栏配置 `agent-config.json`（`composeRoots`、`backupDir`、`backupAllowedRoots`、`backupExcludedPathPatterns`、`maxBackupSizeMb`、`maxBackupsPerService`、`registryProxy`、`selfLockContainers`、`defaultProtectedPatterns`）；
- 单一 Bearer Token 鉴权（恒定时间比对），支持：
  - `GET /v1/capabilities`
  - `GET /v1/inventory`（自动发现全部容器、Compose 文件路径、`Healthcheck` 配置、挂载卷列表及 `managed` / `unmounted_compose` / `standalone` / `host_locked` 分类，不再需要逐个服务写死到 `executor-config.json`！）
  - `POST /v1/registry/check`（统一走 `crane` + 可选代理，返回精确错误码：`timeout` / `proxy_unreachable` / `rate_limited` / `auth_required` / `platform_unavailable` / `local_only` / `pinned`）
  - `GET /v1/containers/:stack/:service/logs?tail=80`（脱敏读取容器最新日志 + `State.Health.Log` + `ExitCode`/`OOMKilled`/`RestartCount`）

### Step 2：实现独立镜像预拉取器（`stage_image`）与 Tag-Forward 切换引擎
- 实现 `POST /v1/images/stage` 与 `GET /v1/images/stage/:jobId`：
  - 严格校验目标 `targetImageId` 与 `manifestDigest`，支持 `proxy`（`crane pull` 到 `stateDir` 后 `docker image load`，严禁写 `/tmp`）和 `daemon` 两种模式；
  - 若本地已存在相同 `targetImageId`，直接秒级返回 `cached: true`；
  - 维护已预拉取镜像索引，供 `GET /v1/inventory` 与 `apply_update` 直接复用。
- **彻底废弃临时 `override.json` 覆写裸 `sha256`**：
  - 切换前：`docker image tag <currentImageId> nashub-backup/<stack>-<service>:<ts>-<shortOldId>`；
  - 若 Compose 声明的是 `repo:tag`：执行 `docker image tag <targetImageId> <declaredRepoTag>`；
  - 使用原始 Compose 文件集合执行 `docker compose ... up -d --no-deps --pull never --no-build --force-recreate <service>`；
  - 回滚时同样先恢复 `<declaredRepoTag>` 指向 `<currentImageId>` 再原生 Compose 重建，确保 Container Station / 命令行后续重部署零漂移。

### Step 3：实现配置卷一致性快照器与「成对回滚」引擎
- 实现 `POST /v1/backups`、`GET /v1/backups/:stack/:service` 与 `DELETE /v1/backups/:backupId`：
  - 严格校验每个待备份源路径必须落在 `backupAllowedRoots` 内、不命中 `backupExcludedPathPatterns`（如 `/share/share/video`、`/downloads`、`/media`、`/cache`），且源目录总大小 `<= maxBackupSizeMb`；
  - 一致性快照流程：短暂 `docker stop` 目标服务 → `tar -czf` 打包所选配置卷到 `backupDir/<stack>/<service>/<backupId>/volumes.tar.gz` → 计算 SHA256 并写入 `manifest.json`（含 `backupId`、`stack`、`service`、`oldImageId`、`declaredImage`、`volumes`、`archiveSha256`、`sizeBytes`）→ 若是独立备份则重启服务，若是 `apply_update` 联动则直接进入切换阶段（减少一次无谓重启！）；
  - 按 `maxBackupsPerService` 自动轮转清理最旧快照。
- 实现 `POST /v1/recover`：
  - `recheck_health`：按新宽限期（如 `extraWaitSec`）继续观察并重检当前容器健康，通过则置为 `succeeded`；
  - `paired_rollback`：校验快照 `manifest.json` 与 SHA256 → 停容器 → 保留当前故障现场副本到 `failed-attempt/` → 还原升级前数据快照 → 恢复 `<declaredRepoTag>` 指向旧镜像 → 原生 Compose 启动并验证健康 → 置为 `rolled_back`（`restore_mode: "paired_image_and_data"`）；
  - `accept_current`：管理员确认当前版本已恢复正常后结束 `needs_attention`；
  - `image_only_rollback`：仅在 `confirmImageOnlyRisk: true` 时放行，绝不自动触发。

### Step 4：实现自适应健康观测器（Adaptive Health Monitor）
- 计算基准窗口：`window = max(serviceProfile.minHealthWaitSec ?? 60, StartPeriod + Retries * Interval + Timeout)`；
- 支持无 Docker `Healthcheck` 服务的两类观测：可选 `customProbe`（HTTP/TCP）或 `livenessWindow`（默认 15s）；
- **快速失败**：遇到 `OOMKilled`、非 0 `ExitCode` 退出、`dead` 或 `RestartCount` 连续增长，立刻停止等待并记录精确原因；
- **区分慢启动与崩溃**：截止时若进程仍 `Running` 且 `Health === "starting"`，标记 `failureReason: "startup_timeout"`；
- **状态机失败策略**：
  - `stateless` → 自动回滚旧镜像并验证；
  - `stateful_with_backup` / `stateful_no_backup` → **绝不静默只降镜像**，进入 `needs_attention` 并保留现场供管理员原地决策。

### Step 5：升级 `docker-manager` Host 插件与 5 原语 Actions
- 在 `plugins/docker-manager/plugin.yaml` 与 `host.mjs` 中：
  - 配置精简为单一 `agent_url` + `agent_token`（脱敏 `x-secret: true`），移除分裂的 `docker_read_url` / `update_executor_url` / `registry_proxy` 双套配置；
  - 在插件隔离 KV 中持久化：
    - `global_settings`（默认拉取模式 `proxy` \| `daemon`、检查/拉取超时、全局保护名单）
    - `service_profiles`（单服务的保护开关、有状态类型、勾选的备份卷、自定义最小等待秒数、可选 HTTP 探针）
  - 暴露 5 个标准 Action（Web / CLI / MCP 统一可用）：`check_updates`、`stage_image`、`backup_service`、`apply_update`、`recover_service`，以及面向 L2 UI 的命名空间路由（`/settings`、`/service-profile`、`/backups`、`/logs`）。

### Step 6：重设计 `docker-manager` L2 Web UI（中英文双语同步）
按 [`docs/12-docker-manager-v2-architecture.md`](../docs/12-docker-manager-v2-architecture.md) 第五节实现：
- 顶部：`[全局设置]` `[预拉取已选]` `[更新已选]` `[检查更新]` + 项目/状态筛选；
- 服务表：显示有状态画像徽标、预拉取就绪徽标、精确检查失败原因 + 行内 `重试`、纳管状态（不隐身非 Compose / 未挂载服务）；
- 行内操作：`预拉取` / `更新`（或 `秒级更新`）/ `策略`（打开单服务策略与快照管理抽屉）；
- 更新确认弹窗：清晰呈现拉取状态（已预拉取 / 走代理拉取）、数据安全策略（将备份哪些卷 / 无快照黄警）、预计健康检查窗口；
- `needs_attention` 异常恢复闭环：行内醒目恢复栏直接提供 **`查看日志`**（原地展示脱敏容器日志与探针输出）、**`继续检查`**、**`成对回滚`**（仅存在快照时启用，明确展示快照时间与卷路径）与 **`保留当前版`**。

### Step 7：自动化测试与 QNAP 隔离实机演练
1. **单测与集成测试**（全部通过 `typecheck` / `lint` / `test` / `build`）：
   - Tag-Forward 切换后无 override 文件依赖且 `declaredRepoTag` 正确指向新镜像；
   - 有状态服务配置卷备份校验（拒绝越界根目录、拒绝媒体大目录、拒绝超 `maxBackupSizeMb`、自动轮转）；
   - **核心回归用例（复刻 MoviePilot 场景）**：
     - 场景 A（慢启动不误杀）：声明 `StartPeriod=8s` 的容器第 6 秒才就绪 → 顺利通过 `succeeded`；
     - 场景 B（数据库向前迁移 + 探针失败 → 成对回滚）：v1 容器写入 `schema_version=1`，v2 启动后将数据库迁移为 `schema_version=2` 随后探针失败 → 执行器**保留现场进入 `needs_attention`（绝不盲目降镜像）** → 在页面点击「查看日志」可见迁移日志 → 点击「**成对回滚**」后，**数据库恢复为 `schema_version=1` 且容器以 v1 启动并通过健康检查！**
     - 场景 C（先预拉取再秒级切换）：`stage_image` 完成后再点 `apply_update` 直接命中本地缓存秒切换；
     - 场景 D（无状态服务失败）：自动回滚旧镜像并验证健康。
2. **QNAP 局域网实机验收**：
   - 用干净的 `nas-hub` 微内核从更新后的独立本地 Git 仓库 `../hub-pack-nas`（+ `../hub-pack-subscriptions`）安装/更新插件包，连上单一的 `nas-docker-agent`（只读挂载 Container Station 的 `media`/`music` 等目录 + 隔离测试项目目录，**绝不修改线上 `media` 容器**）；
   - 用 Chromium 实测并附 4 张关键截图：
     1. **总览与自动发现页**：展示 `media` / `music` / 独立容器与隔离测试栈、有状态画像徽标与「全局设置」抽屉；
     2. **服务策略与预拉取态**：展示单服务策略抽屉（勾选配置卷备份、排除媒体目录、宽限期设置）与「✓ 镜像已预拉取」就绪态；
     3. **模拟迁移失败的 `needs_attention` 原地诊断态**：展示保留现场状态、原地脱敏容器日志与「继续检查 / 成对回滚 / 保留当前版」恢复栏；
     4. **成对回滚完成态**：展示在页面一键执行成对回滚后，数据快照与旧镜像同步恢复并健康运行；
   - 提供最新局域网访问链接、日志/停止命令，并说明如用户批准将一并清理早期历史预览容器（如 43020~43025）。
