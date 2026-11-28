# Codex 实施手册 — Loom 品牌升级、`dsh-task-board` 双宿主复用与统一通知插件

本手册指导 **Codex** 按 [`docs/14-loom-rebrand-task-board-and-notifier.md`](../docs/14-loom-rebrand-task-board-and-notifier.md) 分 3 个清晰阶段落地全部变更，并在 QNAP 常驻工作台上完成实机验收。

> **安全与运维纪律**：
> - 严守 `nas-ops` 红线：**绝不重启或修改 `media`、`music`、`mihomo` 等线上业务容器**；
> - 绝不在任何日志、代码、Commit、评论或 `profile.yaml` 中打印或泄露 `admin.token`、`github.token`、`tool-config.json` 或通知渠道密钥/二维码凭据；
> - 操作 QNAP 常驻工作台前必须先备份 `profile.yaml` 与 SQLite 数据库；
> - 每个阶段均需通过对应仓库的 `typecheck` / `lint` / `test` / `build` 后再推进下一阶段。

---

## 1. 必读真源

1. [`docs/14-loom-rebrand-task-board-and-notifier.md`](../docs/14-loom-rebrand-task-board-and-notifier.md) — 本轮完整架构与契约真源
2. [`docs/13-single-repo-and-github-url-install.md`](../docs/13-single-repo-and-github-url-install.md) — 个人插件单仓与 GitHub 链接直装契约
3. [`Tsutomu-miku/dsh-task-board`](https://github.com/Tsutomu-miku/dsh-task-board) — 待做双宿主适配的原任务看板仓库

---

## 2. 分阶段实施清单（3 大阶段）

### 阶段一：仓库与品牌更名（`nas-hub` → `loom`，`nas-hub-plugins` → `loom-plugins`）+ 微内核基础增强

1. **GitHub 仓库更名与本地同步**：
   - 使用 `gh repo rename` 将：
     - `Tsutomu-miku/nas-hub` → **`Tsutomu-miku/loom`**
     - `Tsutomu-miku/nas-hub-plugins` → **`Tsutomu-miku/loom-plugins`**
   - 更新本地 git remote 与文档/README/默认 UI 标题为 **Loom**（`Loom` / `Loom 工作台`）。
   - **向后兼容**：保持 `hub-plugin/v1` / `hub-pack/v1` / `hub-profile/v1` 不变；`config.ts` 与 `deploy/qnap/workbench.sh` 优先支持 `LOOM_*` 环境变量并回退兼容现有 `NASHUB_*`；保持 `docker-manager`、`nas-status`、`subscriptions` 原有 ID 不变。
2. **微内核两项通用能力增强（同时服务于任务看板与通知插件）**：
   - **插件路由增强（`control-plane/src/kernel/http.ts` & `registry.ts` & `types.ts`）**：
     - 支持插件路由返回非 JSON / 二进制 / SSE 流式响应（如 `text/css`、`image/*`、`application/octet-stream`、`text/event-stream`）；
     - 支持路由声明可选 `maxBodyBytes`（封顶 12MB，默认保持 512KB）以支撑看板附件上传；
     - 允许路径段含合法单点文件名（如 `styles.css`、`file.png`，严禁 `..`、`/`、`\`、`%` 穿越）并支持更深多级路径。
   - **通知服务契约与系统事件（`control-plane/src/kernel/types.ts` & `hub.ts`）**：
     - 导出标准 `NotifyMessage` / `NotifyResult` / `NotifyService` 类型约定（服务名 `"notify"`）；
     - 控制面在 Run 失败与产生待审批任务时，向内核事件总线安全发射 `core.run.failed` 与 `core.approval.requested`（脱敏摘要，绝不携带密钥）。

---

### 阶段二：`Tsutomu-miku/dsh-task-board` 原仓双宿主适配（DSH + Loom 一套代码）

直接在 `Tsutomu-miku/dsh-task-board` 仓库内改造（确保原有 DSH 功能与测试 **100% 零回归**）：

1. **抽取宿主无关路由处理层**：
   - 将 `server/http/router.mjs` 中与 DSH `ctx.connection.fetch` 绑定的路由处理逻辑抽离为宿主无关处理器，DSH 的 `index.mjs` 与新增的 `hub-host.mjs` 共同复用 100% `server/domain/*` 与 `server/storage/*`。
2. **新增 Loom 宿主入口与双执行器支持**：
   - 根目录新增 `plugin.yaml`（`id: task-board`、`ui.mode: module`、`ui.dir: dist`、`ui.entry: ./hub-client.js`、`host.entry: ./hub-host.mjs`，侧栏分组 `AI 协作`，附可选 `locales/en.json`）；
   - 新增 `hub-host.mjs`：
     - 使用 `join(ctx.dataDir, "task-board.sqlite")` 独立持久化；
     - 100% 复用 `server/runners/codex/`（调用本机 `codex exec --json`）；
     - 新增 `server/runners/dsh-cli/`（在 `debian-runtime` 实测 `dsh 0.2.2-rc.5` 的非交互/headless CLI 调用方式，实现基于子进程的 DSH Runner，支持工作目录、模型与流式日志）；
     - 绝不导入 `server/mcp/main.mjs`（保证无需 `npm install` `@modelcontextprotocol/sdk` 即可粘贴 GitHub 链接直接运行）；
     - 任务轮次完成/失败时，可选调用 `ctx.getService("notify")?.send(...)`（未装通知插件时静默跳过）。
3. **新增 Loom 前端 ESM 入口与双产物构建**：
   - 新增 `src/hub-client.tsx`：导出 Loom 规范的 `mount(container, sdk)`，将 API base 指向 `/api/v1/p/task-board/`（透传 Loom 鉴权/凭证，确保 SSE 与上传均受鉴权保护），加载 `dist/styles.css` 并渲染同一套 `AppShell`；在宿主无 `openSession` 时隐藏或优雅降级原生会话跳转按钮；
   - 更新 `build-client.mjs` 同时产出 `dist/styles.css`、`dist/client.js`（DSH CJS，保持原行为）和 `dist/hub-client.js`（Loom ESM，内联 React 零外部运行依赖），并按仓库原有习惯将 `dist/` 产物随提交发布。
4. **验证**：
   - 跑通 `dsh-task-board` 的 `npm run typecheck`、`npm test`、`npm run build`，验证 DSH 侧与 Loom 侧单测/集成测试均通过；
   - 推送至 `Tsutomu-miku/dsh-task-board` 的 `main` 分支。

---

### 阶段三：调研 OpenClaw 微信/QQ 协议并实现 `loom-plugins/plugins/notifier/`

1. **先调研再编码（重点核实 OpenClaw 微信 & QQ 通道协议）**：
   - 通过 npm / GitHub 查阅 **`@tencent-weixin/openclaw-weixin`**（腾讯官方 `ilinkai.weixin.qq.com` ClawBot 协议）与 **`@openclaw/qqbot`**（官方 QQ Bot API）的公开源码与协议细节：
     - 明确微信 iLink 的二维码生成、扫码状态轮询、凭据持久化、长轮询/会话激活（`context_token`）与发消息 API 要求；
     - 明确 QQ Bot API 的 `AppID + AppSecret` 换 Token、Gateway/事件绑定 `openid` 与发送 C2C/群消息 API 与配额规则；
     - 在 `loom-plugins/plugins/notifier/README.md` 中简明记录调研结论与前置条件（如实标注任何平台主动推送限制）。
2. **实现 `loom-plugins/plugins/notifier/` 插件（零重型外部依赖）**：
   - `plugin.yaml`（`id: notifier`、`provides: ["notify"]`、侧栏分组 `通信与通知`，附 `locales/en.json`）；
   - `host.mjs`：
     - 启动时注册全局服务 `ctx.provideService("notify", ...)`，并订阅内核 `core.run.failed` / `core.approval.requested`（支持在页面设置里开关）；
     - 暴露 Actions：`notifier.send`（`write`）与 `notifier.test_channel`（`write`）；
     - 实现纯 Node `fetch` / WebSocket 轻量渠道适配器：
       1. `weixin-ilink`（复用调研确认的 OpenClaw 微信 iLink 协议，支持页面内生成扫码二维码 + 状态轮询绑定 + 发送消息）；
       2. `qq-bot`（复用调研确认的 OpenClaw 官方 QQ Bot API，支持 `AppID / AppSecret` + 目标绑定 + 发送消息）；
       3. `wechat-gateway`（WxPusher / PushPlus / Server酱³）；
       4. `wecom-app`（企业微信应用 + 可选自定义 `baseUrl` 反代）；
       5. `qq-onebot`（OneBot v11 HTTP API，兼容 NapCatQQ / Lagrange）；
       6. `feishu-webhook` 与 `generic-webhook`；
     - 密钥全部注册脱敏并安全存储（前端回显掩码，绝不打印日志）；实现静默时段、短时去重冷却与最近 100 条投递历史记录。
   - L2 Web UI（中英文同步）：
     - 一屏管理全部渠道（新增/编辑/启停/删除、微信扫码绑定弹窗、渠道前置条件提示、行内 **`[发送测试消息]`**）；
     - 路由与免打扰设置（开启/关闭任务失败自动通知、静默时段、去重冷却秒数）；
     - 投递历史列表（状态、渠道、耗时、脱敏错误）。
   - 编写自动化测试（使用本地 mock HTTP/WS 服务验证 `weixin-ilink` 登录与发送、`qq-bot` 鉴权与发送、各 HTTP 渠道、去重、静默时段、`provideService("notify")` 跨插件调用、密钥脱敏），推送至 `Tsutomu-miku/loom-plugins` 的 `main` 分支。

---

## 3. QNAP 常驻工作台实机升级与验收（`http://192.168.31.82:3081/`）

1. 备份现有 `profile.yaml` 与 SQLite 数据库；升级常驻工作台到 `Tsutomu-miku/loom` 最新 `main`；
2. 将 `profile.yaml` 中既有 `docker-manager`、`nas-status`、`subscriptions` 的来源平滑切换至 `https://github.com/Tsutomu-miku/loom-plugins.git`（校验原有订阅数据、Docker 设置与 `nas-docker-agent` 连通性 100% 完好）；
3. **用「+ 添加插件」粘贴 GitHub 源码链接真实安装两个新插件**：
   - 粘贴 `https://github.com/Tsutomu-miku/dsh-task-board` → 预览并安装 **`task-board`**；在看板内验证新建任务卡片并实跑一次轻量只读任务（验证 Codex / DSH CLI 执行器及日志查看）；
   - 粘贴 `https://github.com/Tsutomu-miku/loom-plugins/tree/main/plugins/notifier` → 预览并安装 **`notifier`**；验证页面内渠道配置（含微信 iLink 扫码绑定界面 / QQ Bot 配置界面 / Webhook 实测投递历史）及 `notifier.send` 动作调用；
4. 核对线上 `media`、`music`、`mihomo` 容器 ID 与启动时间零变化；
5. 用 Chromium 实测并附 3~4 张关键截图（Loom 新品牌侧栏与插件管理页、任务看板运行态、通知插件渠道配置与微信/QQ 绑定/测试投递态），并汇报 3 个仓库的最新提交链接与 OpenClaw 微信/QQ 协议调研要点。
