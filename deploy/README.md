# `deploy/` — QNAP NAS 部署指南（M1 补全 Compose 模板）

本目录用于存放 `nas-hub` 在 QNAP x86_64 NAS 上的部署配置（`docker-compose.yml`、`.env.example`、备份脚本）。

## 部署红线（遵循 `docs/06-security-and-nas-ops.md`）

1. **宿主机放置路径**：统一部署在 `~/workspace/nas-hub`（即 `/share/homes/<user>/workspace/nas-hub`），不污染 `/config`、`/share/Container` 或 `/tmp`。
2. **持久化数据卷**：
   - `./data/db`：SQLite 数据库（WAL 模式）
   - `./data/logs`：运行日志（`.ndjson`，按保留天数轮转清理）
   - `./data/tools-state`：各托管工具的专属 `$NASHUB_DATA_DIR`
   - `./tools`：Git 管理的托管工具目录
3. **网络与安全**：
   - 默认仅绑定局域网 / Tailscale 私网访问，不直接暴露公网；
   - `nas-hub` 独立于 `debian-runtime` 容器运行，确保 AI 工具链升级重启时 `nas-hub` 面板、日志、定时任务与通知不中断；
   - 如需执行白名单内的 Docker 检查/升级，仅向受控执行边界提供最小权限，绝不向 AI Agent 容器暴露 `docker.sock`。
4. **备份与恢复**：
   - SQLite 使用在线安全备份（`sqlite3 .backup` 或停服快照），配合 Git 管理的 `tools/` 目录即可完整恢复整个控制面。
