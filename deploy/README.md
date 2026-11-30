# `deploy/` — 生产部署参考

本目录提供 **Loom** 在自托管 NAS / Linux 服务器上的常驻部署与可选公网反向隧道脚本：

- **[`deploy/qnap/README.md`](qnap/README.md)**：QNAP NAS（容器化 Debian 运行时）常驻运行、`nas-docker-agent` 隔离代理、私有插件仓只读 Deploy Key 与可选公网加密反向隧道部署说明；
- **`deploy/qnap/workbench.sh`**：单实例文件锁保护与自动拉起的工作台守护脚本；
- **`deploy/qnap/cloud-tunnel.sh`**：从中心主机主动出站至公网无状态反代网关的受限 SSH `-R` 自动重连守护脚本（清除代理环境变量，仅转发至云端 `127.0.0.1:13081`）；
- **`deploy/qnap/docker-agent-entry.mjs`**：最小权限 Docker 宿主机代理入口脚本。

## 推荐部署拓扑与原则

1. **唯一大脑留在家中 / 私有服务器**：将 `Loom Server` 与 `data/`（SQLite、加密密钥、记忆、凭据）部署在你唯一完全信任的中心节点；
2. **公网网关保持无状态**：如需远程访问，可在公网 VPS 仅部署 Caddy / Nginx 终结 TLS 并反向代理本地加密反向隧道端口，云端不落盘任何业务数据或管理员 Token；
3. **高危权限隔离**：避免把宿主机 `docker.sock` 直接挂载进运行 AI Agent 的容器，优先通过受控白名单代理暴露最小操作集；
4. **完整备份**：备份时请同步保留 `data/db/runs.sqlite`、`data/db/run-key` 与 `data/profile.yaml`，并保持 `0600` 权限。
