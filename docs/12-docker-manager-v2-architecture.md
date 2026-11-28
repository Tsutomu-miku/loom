# 12.「Docker 更新管理」插件 v2 架构重规划（`hub-pack-nas`）

> **背景**：在 QNAP 实机升级 `movie_pilot_v3`（3.2.9 → 3.2.16）时，v0.4.x 插件暴露出系统性设计缺陷——镜像刚启动到第 46 秒即被固定 45 秒窗口强杀回滚，回滚只切回了旧镜像却没有同步恢复已被 3.2.16 迁移的 SQLite 数据库，导致业务后端瘫痪；同时还暴露出配置三处分裂、Compose 镜像漂移、大镜像拉取黑盒超时、异常后页面无法恢复等结构性问题。
>
> 本文档彻底重构 `hub-pack-nas` 内的 `docker-manager` 插件，使其真正成为**安全、可观测、可恢复、页面内一站式可控**的 NAS Docker 更新管理插件。

---

## 一、v0.4.x 核心设计缺陷复盘（6 大根因）

| 序号 | 现状问题（v0.4.x 代码实况） | 实际后果 | v2 根治方案 |
| --- | --- | --- | --- |
| **1. 假备份 + 盲回滚** | `backing_up` 只存了 Compose JSON 和 `docker image tag`，未备份配置/数据库卷；事后用 `mayHaveWritableData()` 一刀切禁用全部有状态容器回滚 | 95% NAS 容器都有可写卷，要么盲降镜像搞炸数据库，要么彻底丧失回滚能力 | 引入 **3 档服务更新画像** + **配置卷一致性快照（排除媒体大目录）** + **成对回滚（旧镜像 + 升级前数据快照）**，严禁“只降镜像不回数据” |
| **2. 裸 `sha256` Override 污染与 Tag 漂移** | 用临时 `run_*.override.json` 把镜像覆写成裸 `sha256:...`；`crane pull` 导入后未推进原始 `repo:tag` | 升级后容器变成无 tag 孤儿，下次在 Container Station 或命令行正常重启/重部署会静默退回旧镜像 | **Tag-Forward 协议**：旧镜像打可追溯备份 tag → 原始 `repo:tag` 原子指向新镜像 → 用原始 Compose 重建，零 override 残留 |
| **3. 僵化健康检查 + 启动黑盒** | 早期硬编码 45s 强杀慢启动容器；多数 NAS 容器（qBittorrent / IYUU / Alist 等）根本无 Docker `Healthcheck`；等待期看不到容器日志 | 首次迁移/慢启动被误判失败；失败后用户不知道卡在哪一步 | **自适应健康观测**：尊重 Docker `Healthcheck` + 支持服务自定义宽限期与 HTTP/TCP 探针 + 容器崩溃快速失败 + **脱敏启动日志实时展示** |
| **4. 宿主机双代理冗余 + 配置三处分裂** | 宿主机同时跑 `docker-inventory-bridge` 与 `docker-update-executor`（双容器/双密钥/双配置）；`plugin.yaml`、`executor-config.json`、插件 KV 三处各自存范围、代理和保护名单 | 每次加栈都要改宿主机 JSON 并重启执行器；检查与拉取走两套不同代理配置 | 合并为**单一 `nas-docker-agent`**；宿主机只配置最小安全围栏（Compose 根目录白名单 + 备份根目录 + 防自杀列表），**业务策略 100% 页面内管理** |
| **5. 900 秒黑盒单步 Action + 无恢复闭环** | 把拉取、备份、切换、验证耦合在一个大动作里；进入 `recovery_required` 后页面没有任何恢复按钮 | 大镜像拉取 4~5 分钟极易超时重来；出事后只能 SSH 手工救火 | 拆分为 **5 个可拆可合的原语**：`check_updates` / `stage_image`（预拉取）/ `backup_service` / `apply_update` / `recover_service`（原地看日志、重检、成对回滚、确认保留） |
| **6. 检查与拉取工具链分裂** | 检查用 `docker buildx imagetools`（硬编码 11s 超时、报错笼统为 `registry_read_failed`），拉取又混用 `crane` 和 `docker pull` | 经常误报失败且看不清是代理不通、超时还是限流 | 统一由 `nas-docker-agent` 使用单一 Registry/镜像客户端（`crane` + 统一代理配置），输出精确错误码与耗时 |

---

## 二、v2 总体架构：单一 Host Agent + 5 原语状态机

```mermaid
flowchart LR
  subgraph Core["nas-hub 微内核（无 docker.sock）"]
    UI["docker-manager L2 Web UI<br/>(一屏闭环 + 策略抽屉 + 恢复栏)"]
    Host["docker-manager Host 插件<br/>(KV 策略真源 + 5 原语 Actions)"]
    UI <--> Host
  end

  subgraph HostAgent["宿主机单一代理：nas-docker-agent"]
    API["受控语义 HTTP API<br/>(单一 Bearer Token + 最小安全围栏)"]
    Disc["自动拓扑发现<br/>(Docker Engine + Compose Labels)"]
    Fetch["统一镜像器<br/>(crane 检查/预拉取 + Tag-Forward)"]
    Snap["配置卷快照器<br/>(排除媒体大目录 + Manifest 校验)"]
    Exec["切换与自适应健康观测<br/>(Compose up + 脱敏日志 + 恢复)"]
    API --> Disc & Fetch & Snap & Exec
  end

  Host -- "HTTPS/HTTP + Token" --> API
  Exec --> Docker["QNAP Docker Engine & Compose"]
  Fetch -. "可选 NAS 代理 (mihomo)" .-> Reg["Container Registries"]
```

### 安全边界铁律（保持不变）
1. **`nas-hub` 控制面与 AI Agent 容器绝不挂载 `docker.sock`**；只有 `nas-docker-agent` 持有最小范围宿主机权限。
2. **宿主机硬编码防自杀围栏**：`nas-docker-agent` 拒绝修改自身、`nas-hub` 控制面容器、`debian-runtime`（AI 运行时）以及未挂载到白名单根目录之外的任何 Compose 路径。
3. **QNAP `/tmp` 零写入**：镜像导出包、临时快照归档一律落在 `stateDir`（位于 `~/workspace/...` 或持久卷），并在 `finally` 中清理。
4. **日志强制脱敏**：所有返回给控制面与前端的容器启动日志自动过滤常见 Token / Cookie / Password / `API_TOKEN` / `GITHUB_TOKEN` 模式，绝不泄露密钥。
5. **人机分流审批不变**：AI Agent 调用写/恢复动作始终强制进 `pending_approval`；人类管理员在页面确认后携带 `confirmed: true` 原地执行并记入 SQLite 审计。

---

## 三、宿主机单一代理：`nas-docker-agent` 契约

将原有 `docker-inventory-bridge.mjs` 与 `docker-update-executor.mjs` 合并为 **`deploy/nas-docker-agent.mjs`**（单一进程/容器、单一配置文件、单一 Token）。

### 3.1 最小宿主机围栏配置（`agent-config.json`）

宿主机不再硬编码每个业务服务；新增 Compose 项目时只需其位于授权根目录内即可自动被发现：

```json
{
  "stateDir": "/state",
  "dockerBin": "/usr/local/bin/docker",
  "craneBin": "/state/tools/crane",
  "composeRoots": [
    "/share/CACHEDEV1_DATA/.qpkg/container-station/data/application",
    "/share/homes/tsutomu/workspace/fixtures"
  ],
  "backupDir": "/state/backups",
  "backupAllowedRoots": [
    "/share/Container",
    "/share/homes/tsutomu/workspace/fixtures"
  ],
  "backupExcludedPathPatterns": [
    "/share/share/video",
    "/downloads",
    "/media",
    "/cache",
    "/tmp"
  ],
  "maxBackupSizeMb": 512,
  "maxBackupsPerService": 3,
  "registryProxy": "http://mihomo:7890",
  "selfLockContainers": ["nas-hub", "nas-docker-agent", "debian-runtime"],
  "defaultProtectedPatterns": ["mihomo", "clash"]
}
```

### 3.2 REST API 契约

| 接口 | 用途 | 关键输入 / 输出 |
| --- | --- | --- |
| `GET /v1/capabilities` | 汇报代理运行态能力 | `proxyAvailable`、`composeRoots`、`backupEnabled`、`stateDirFreeMb`、`agentVersion` |
| `GET /v1/inventory` | 自动发现宿主机全部容器与元数据 | 每个容器返回：`stack`、`service`、`container`、`image`、`imageId`、`state`、`healthStatus`、`healthcheck`（含 `startPeriodSec`/`intervalSec`/`retries`/`timeoutSec`）、`composeFiles`、`mounts`（区分 `rw` 配置卷与排除的媒体/缓存卷）、`managementStatus`（`managed` \| `unmounted_compose` \| `standalone` \| `host_locked`）、`stagedImageId?`、`pendingAttentionRunId?` |
| `POST /v1/registry/check` | 统一检查镜像远端摘要 | 入参 `{ items: [{ stack, service, image, localImageId }], pullMode: "proxy" \| "daemon", timeoutMs? }`；统一走 `crane`（或 Registry HTTP），返回精确状态与错误码（`timeout` / `proxy_unreachable` / `rate_limited` / `auth_required` / `platform_unavailable` / `local_only` / `pinned`） |
| `POST /v1/images/stage` & `GET /v1/images/stage/:jobId` | 异步预拉取目标镜像到本地并校验 Digest | 不碰线上容器！返回实时阶段 `resolving` → `downloading` → `importing` → `verified` \| `failed`，记录耗时与本地 `targetImageId`；已存在同 ID 镜像时秒返回 `cached: true` |
| `POST /v1/backups` & `GET /v1/backups/:stack/:service` | 创建/列出服务配置卷快照 | 支持 `mode: "stop_and_archive"`（短暂停服保证 SQLite 等文件一致性 → `tar.gz` 打包白名单内的配置卷 → 立即重启）或可选只读/钩子快照；写入 `manifest.json`（含 `backupId`、时间、原镜像 ID、卷路径映射、压缩包 SHA256、体积）并自动轮转保留最近 `maxBackupsPerService` 份 |
| `POST /v1/updates` & `GET /v1/updates/:runId` | 执行受控切换与自适应健康观测 | 入参含 `stack`, `service`, `currentImageId`, `targetImageId`, `manifestDigest`, `pullMode`, `serviceProfile`（状态档位、备份卷列表、最小宽限期、可选 HTTP/TCP 探针、失败策略）；返回实时阶段、探针详情、快照 ID、错误详情 |
| `POST /v1/recover` | 对 `needs_attention` 服务执行人工可控恢复 | 入参 `{ runId, action: "recheck_health" \| "paired_rollback" \| "accept_current" \| "image_only_rollback", extraWaitSec?, confirmImageOnlyRisk?: boolean }` |
| `GET /v1/containers/:stack/:service/logs?tail=80` | 读取脱敏后的容器启动日志与最新 Healthcheck 输出 | 返回 `{ lines: string[], healthLog: string[], containerState, exitCode, oomKilled, restartCount }` |

---

## 四、核心机制详设（根治 MoviePilot 类故障）

### 4.1 有状态服务 3 档画像（自动识别 + 页面可配）

插件根据 `GET /v1/inventory` 的挂载卷信息，为每个纳管服务自动推断默认画像，用户可在页面的 **「服务策略」** 抽屉中随时调整（存入插件 KV）：

| 画像类型 | 自动识别规则 | 升级前行为 | 验证失败时行为 |
| --- | --- | --- | --- |
| **`stateless`（无状态）** | 无任何 `RW=true` 的 bind/volume 挂载 | 仅备份旧镜像 tag + Compose 快照 | **自动回滚**（Tag 复原 + Compose 重建 + 校验健康） |
| **`stateful_with_backup`（有状态·已配快照）** | 有 `RW=true` 挂载且至少勾选 1 个在 `backupAllowedRoots` 内、非媒体排除路径的配置卷（如 `/share/Container/movie-pilot-v3/config`） | 切换前先执行配置卷一致性快照（停服打包 → 记录 `RestoreManifest`），校验包体积 `<= maxBackupSizeMb` 且磁盘空间充足 | **严禁静默裸降镜像！** 立即进入 `needs_attention` 保留现场，页面原地提供：`继续观察重检` / `成对回滚（旧镜像 + 升级前快照）` / `确认保留当前版` |
| **`stateful_no_backup`（有状态·未开快照）** | 有 `RW=true` 挂载但用户关闭快照，或卷不在备份白名单内 | 确认弹窗**显式标黄警告**「未开启数据快照，升级后若发生数据库迁移将无法自动回滚」 | **保留现场**进入 `needs_attention`，页面提供 `查看日志` / `继续观察重检` / `确认保留当前版`（仅在用户二次勾选高风险确认后才允许 `image_only_rollback`） |

> **关键细节（防止误打包几 TB 媒体库）**：自动推断候选备份卷时，默认只勾选挂到 `/config`、`/data`、`/app/data`、`/opt/*/data` 等小体积配置路径且位于 `backupAllowedRoots` 下的卷；自动排除 `backupExcludedPathPatterns`（如 `/share/share/video`、`/downloads`、`/media`、`/cache`），且打包前预检源目录大小超过 `maxBackupSizeMb` 则拒绝并提示用户精确选卷。

### 4.2 零 Override 漂移的「Tag-Forward」切换与成对回滚协议

彻底废弃 `run_<id>.override.json` 覆写裸 `sha256` 的做法：

1. **安全留底旧镜像**：
   `docker image tag <currentImageId> nashub-backup/<stack>-<service>:<YYYYMMDDHHmmss>-<shortOldId>`
2. **预拉取并校验目标镜像**：
   若本地尚未缓存 `targetImageId`，按 `pullMode` 拉取并校验 `inspect.Id === targetImageId`（大文件临时 tar 放 `stateDir`，绝不碰 `/tmp`）。
3. **（有状态且启用快照时）创建升级前一致性快照**：
   停止单服务容器 → 打包选定配置卷至 `backupDir/<stack>/<service>/<backupId>/volumes.tar.gz` 并计算 SHA256 → 写 `manifest.json`。
4. **原子推进声明 Tag 并用原生 Compose 重建**：
   - 若服务在 Compose 中声明为 `repo:tag`（如 `jxxghp/moviepilot-v2:latest`）：执行 `docker image tag <targetImageId> <declaredRepoTag>`；
   - 执行原生 Compose：`docker compose --project-directory <dir> -p <stack> -f <composeFiles...> up -d --no-deps --pull never --no-build --force-recreate <service>`；
   - 完成后容器与基础 `docker-compose.yml` **100% 保持一致**，未来在 Container Station 或 CLI 重建不会发生任何版本退化！
5. **成对回滚（`paired_rollback`）步骤**：
   - 校验目标 `backupId` 的 `manifest.json` 与压缩包 SHA256 完整；
   - 停止当前异常容器；
   - 将当前故障期的数据卷先移存/快照一份到 `backupDir/<stack>/<service>/<backupId>/failed-attempt/`（防止误操作丢数据）；
   - 将升级前快照精确还原回原配置卷路径；
   - 将 `<declaredRepoTag>` 通过 `docker image tag <currentImageId> <declaredRepoTag>` 恢复指向旧镜像；
   - 原生 Compose `up -d --no-deps --pull never --no-build --force-recreate <service>` 启动并跑健康检查；验证通过后标记 `rolled_back`（`restore_mode: "paired_image_and_data"`）。

### 4.3 自适应健康观测（Adaptive Health Monitor）

- **时间窗口计算**：
  - 声明了 Docker `Healthcheck`：`window = max(serviceProfile.minHealthWaitSec ?? 60, StartPeriod + Retries * Interval + Timeout)`；
  - 未声明 Docker `Healthcheck`：若配置了 `customProbe`（HTTP `GET` 期望状态码 / TCP 端口连通），按 `customProbe` 验证（默认宽限 `serviceProfile.minHealthWaitSec ?? 30`）；否则执行 `livenessWindow`（默认 15s）进程稳定性观察。
- **快速失败（Fast-Fail）**：等待期间每秒轮询容器状态，一旦检测到 `OOMKilled === true`、`State.Status === "exited"`（非 0 退出码）、`State.Status === "dead"` 或 `RestartCount` 增长超过 1 次，立即结束等待并记录精确失败原因（`container_exited` / `oom_killed` / `crash_loop`），不必傻等满窗口。
- **慢启动区分**：若超时截止时容器仍 `Running` 且 `Health.Status === "starting"`，失败原因明确标记为 **`startup_timeout`**（而非笼统的 `health_check_failed`），引导用户先看启动日志再决定「继续等待 60s 重检」还是「成对回滚」。

---

## 五、插件 Actions 与页面内交互（v2）

### 5.1 5 个正交 Action（同时暴露给 Web / CLI / MCP）

| Action ID | 风险 | 作用 |
| --- | --- | --- |
| `check_updates` | `read` | 发现并检查容器远端更新状态，返回精确错误码、已预拉取状态、有状态卷画像与纳管状态 |
| `stage_image` | `write` | 预拉取目标镜像到本地并校验 Digest（不动运行中容器，可安全提前批量拉取） |
| `backup_service` | `confirm` | 为指定有状态服务创建升级前配置卷快照（独立可调用，也由 `apply_update` 自动联动） |
| `apply_update` | `confirm` | 按服务策略执行切换（自动复用已预拉取镜像 + 按画像备份 + Tag-Forward 重建 + 自适应验证） |
| `recover_service` | `confirm` | 对 `needs_attention` 服务执行 `recheck_health` / `paired_rollback` / `accept_current` / `image_only_rollback` |

### 5.2 页面内一站式 UX 升级（中英文同步）

1. **顶部栏与全局设置抽屉**：
   - 按钮区：`[全局设置]` `[预拉取已选 (N)]` `[更新已选 (N)]` `[检查更新]`；
   - **`全局设置` 抽屉**（替代旧版单薄的「安全设置」，持久化在插件 KV）：
     - **网络与拉取**：默认拉取方式（`使用 NAS 代理` / `Docker 服务默认`）、检查超时、拉取超时；
     - **保护名单**：按项目或单服务一键开关保护，清晰区分「宿主机防自杀锁定（只读展示原因）」与「用户保护项（随时开关）」；
     - **代理状态与磁盘摘要**：直接显示 `nas-docker-agent` 连接状态、代理可用性与备份目录剩余空间。
2. **高密度服务列表**：
   - 清晰展示服务状态徽标、有状态画像徽标（如 `有状态 · 已配快照`、`有状态 · 无快照`、`无状态`）、预拉取就绪徽标（`✓ 镜像已就绪`）；
   - 非 Compose 或 Compose 目录未挂载到 Agent 的容器不再隐身，明确展示 `独立容器（仅只读检查）` / `未挂载 Compose 目录`；
   - 每行操作清晰直接：
     - 可更新未预拉取：`[预拉取]` `[更新]` `策略`
     - 可更新已预拉取：`[秒级更新]` `策略`
     - 查询失败：显示具体原因（如 `代理不可达` / `拉取超时` / `Registry 限流`）+ `[重试]`
     - **`needs_attention`（需处理）**：行内醒目琥珀/红条 + 精确原因（如 `启动超时，容器仍在初始化`）+ **`[查看日志]` `[继续检查]` `[成对回滚]` `[保留当前版]`**！
3. **行内「服务策略」侧滑抽屉（零后台改 JSON）**：
   - 点任意服务的 `策略`，页面内直接配置：是否保护锁定、服务类型（无状态 / 有状态）、勾选要备份的配置卷（自动灰显排除的媒体大目录）、自定义健康检查最小等待秒数、可选 HTTP 探针路径，以及查看/管理该服务的历史快照列表。
4. **原地实时阶段与脱敏日志面板**：
   - 执行 `stage_image` / `apply_update` / `recover_service` 时，行内直接展示阶段进度条（`1/5 预检 → 2/5 预拉取 → 3/5 数据快照 → 4/5 切换容器 → 5/5 健康检查`），并可一键展开该容器的实时脱敏启动日志与探针输出。
