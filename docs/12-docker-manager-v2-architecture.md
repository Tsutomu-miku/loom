# 12.「Docker 更新管理」插件极简版架构规范（`hub-pack-nas`）

> **定位回归**：本规范取代早期过度设计的“快照/成对回滚/三档有状态画像/预拉取状态机”版本，回归用户最核心、最直接的 NAS 日常诉求：
> 1. **自动发现全部容器**（同时支持 Compose 项目与 Container Station / `docker run` 独立容器，页面内直接开关保护，无后台隐藏只读墙）；
> 2. **默认走 NAS 代理更新，绝不删除旧镜像**（零 `override.json` 污染，推进原 `repo:tag`）；
> 3. **不做自动回滚**（绝不自动强杀或盲降镜像，避免慢启动/数据库迁移被误杀）；更新后仅观测状态，失败直接**看脱敏日志 + 一键手动切回旧版**（就算不用面板，也能在 Container Station 里直接看到并手动启动旧容器/旧镜像）；
> 4. **暂不做定时自动更新**（仅手动点击单容器更新或批量更新）。

---

## 一、瘦身清单（明确砍掉什么 vs 保留什么）

| 类别 | 决策 | 说明 |
| --- | --- | --- |
| 配置卷 `tar.gz` 备份/快照、路径白名单、体积限额、成对数据回滚 | **❌ 彻底移除** | 过度复杂且运维心智负担高；Docker 旧镜像默认本就不会删，出错由人工看日志决定如何处理 |
| 自动回滚（超时自动强杀/降级） | **❌ 彻底移除** | 慢启动或首次数据库迁移时自动强杀回滚反而会破坏业务；统一改为只观测状态 + 保留现场 |
| 3 档有状态画像、单服务策略抽屉、自定义 HTTP 探针 | **❌ 彻底移除** | 页面零策略负担，不需要逐个服务配置画像或备份卷 |
| 独立「预拉取（`stage_image`）」步骤与按钮 | **❌ 彻底移除** | 点击「更新」时直接走代理拉取并切换（若本地已存在同 ID 目标镜像则自动跳过下载复用） |
| 后台写死的 `mutationRoots` 只读墙 / 禁止更新独立容器 | **❌ 彻底移除** | 所有发现的 Compose 容器和独立容器均纳管；只保留防自杀锁 + 页面内开关的保护名单 |
| 定时自动更新（Cron 自动升容器） | **❌ 暂不实现** | 按用户确认当前版本仅提供手动单条/批量更新 |
| 单一 Host Agent（`nas-docker-agent.mjs`） | **✅ 保留并精简** | 统一承担发现、代理检查/拉取、更新、手动切回旧版、脱敏日志；控制面与 AI 绝不挂载 `docker.sock` |
| Tag-Forward（推进原 `repo:tag`、不生成 `override.json`） | **✅ 保留** | 升级后与原始 `docker-compose.yml` 和 Container Station 保持一致，不产生裸 `sha256` 漂移 |
| 独立容器克隆 + 改名 `<原名>-prev` 留底 | **✅ 新增** | 独立容器与 Compose 统一体验；旧容器改名保留不删，面板或 Container Station 均可直接手动启动 |
| QNAP `/tmp` 零写入 + 日志脱敏 + 人机分流审批 | **✅ 保留** | 大镜像临时包写 `stateDir/tmp`；日志自动脱敏；人类页面原地确认，AI 调用走审批队列 |

---

## 二、总体架构

```mermaid
flowchart LR
  subgraph Core["nas-hub 微内核（无 docker.sock）"]
    UI["docker-manager L2 Web UI<br/>(一屏列表 · 代理与保护设置 · 日志 · 切回旧版)"]
    Host["docker-manager Host 插件<br/>(KV 存设置/保护名单 · 3 个 Actions)"]
    UI <--> Host
  end

  subgraph HostAgent["宿主机单一代理：nas-docker-agent"]
    API["受控 HTTP API (Bearer Token)"]
    Disc["自动发现<br/>(Compose + 独立容器)"]
    Pull["代理拉取 & Tag-Forward<br/>(crane · 永不删旧镜像)"]
    Switch["切换与手动切回旧版<br/>(Compose up / 独立容器改名 -prev)"]
    Logs["状态观测 & 脱敏日志"]
    API --> Disc & Pull & Switch & Logs
  end

  Host -- "HTTP + Token" --> API
  Switch --> Docker["QNAP Docker Engine & Compose"]
  Pull -. "默认走 NAS 代理 (可关)" .-> Reg["Container Registries"]
```

### 安全边界铁律
1. **`nas-hub` 控制面与 AI Agent 绝不挂载 `docker.sock`**，所有宿主机 Docker 操作只经 `nas-docker-agent` 的受控语义接口。
2. **防自杀硬锁（`selfLockContainers`）**：`nas-docker-agent` 在后端硬编码禁止停止/重建自身、`nas-hub` 控制面容器、`debian-runtime`（及自身运行容器 ID），不可从页面解除。
3. **默认保护代理容器**：插件 KV 初始化时默认将匹配 `mihomo` / `clash` 的容器加入页面保护名单（防止批量更新时顺手停掉代理导致后续拉镜像失败），用户可直接在页面查看和开关。
4. **QNAP `/tmp` 零写入**：`crane pull` 生成的临时镜像包必须落在 `stateDir/tmp/`（数据盘目录），导入完成后在 `finally` 中删除；绝不写 `/tmp`。
5. **敏感信息零泄露**：容器日志返回前自动脱敏常见密钥/Token/密码；独立容器克隆规格落盘文件权限为 `0600`，严禁把容器 `Env` 打印到任何日志。
6. **人机分流审批不变**：人类管理员在页面确认弹窗点击后携带 `confirmed: true` 原地执行；AI Agent 调用 `apply_update` / `rollback_previous` 始终强制走审批队列。

---

## 三、宿主机单一代理：`nas-docker-agent` 契约

单一脚本 **`deploy/nas-docker-agent.mjs`**，单一配置文件 **`agent-config.json`**，单一 Bearer Token（恒定时间比对）。

### 3.1 极简配置（`agent-config.json`）

```json
{
  "stateDir": "/state",
  "dockerBin": "/usr/local/bin/docker",
  "craneBin": "/state/tools/crane",
  "composeRoots": [
    "/share/CACHEDEV1_DATA/.qpkg/container-station/data/application"
  ],
  "defaultProxyUrl": "http://mihomo:7890",
  "selfLockContainers": ["nas-hub", "nas-docker-agent", "debian-runtime"],
  "defaultProtectedPatterns": ["mihomo", "clash"]
}
```

> 说明：`composeRoots` 仅需以只读方式（`:ro`）挂载进 `nas-docker-agent` 供 `docker compose` 读取原始编排文件（Tag-Forward 绝不修改原 Compose 文件）。不再存在 `mutationRoots`、`backupDir`、`backupAllowedRoots` 等复杂白名单。

### 3.2 极简 REST API（6 个接口）

| 接口 | 用途 | 关键输入 / 输出 |
| --- | --- | --- |
| `GET /v1/capabilities` | 代理能力与状态 | `agentVersion`、`defaultProxyUrl`、`proxyReachable`、`stateDirFreeMb`、`selfLockContainers` |
| `GET /v1/inventory` | 自动发现宿主机全部容器 | 返回全部 Compose 与独立容器：`targetKey`（`compose:<stack>:<service>` 或 `standalone:<name>`）、`sourceType`（`compose` \| `standalone`）、`stack?`、`service?`、`containerName`、`containerId`、`image`、`normalizedImage`、`imageId`、`state`、`healthStatus`、`selfLocked`、`selfLockReason?`、`canRollback`、`previousVersion?` |
| `POST /v1/registry/check` | 批量/单条检查远端镜像更新 | 入参 `{ items: [{ targetKey, image, localImageId }], useProxy: boolean, proxyUrl?: string, timeoutMs?: number }`；统一走 `crane`，返回 `status`（`up_to_date` \| `update_available` \| `pinned` \| `local_only` \| `error`）、`targetImageId?`、`manifestDigest?`、`errorCode?`（`proxy_unreachable` \| `timeout` \| `rate_limited` \| `auth_required` \| `platform_unavailable` \| `registry_error`） |
| `POST /v1/updates` & `GET /v1/updates/:runId` | 执行单条更新（支持异步轮询阶段） | 入参 `{ targetKey, expectedCurrentImageId?, targetImageId?, useProxy: boolean, proxyUrl?: string, pullTimeoutMs?: number }`；返回阶段 `pulling` → `tagging` → `recreating` → `observing` → `updated` \| `starting` \| `check_logs` \| `failed`，附 `previousVersion`、`containerState`、`logsTail?`、`error?` |
| `POST /v1/rollback` | 手动切回旧版 | 入参 `{ targetKey }`；Compose 恢复旧镜像 tag 并重建，独立容器停删新容器并将 `<name>-prev` 改回原名启动；返回 `status`、`containerState`、`logsTail?` |
| `GET /v1/containers/:targetKey/logs?tail=100` | 读取脱敏容器日志与运行态 | 返回 `{ lines: string[], healthLog: string[], state, healthStatus, exitCode, oomKilled, restartCount }` |

---

## 四、核心执行机制（Compose + 独立容器统一）

### 4.1 自动发现与 `-prev` 留底容器归属
- 通过 Docker Engine API（`/var/run/docker.sock`）列出所有容器（`all=1`）并 `inspect`。
- **分类规则**：
  - 容器带有 `com.docker.compose.project` + `com.docker.compose.service`，且其 `com.docker.compose.project.config_files` 在 `nas-docker-agent` 内可读且包含该服务定义 → `sourceType: "compose"`，`targetKey: "compose:<stack>:<service>"`。
  - 其他全部容器（Container Station 单独创建、`docker run` 创建、或编排文件已不存在的容器）→ `sourceType: "standalone"`，`targetKey: "standalone:<containerName>"`。
- **优雅收纳 `-prev` 留底容器**：
  - 凡是在 `${stateDir}/history.json` 中登记为某容器 `prevContainerName`（`<name>-prev`）且当前处于**已停止状态**的容器，不作为独立行重复刷屏，而是自动关联到父容器 `<name>` 的 `canRollback: true` + `previousVersion` 字段上。
  - 若用户在 Container Station 手动启动了 `<name>-prev`（处于 `running` 状态），则正常展示，避免“运行中容器被隐藏”。
- **实时校验 `canRollback`**：每次 `GET /v1/inventory` 都会核验 `history.json` 中记录的旧镜像/旧容器是否仍存在于 Docker，防止手工清理后按钮点空。

### 4.2 默认走代理拉取 + 永不删旧镜像 + Tag-Forward
1. **镜像名规范化**：
   - 若引用带 `@sha256:...` 或为裸 `sha256:...`，检查阶段标为 `pinned`（禁止覆盖更新）。
   - 若省略 tag（如 `ghcr.io/alexta69/metube`），自动规范化为 `ghcr.io/alexta69/metube:latest`。
2. **走代理拉取（已存在则直接复用）**：
   - 若目标 `targetImageId` 已在本地 Docker 中存在（`docker image inspect` 命中），跳过下载直接复用。
   - `useProxy === true`（默认）：使用 `execFile` 调用 `crane pull --platform <hostArch> <normalizedImage> <stateDir>/tmp/<runId>.tar`（通过子进程环境变量注入 `HTTP_PROXY` / `HTTPS_PROXY`，禁止拼接 shell 命令；超时默认 420 秒）→ `docker image load -i <tar>` → 校验导入后的镜像 ID 匹配 `targetImageId` → 在 `finally` 中删除临时 `.tar`。
   - `useProxy === false`：直连执行 `crane pull`（不注入代理）或 `docker pull <normalizedImage>`，校验镜像 ID。
   - `proxyUrl` 必须校验为合法 `http://` / `https://` / `socks5://` URL，若页面未填则回退 `agent-config.json` 中的 `defaultProxyUrl`。
3. **保留旧镜像（绝不删除）+ Tag-Forward**：
   - 记录当前容器镜像 ID `oldImageId`。
   - 为旧镜像打一个人类可读的留底标签：`docker image tag <oldImageId> <repo>:<tag>-prev`（例如 `jxxghp/moviepilot-v2:latest-prev`），方便在 Container Station 镜像列表中直接辨认，不留匿名 `<none>` 悬空镜像。**严禁执行任何 `docker rmi` 或 `docker image prune`！**
   - Tag-Forward：`docker image tag <targetImageId> <repo>:<tag>`，将原标签原子推进到新镜像，**零 `override.json` 文件**。

### 4.3 切换容器（两条清晰路径）

#### 路径 A：Compose 容器
1. 执行原生 Compose 重建单服务：
   ```bash
   docker compose --project-directory <projectDir> -p <stack> -f <composeFile1> ... \
     up -d --no-deps --pull never --no-build --force-recreate <service>
   ```
2. 写入 `${stateDir}/history.json`（原子写入，权限 `0600`）：记录 `kind: "compose"`、`stack`、`service`、`declaredRepoTag`、`oldImageId`、`prevImageTag`、`newImageId`、`updatedAt`。

#### 路径 B：独立容器（Docker Engine API 克隆 + 改名 `<原名>-prev` 留底）
直接通过 Unix Socket（`/var/run/docker.sock`）调用 Docker Engine HTTP API，比拼接 `docker run` 参数更精准可靠：
1. **采集原容器与旧镜像规格**：`GET /containers/<oldId>/json` 与 `GET /images/<oldImageId>/json`，将完整克隆规格保存到 `${stateDir}/standalone/<name>.json`（权限 `0600`，绝不写入日志）。
   - **完整保留**：`Config`（`Env`、`Labels` 含 `com.qnap.qcs.*`、`WorkingDir`、`User`、`ExposedPorts`、`Volumes`、`Tty`、`OpenStdin`、`StopSignal`、`StopTimeout`；仅当 `Hostname` 不等于旧容器 12 位短 ID 时才保留自定义 `Hostname`；仅当 `Healthcheck` 与旧镜像不同时才保留用户覆盖）、`HostConfig`（`Binds`、`Mounts`、`PortBindings`、`RestartPolicy`、`NetworkMode`、`Privileged`、`CapAdd`/`CapDrop`、`Devices`、`ExtraHosts`、`ShmSize`、`Memory`、`NanoCpus`、`LogConfig` 等）及全部附加网络（保留用户 `Aliases` 与静态 `IPAMConfig`，排除旧容器短 ID 别名）。
   - **经典避坑（`Entrypoint` / `Cmd`）**：对比旧容器与旧镜像的默认 `Entrypoint` 和 `Cmd`，**仅当用户显式覆盖过时才保留**；否则省略，让新容器自动继承新镜像的默认启动入口。
2. **先停旧容器并改名 `<原名>-prev`（不删！）**：
   - `POST /containers/<oldId>/stop?t=30`；
   - 若历史遗留的 `<name>-prev` 容器已存在：
     - 处于停止状态 → `DELETE /containers/<stalePrevId>`（仅删旧容器外壳，旧镜像仍在 Docker 中）；
     - 若 `<name>-prev` 当前正在运行 → 拒绝覆盖并报错提示，绝不误杀运行中容器；
   - `POST /containers/<oldId>/rename?name=<name>-prev`。
3. **用原名创建并启动新容器**：
   - `POST /containers/create?name=<name>`（`Image` 设为已推进的 `<repo>:<tag>`）；
     - *创建期兜底*：若 `create` API 本身直接报错（新容器尚未创建/启动），立即将 `<name>-prev` 改回 `<name>` 并重新启动，避免参数异常把原容器晾在停机态；
   - 若原容器挂载了多个自定义网络（非 `host`/`none`/`container:*` 模式），对额外网络依次调用 `POST /networks/<net>/connect`；
   - `POST /containers/<newId>/start`。
4. 写入 `${stateDir}/history.json`：记录 `kind: "standalone"`、`containerName`、`prevContainerName: "<name>-prev"`、`declaredRepoTag`、`oldImageId`、`prevImageTag`、`newImageId`、`updatedAt`。

### 4.4 只观测不自动回滚 + 手动「切回旧版」

#### 更新后只读观测（绝不干预现场）
- 启动新容器后进行轻量状态观测：
  - 无 Docker `Healthcheck`：观察 10~15 秒，确认进程保持 `running` 无退出/OOM → 返回 `updated`。
  - 有 Docker `Healthcheck`：轮询至 `healthy` 即立刻返回 `updated`；若超过观测窗口（如 `min(StartPeriod + 30s, 90s)`）仍处于 `starting` → 返回 **`starting`**（提示「容器仍在启动中，未做自动干预，可查看日志或稍后刷新」）。
  - 一旦检测到 `exited` / `dead` / `OOMKilled` / `unhealthy` → 立即结束观测，返回 **`check_logs`** 并附带脱敏尾日志。
- **无论何种结果，绝不自动停止、删除或回滚容器！**

#### 手动「切回旧版」（`POST /v1/rollback`）
用户查看日志或实际使用发现新版有问题时，在页面行内点击 **`[切回旧版]`**（随时可用，不限于报错态）：
- **Compose 容器**：
  1. 校验 `oldImageId` 仍在本地 Docker；
  2. `docker image tag <oldImageId> <declaredRepoTag>`；
  3. `docker compose ... up -d --no-deps --pull never --no-build --force-recreate <service>`；
  4. 轻量观测并返回最新状态与日志。
- **独立容器**：
  1. 校验 `<name>-prev` 容器存在（若用户已在 Container Station 手动删掉 `-prev`，给出清晰提示）；
  2. 停止并删除当前异常的新容器 `<name>`（新镜像仍保留在 Docker 中，不删镜像）；
  3. 若 `oldImageId` 仍在本地，同步把 `<declaredRepoTag>` 指回 `oldImageId` 保持标签一致；
  4. 将 `<name>-prev` 改回 `<name>` 并 `start`；
  5. 清除该条记录的 `prevContainerName`，轻量观测并返回最新状态与日志。

> **离线兜底价值**：即使 `nas-hub` 面板本身离线，用户在 QNAP Container Station 里也能直接看到停机留底的 `<原名>-prev` 容器和 `<repo>:<tag>-prev` 镜像，手动停掉新版、点启动旧版即可秒级恢复。

---

## 五、插件 Actions 与极简 L2 Web UI（中英文双语）

### 5.1 精简为 3 个 Actions（Web / CLI / MCP 共用）

`plugins/docker-manager/plugin.yaml` 配置仅保留 `agent_url` 与 `agent_token`（`x-secret: true`）：

| Action ID | 风险 | 作用 |
| --- | --- | --- |
| `check_updates` | `read` | 发现全部 Compose + 独立容器，并通过代理（或直连）检查镜像更新 |
| `apply_update` | `confirm` | 更新指定的一个或多个容器（代理拉取 + 保留旧镜像/旧容器 + 切换 + 只读观测） |
| `rollback_previous` | `confirm` | 手动将指定容器切回旧版（旧镜像 / `<原名>-prev`） |

插件 KV 仅持久化一份极简 `settings` 对象：
```json
{
  "useProxy": true,
  "proxyUrl": "",
  "pullTimeoutSec": 420,
  "protectedTargets": ["compose:media:mihomo", "standalone:mihomo"]
}
```
（首次读取时自动按 `defaultProtectedPatterns` 为匹配的代理容器填充默认保护项，之后完全以用户在页面保存的 KV 为准。）

### 5.2 一屏极简 L2 Web UI（同步支持中文 / 英文）

1. **顶部工具栏**：
   - 主按钮：**`[检查更新]`**、**`[批量更新 (N)]`**（按顺序逐个更新所选/全部有更新且未保护的容器）、**`[设置]`**；
   - 筛选条：`全部` / `有更新` / `需关注` / `已保护` + 来源筛选（`全部` / `Compose` / `独立容器`）+ 搜索框。
2. **轻量「设置」弹窗/抽屉（只有 2 块）**：
   - **代理设置**：开关「拉取镜像默认走 NAS 代理」（默认开）、代理地址输入框（留空则使用 Agent 默认地址并显示占位提示）、拉取超时秒数（默认 420s）；
   - **保护名单快捷管理**：一键「保护全部 / 取消全部保护（防自杀项除外）」以及防自杀锁定说明。
3. **统一容器列表（按 Compose 项目分组 +「独立容器」分组）**：
   - **无任何令人困惑的「只读」标签**；所有普通 Compose 与独立容器都在行内直接提供**保护开关**（防自杀容器显示锁定图标与原因，如「防止更新自身导致中断」；`mihomo` 默认打开保护并提示「默认保护代理容器」）。
   - 每行清晰呈现：勾选框、容器名 + 来源标签（`Compose` / `独立容器`）+ 实时运行态圆点、镜像标签与短 ID、更新状态徽标（`最新` / `有更新` / `更新中` / `已更新` / `仍在启动` / `启动异常 · 请看日志` / `检查失败` + 行内 `重试`）、保护开关、行内操作按钮：
     - **`[更新]`**：有更新且未保护时可点；弹出极简确认框（展示目标镜像、当前代理状态、明确告知「旧镜像将保留不会删除，独立容器旧实例将改名为 `<name>-prev` 留底，失败不会自动回滚」）。
     - **`[查看日志]`**：任意容器随时可点，展开/弹出脱敏容器尾日志与退出码/健康检查输出。
     - **`[切回旧版]`**：凡 `canRollback === true` 即显示（无论上次更新是异常还是正常），点击确认后原地切回旧镜像 / `<name>-prev` 容器。
4. **行内执行进度**：
   - 更新中展示简洁 4 步进度（`1. 拉取镜像 → 2. 保留旧版 → 3. 切换容器 → 4. 观察状态`）；批量更新按顺序逐个执行并在每行实时更新结果，单条异常不影响其余容器的清晰呈现，始终保留现场供人工看日志或切回旧版。
