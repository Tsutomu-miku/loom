# Web 控制台

控制台与 `control-plane` 使用同一端口。Web 端使用 React、Vite、Tailwind CSS v4 与 Lucide 图标，请参阅[工作台设计与交互规范](../docs/09-web-ui-design.md)。

在仓库根目录运行 `pnpm build`，再通过 `pnpm start` 启动控制面。打开默认地址 `http://127.0.0.1:3080`，使用 `NASHUB_ADMIN_TOKEN` 登录。Token 仅保存在当前浏览器会话。设置 `NASHUB_MOCK=1` 可用 Docker 工具的离线模拟模式。

本地开发可运行 `pnpm --filter @nas-hub/web dev`。Vite 默认将 `/api` 和 `/health` 转发到 `http://127.0.0.1:3080`，可通过 `NASHUB_DEV_API_URL` 调整。生产启动时从 `web/dist` 读取构建产物，可用 `NASHUB_WEB_DIR` 指定其他目录。

工作台覆盖能力目录、参数表单、运行历史、审批、检查器和日志流。已登记的工具和日志来自控制面，运行 Docker 检查之外的动作前应审阅对应工具包。

[参考交互原型](../docs/prototypes/web-console-prototype.html)
