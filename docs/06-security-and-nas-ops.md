# 06. 安全边界与 QNAP NAS 运维约束

本文件记录真实运行环境（QNAP x86_64 NAS）的硬约束与安全红线。**所有涉及宿主机、Docker、代理、AI 工具链与现有媒体服务的工具，都必须遵守以下规则。**

---

## 1. 核心安全红线（不可妥协）

1. **绝不把 `docker.sock` 暴露给 AI Agent 容器**
   - 当前 AI 运行环境（`debian-runtime`，承载 DSH / Codex / Multica）与宿主机 Docker 之间保持严格隔离。
   - 接入 `nas-hub` 后，AI Agent 只能通过 MCP/CLI 调用受控 Action，**严禁**为了省事将 `/var/run/docker.sock` 挂载给 AI 容器，也严禁在 `nas-hub` 中暴露「执行任意 docker 命令」的万能 Action。
2. **Docker 写权限必须白名单受控**
   - 涉及 Docker 变更的动作必须限定在显式白名单内（允许的 Compose 项目名、允许的服务名、允许的动作集合 `check` / `pull` / `recreate` / `rollback`）。
   - 所有变更动作必须标记 `risk: "confirm"`，支持 `dry_run` 预览，执行前先记录旧镜像 digest 与配置备份路径。
3. **禁止直接修改运行中的业务 SQLite 数据库**
   - 如需备份或读取现有服务（如 MoviePilot）的数据，必须通过其官方 API 或只读快照，禁止对 live DB 做直接覆盖写。
4. **零明文密钥泄露**
   - 任何配置、日志、备份清单、测试样本、Git 提交中严禁包含真实 Token、密码、Cookie、私有公网/Tailscale 地址。

---

## 2. QNAP NAS 现实约束清单

在编写脚本工具和部署配置时，必须适配以下 QNAP 宿主机特性：

| 约束点 | 实况说明 | 对工具开发的要求 |
| --- | --- | --- |
| **项目根目录** | 宿主机项目统一放在 `~/workspace`（`/share/homes/<user>/workspace`） | 部署目录放在 `~/workspace/nas-hub`，禁止把项目文件写入 `/config`、`/share/Container` 杂项目录或 `/tmp` |
| **`/tmp` 容量极小** | QNAP 宿主机 `/tmp` 仅为 ~64 MB tmpfs | 工具大文件下载、镜像临时导出、日志缓存一律放到持久卷目录（`$NASHUB_DATA_DIR/tmp`），严禁写 `/tmp` |
| **BusyBox 工具差异** | 宿主机 BusyBox `ps` 缺 `-p`、`find` 缺 `-printf`、`sort` 缺 `-h`，可能无 `timeout`/`nohup` | 优先将执行逻辑放在 `nas-hub` 自己的 Linux 容器内（完整 GNU coreutils / Node / Python），如必须在宿主机执行则只用 POSIX 兼容语法 |
| **Docker CLI 路径** | 宿主机 Docker 位于 Container Station 路径下，不一定在默认 `PATH` | 宿主机侧脚本显式读取可配置变量 `DOCKER_BIN`，勿硬编码假设在 `/usr/bin/docker` |
| **Container Station 目录** | 现有部分服务通过 Container Station 的 `data/application/<stack>/docker-compose.yml`（及 `.resource.yml`）管理 | 升级脚本必须先做只读发现并明确以哪份 Compose 为真源，不破坏 `.resource.yml` 与现有卷映射 |

---

## 3. 高风险运维场景专项防护

### 3.1 Docker 升级防「代理自锁」
- **风险**：NAS 上 Docker daemon 拉取镜像依赖本地代理容器（如 `mihomo`）。如果批量升级脚本把 `mihomo` 包含在普通批处理队列里，一旦先停止或重建了 `mihomo`，后续容器拉镜像会全部超时失败。
- **强制规则**：
  - 在 Docker 升级配置中引入 `protected_services` / `proxy_services` 分类；
  - 默认批量操作**自动跳过**代理容器与核心存储/下载容器；
  - 代理容器只能单独受控升级，且必须采用「**先 pull 新镜像完毕 + 验证配置合法 → 再快速 recreate → 验证代理连通性 → 失败立即切回旧镜像**」顺序。

### 3.2 避免覆盖本地手工定制与无 tag 镜像
- **风险**：部分存量容器存在本地定制（例如 `movie_pilot_v3` 替换过 `/public` 前端静态资源并依赖 `/config/plugins_backup`），还有部分容器指向无 tag 的裸 Image ID 或 `:latest`。
- **强制规则**：
  - 每个纳入升级白名单的服务，在白名单配置中可声明 `pre_upgrade_hook`（如调用 API 触发数据库备份）、`post_upgrade_hook`（如恢复自定义资源校验）和 `health_check`；
  - 未显式加入白名单的服务，升级工具只允许做**只读检查**，禁止变更。

### 3.3 AI 工具链（`debian-runtime`）升级防「自杀中断」
- **实况**：当前 `debian-runtime` 是本地构建的复合镜像（包含 `multica`、`codex`、`dsh` 及本地 patch/插件包），且单容器同时运行 `dsh web` 与 `multica daemon`。
- **强制规则**：
  1. 升级执行器必须运行在 `debian-runtime` **外部**（由 `nas-hub` 调度执行）；
  2. 构建新版本镜像时使用带版本号的新 tag，**绝不覆盖旧 tag**；
  3. 如果本地补丁（patch）应用失败或镜像构建失败，立即中止并报警，**完全不触碰线上运行中的容器**；
  4. 切换容器前检查任务空闲状态（或经人工明确确认），切换后自动执行三项冒烟验证（`multica` / `codex` / `dsh` 版本及服务健康），任一失败立即用旧 tag 恢复并通知。

---

## 4. 备份与可回滚原则

所有 `confirm` 级别的变更工具，在实现时必须遵守 **5 步原子思维**：
1. **Preflight（预检）**：检查目标存在性、磁盘空间、依赖健康、参数合法性；
2. **Backup（备份）**：记录回滚目标（旧镜像 ID/tag、时间戳配置备份路径、API 备份结果）；
3. **Mutate（最小变更）**：一次只动一个目标，不把无关操作捆绑在一个动作里；
4. **Verify（验证）**：检查健康端点、版本号、关键日志无致命错误；
5. **Rollback（自动或一键回滚）**：验证失败时自动恢复，或在结果 JSON 中返回精确的回滚句柄与命令。

## 5. 路径反代与公网计量

反代应用在独立浏览器沙箱内打开，对于控制台和其他应用是 opaque origin。Cookie 仅对各自代理路径发送，Loom API 继续使用 Bearer 鉴权。转发前会剥离 Loom 凭据，上游不能扩大 Service Worker 的作用域，也不能通过响应头清理整个 Loom Origin 的存储。WebSocket 握手需要有效反代会话和与入口一致的 Origin。

路径模式适用于支持相对路径或 Base URL、能在浏览器沙箱内运行的页面。依赖同源存储、默认携带凭据的跨源 API、同源浏览器 WebSocket 或根路径资源的页面可能无法完整运行。需要完整兼容时，应为应用提供独立 Origin。公网总开关和单应用公网权限初始关闭。管理员必须显式开启两者。

云端用量仅记录来自可信回环转发入口的请求。Loom 按小时持久化 HTTP 请求与响应的字节估算，以及 WebSocket 连接的字节增量。套餐估算为上传与下载之和，校准和统计周期按 UTC+8 切换。协议开销、云主机上其他服务及此前流量，以腾讯云控制台为准。
