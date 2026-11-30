# QNAP 常驻运行

工作台是现有 Debian 容器里的独立 Node 服务。现有 DSH 继续使用原来的入口，工作台内部监听 `3090`。给工作台使用独立的持久化目录，包含 `data/`、`logs/`、`releases/`、`secrets/` 和指向当前发布目录的 `current`。发布包应包含构建后的 API、Web、生产依赖、契约、Profile 和工具目录。

- 用 `deploy/qnap/workbench.sh <运行目录>` 注册为 Debian 启动脚本的独立子进程。它对工作台加单实例锁，并在应用退出后单独重启。启动脚本退出时向这个子进程发送 `SIGTERM`。
- 将随机管理员令牌写入 `secrets/admin.token`，文件权限为 `0600`。在 `secrets/tool-config.json` 配置 Docker 插件的 `agent_url` 和 `agent_token`，同样使用权限 `0600`。跟随主机路径设置，勿提交实际配置。
- Docker 更新使用独立的 `nas-docker-agent` 容器。只有它拥有 Docker socket。启动它时可以用 `docker-agent-entry.mjs <插件包中的 deploy/nas-docker-agent.mjs> debian-runtime 3090`。内网的 Docker API 监听 `3082`，发布的 `3081` 只转发到工作台。将 `3081` 映射到 NAS 的局域网 IP，容器的重启策略使用 `unless-stopped`。
- 插件包可由工作台安装经过核对的本地 Git 镜像。将 Pack 版本独立固定，作用域和部署凭据分别管理。
- 验证局域网的 `/health`、管理员登录和插件列表。工作台日志在 `logs/workbench.log`。回退应用时将 `current` 指回上一发布版本并停止该实例，运行现有启动脚本管理的工作台进程即可重新加载。

## 可选公网反向隧道

按[单中心部署手册](../../plans/codex-unified-center-and-multi-daemon-kickoff.md)给云端 SSH 账户配置仅可监听 `127.0.0.1:13081` 的反向转发权限。将已核验的服务器主机公钥写入 `secrets/cloud-tunnel.known_hosts`，专用私钥保存到 `secrets/cloud-tunnel.key`（`0600`），并将 `loom-tunnel@<gateway-host>` 写入 `secrets/cloud-tunnel.target`，或设置 `LOOM_CLOUD_TUNNEL_TARGET`。

使用 `install -m 700 deploy/qnap/cloud-tunnel.sh "$runtime/cloud-tunnel.sh"` 安装后，工作台启动时会一并启动隧道，将云端回环端口转发到本机 `LOOM_PORT`（默认 `3090`），断线后自动重连。停止工作台时一并关闭隧道。连接日志位于 `logs/cloud-tunnel.log`。云端 Daemon 的节点令牌由其独立配置。

## 私有插件仓库

GitHub HTTPS 安装可选用 `secrets/github.token`（文件权限 `0600`）。也可以通过仓库级只读 Deploy Key 提供访问权限，将它保存在 `secrets/github-deploy.key`（`0600`），同时配置 `secrets/github-known-hosts` 和 `secrets/github-repository`（内容为 `OWNER/REPO`）。后一种方式仅把指定仓库的 HTTPS 源码链接交由 GitHub SSH 443 端口处理。两种方式都保留可分享的源码链接，Profile 中仅存来源、提交和子目录。
