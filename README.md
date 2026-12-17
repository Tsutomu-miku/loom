<p align="center">
  <img src="web/public/brand/loom-mark.svg" alt="Loom Logo" width="72" height="72" />
</p>

<h1 align="center">Loom</h1>

<p align="center">
  <strong>面向人类与 AI Agent 的单中心多设备插件工作台与能力控制面</strong><br />
  Keep your brain &amp; private data on your own NAS / Homelab, and weave every machine, tool, and AI agent into one workbench.
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="ARCHITECTURE.md">系统架构</a> ·
  <a href="docs/README.md">设计文档</a> ·
  <a href="https://github.com/Tsutomu-miku/loom-plugins">官方插件库</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white" alt="Node.js 24" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/MCP-Compatible-111827" alt="MCP Compatible" />
  <img src="https://img.shields.io/badge/Architecture-Single%20Center%20%2B%20Multi--Daemon-4F46E5" alt="Single Center + Multi-Daemon" />
  <img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License" />
</p>

---

## 什么是 Loom？

**Loom** 是一个自托管的 **微内核插件工作台与能力控制面（Capability Control Plane）**。它最初诞生于个人 NAS / Homelab 运维与 AI Agent 协作的真实痛点：

- 工具分散在多台主机（家庭 NAS、云主机、开发机）和多个 Web 端口，人和 Agent 都要反复切页面或靠 SSH 猜路径；
- 像重型单体管理套件那样把一切硬编码在一起，难以按需拆分、独立升级和替换；
- 给 AI Agent 开放本机或 Docker 权限风险太高，缺少统一的能力发现、参数校验、干跑预演（`dry_run`）、人工审批与审计日志。

Loom 用一套极简但完整的架构解决这些问题：**一个位于你私密数据中心的单一全局大脑（Loom Server） + 任意多台轻量远程守护进程（`loom node`） + 粘贴 GitHub 链接即可热装的插件生态**。

---

## 核心特性

### 1. 单中心大脑，多设备打平（Single Center + Multi-Daemon）
- **数据主权完全归你**：唯一大脑跑在你最信任的设备（如家庭 NAS / Homelab）上，所有 SQLite 运行审计、长期记忆、渠道登录态、连接器凭据与节点令牌永不落盘云端。
- **反连 WSS 隧道，零家庭宽带开端口**：云主机、笔记本或边缘设备以 `loom node` 轻量 Daemon 主动出站连回中心；也可搭配无状态公网反代网关 + 受限加密反向隧道，实现局域网与公网访问同一大脑。
- **统一单侧边栏 + 中心插件编排**：无需在不同设备的「平行宇宙」间切换。所有在线 Daemon 的插件直接并入同一条侧边栏（远程插件仅带轻量设备角标）；在中心 `/plugins` 页面切换目标设备，即可直接粘贴 GitHub 链接远程安装、更新、启停或卸载插件。
- **跨设备总线透明融合**：`actions`、`ui/http`、`plugins`、`engines`（AI 执行引擎）与 `summaries`（看板态势摘要）五条内核总线均在底层跨设备打平。

### 2. 微内核 +「万物皆插件」（Microkernel & Plugin Ecosystem）
- **六大内置内核总线**：控制面只保留最小稳定微内核，向插件提供 `actions`、`routes / ui slots`、加密 `kv`、`events`、`engines`、`channels` 与 `summaries` 能力。
- **粘贴 GitHub 链接即装即用**：支持直接粘贴 GitHub 仓库或子目录链接，自动解析清单、预览插件与版本提交并一键安装、检查更新与卸载，支持零构建脚本插件与完整 ESM / Shadow DOM 应用插件。
- **语言无关的托管契约**：既支持同进程 TypeScript/JS Host 插件，也支持通过 `manifest.yaml` 纳管任意 Bash / Python / Go 脚本或外部服务适配器。

### 3. 人类与 AI Agent 双一等公民（Human + Agent Native）
- **同一份 Action Schema 驱动三套入口**：
  - **Web 控制台**：自动生成参数表单、展示技能指南（Skills）、流式 SSE 实时日志、运行审计与审批队列；
  - **MCP Server**：基于 `@modelcontextprotocol/sdk` 提供两级发现（`catalog_list` → `describe_action` → `invoke_action`），避免把上百个工具 Schema 一次性塞爆上下文；
  - **CLI**：与 MCP 严格对等的 `loom` / `nas-hub` 命令行工具，支持 `--json` 结构化输出。
- **风险分级与审批流**：每个 Action 声明 `read` / `write` / `confirm` 风险等级与 `supports_dry_run`；高危写操作支持预演、人工审批与并发互斥锁（`concurrency_key`）。

### 4. 默认安全与最小权限边界
- **加密存储与自动脱敏**：插件私有 KV 采用 `AES-256-GCM` 落盘加密；控制面在日志、节点快照、摘要与 MCP 返回链路自动擦除已注册凭据与 Token。
- **零凭据外泄的跨节点 MCP Bridge**：运行在远程 Daemon 上的 AI 引擎调用中心能力时，不向远端传递中心长期 Token，而是通过单次运行绑定的 WSS 白名单代理（`hub.mcp_http`）受控执行与审计。
- **权限隔离**：Docker 宿主机写权限可收敛至独立白名单代理容器，不向普通 Agent 环境暴露 `docker.sock`。

---

## 系统架构

```mermaid
flowchart TB
  subgraph Clients["统一入口层 (Human + AI Agents)"]
    Web["Web 控制台\n(统一单侧边栏 / 动态表单 / 插件编排 / 审批)"]
    CLI["Loom CLI\n(loom / nas-hub --json)"]
    Agent["外部 AI Agent\n(Codex / Claude / DSH / Multica)"]
  end

  subgraph Gateway["可选无状态公网网关 (零业务数据)"]
    Proxy["HTTPS / WSS / SSE 反向代理\n+ 受限 SSH -R 加密反向隧道"]
  end

  subgraph Center["唯一全局大脑 · Loom Server (NAS / Homelab)"]
    API["HTTP API / SSE / Auth\n(Bearer + 短期模块 Cookie + 风险审批)"]
    MCP["MCP Server (stdio 两级发现)"]
    Kernel["Microkernel 微内核\nActions · Routes/UI · KV · Events · Engines · Channels · Summaries"]
    Nodes["NodeRegistry (WSS 控制隧道)\n跨节点 Action / HTTP / Plugin / Engine / Summary 透明路由"]
    DB[("SQLite WAL + AES-256-GCM KV\n运行审计 · 审批 · 节点 · 加密配置")]
    LocalPlugins["本机插件\n(Dashboard / Connectors / Memory / Bot / Channels ...)"]
  end

  subgraph Daemons["远程轻量 Daemon · loom node (任意设备)"]
    Cloud["云主机 Daemon\n(loom node --hub wss://...)"]
    Laptop["开发机 / 边缘设备 Daemon\n(loom node --hub wss://...)"]
  end

  Web --> API
  Web -. 公网访问 .-> Proxy -. 加密反向隧道 .-> API
  CLI --> API
  Agent -->|"MCP (stdio)"| MCP --> API
  API --> Kernel
  API --> Nodes
  Kernel --> LocalPlugins
  Kernel --> DB
  Nodes <==>|"出站 WSS 反向隧道"| Cloud
  Nodes <==>|"出站 WSS 反向隧道"| Laptop
```

> 更深入的模块划分、协议帧设计、跨节点安全模型与目录结构请参阅 **[ARCHITECTURE.md](ARCHITECTURE.md)**。

---

## 官方与生态插件

Loom 主仓保持纯净空工作台启动，所有业务能力按需从插件仓库一键安装：

| 仓库 | 代表插件 | 简介 |
| --- | --- | --- |
| [**Tsutomu-miku/loom-plugins**](https://github.com/Tsutomu-miku/loom-plugins) | `nas-dashboard` | 实时主机指标、物理磁盘与 RAID 拓扑、24 小时趋势、服务探活与跨设备插件摘要聚合 |
| | `docker-manager` | Compose 与独立容器镜像检查、代理拉取升级与旧版安全回滚 |
| | `connectors` | 统一连接 qBittorrent、Jellyfin、Mihomo、MoviePilot 与通用声明式 HTTP，支持受控只读查询与三档写权限 |
| | `channels` | 微信 iLink、QQ Bot / OneBot 与 Webhook 统一双向收发通道 |
| | `notification-center` | 网页收件箱、顶栏铃铛、分类聚合与外部通知路由 |
| | `ai-engines` | 统一接入本机/远端 AI 引擎（Codex / DSH 等）、动态拉取模型目录与隔离执行 |
| | `memory` | Markdown 核心记忆、每日情景日志与全文检索服务 |
| | `loom-bot` | 基于引擎、记忆与渠道的连续对话机器人，通过受控 MCP 安全操作全平台能力 |
| | `subscriptions` | 个人订阅与续费管理面板 |
| [**Tsutomu-miku/dsh-task-board**](https://github.com/Tsutomu-miku/dsh-task-board) | `task-board` | 双宿主可复用的 AI 编程任务看板（Shadow DOM 全画布嵌入 + 标准 Loom Actions） |

---

## 5 分钟快速开始

### 环境要求

- **Node.js 24**（内置 `node:sqlite`）
- **pnpm 10+**
- **Git**

### 1. 安装依赖与构建

```bash
git clone https://github.com/Tsutomu-miku/loom.git
cd loom
pnpm install --frozen-lockfile
pnpm build
```

### 2. 启动 Loom 控制面

```bash
export LOOM_ADMIN_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
echo "Admin Token: $LOOM_ADMIN_TOKEN"

pnpm start
```

浏览器打开 **`http://127.0.0.1:3080`**，粘贴上面生成的 `LOOM_ADMIN_TOKEN` 登录即可进入工作台。

> 如需在本地离线演示（Mock 模式），可使用 `LOOM_MOCK=1 pnpm start`。

### 3. 一键安装插件

1. 登录 Web 控制台，进入左侧 **「插件管理」**（`/plugins`）；
2. 点击 **「+ 添加插件」**，粘贴 `https://github.com/Tsutomu-miku/loom-plugins` 或 `https://github.com/Tsutomu-miku/dsh-task-board`；
3. 预览插件列表，勾选需要的插件点击安装，侧边栏与能力目录立即热加载生效。

### 4. 接入 AI Agent（MCP & CLI）

在启动控制面时配置一个受限的 Agent Token：

```bash
export DEV_AGENT_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export LOOM_AGENTS="$(node -p 'JSON.stringify([{ name: "local-agent", token: process.env.DEV_AGENT_TOKEN, allow_write: false }])')"
```

- **作为 stdio MCP Server 接入 Codex / Claude Desktop / Cursor / DSH**：
  ```json
  {
    "mcpServers": {
      "loom": {
        "command": "node",
        "args": ["/path/to/loom/control-plane/dist/cli.js", "mcp"],
        "env": {
          "LOOM_API_URL": "http://127.0.0.1:3080",
          "LOOM_TOKEN": "<YOUR_AGENT_TOKEN>"
        }
      }
    }
  }
  ```
- **通过 CLI 发现与调用**：
  ```bash
  export LOOM_API_URL="http://127.0.0.1:3080"
  export LOOM_TOKEN="$DEV_AGENT_TOKEN"

  pnpm --silent loom catalog --compact
  pnpm --silent loom describe <tool.action> --json
  pnpm --silent loom run <tool.action> --input '{}' --json
  ```

[Loom CLI 使用指南](docs/cli-guide.md)包含默认等待、文件与管道输入、批量只读调用和 MCP 的用法。

### 5. 接入第二台设备（`loom node`）

1. 在中心工作台打开 **「设备管理」**（`/nodes`），点击 **「添加设备」**，获取一次性签发的节点 Token（`loom_node_...`）并保存为 `0600` 权限文件 `loom-node.token`；
2. 在目标主机上启动轻量 Daemon（出站主动连接，无需在目标机开入站端口）：
   ```bash
   node control-plane/dist/cli.js node \
     --hub https://your-loom-gateway.example \
     --token-file ./loom-node.token
   ```
3. 设备上线后，即可直接在中心 `/plugins` 切换目标设备为其远程安装插件，远程插件将带设备角标直接出现在统一侧边栏中。

### 6. 使用内置终端

在需要开放 shell 的目标设备上，为 Loom 进程设置 `LOOM_TERMINAL=1` 并重启。中心本机设置控制本机终端，远程设备设置在 `loom node` 进程上，两端需要运行支持终端的版本。登录工作台后，从 **「终端」** 选择设备并点击 **「连接终端」**。

- Shell 使用目标设备上的 Loom 进程账号和文件系统。Loom 运行在容器或 chroot 里时，shell 从对应环境启动。只对信任的设备和管理员使用此功能。
- 远程会话走设备已建立的连接。中心的 HTTPS 代理需要转发 `/api/v1/terminal/connect` 的 WebSocket Upgrade。
- 会话关闭、离开页面或空闲 15 分钟后结束。终端输入和输出仅在会话中传输，浏览器提供临时滚动历史。
- PTY 依赖随应用安装。若目标架构没有预编译包，安装依赖需要相应的本机编译工具链（Linux 通常为 Python 3、make 和 C++ 编译器）。Mock 模式不会开放 shell。

---

## 目录结构

```text
loom/
├── control-plane/      # 控制面后端（微内核、插件加载器、NodeRegistry、执行器、MCP Server、CLI）
├── web/                # 统一 Web 控制台（React 19 + Vite + Tailwind CSS v4 + 动态插件槽位）
├── specs/              # 正式 JSON Schema（manifest / plugin / pack / profile / action / event）
├── deploy/             # 生产常驻与可选反向隧道部署脚本（含 QNAP 容器化参考）
├── profiles/           # 默认工作台装配配置
├── docs/               # 系统设计文档与架构演进 RFC（见 docs/README.md）
├── plans/              # 历史迭代实施手册归档
├── ARCHITECTURE.md     # 当前系统架构总览
├── CONTRIBUTING.md     # 开发与贡献指南
└── SECURITY.md         # 安全模型与漏洞反馈
```

---

## 故障排查

在「运行记录」展开「控制面故障记录」。输入通知上的短编号（含或不含 `#`）、运行编号、插件标识或错误码。展开时读取一次，点击「刷新记录」重新加载。这里显示当前中心进程最近 200 条故障，重启清空。日志输出同时按行写到标准错误流，可交给已有的服务日志系统轮转。

管理员可通过 `GET /api/v1/diagnostics` 读取同一份倒序列表 `failures`。每条含 UTC 时间 `ts` 和事件 `event`，按需带上注册标识、HTTP 状态、耗时、运行编号或投递编号。包含 HTTP 5xx、运行失败和超时、插件加载与生命周期异常、事件处理失败、引擎和渠道失败。远端节点有自己的进程日志。

诊断记录仅采集指定字段。请求地址、原始错误文本、消息内容、命令、收件人及凭据均不作为日志字段。通知投递编号和微信凭据时长需要配套的 Channels 插件。凭据时长指本地首次观察到该凭据到发送时的间隔，缺失代表未知。

## 本地开发与质量门禁

```bash
pnpm typecheck   # TypeScript 全量类型检查
pnpm lint        # ESLint + Prettier 格式检查
pnpm test        # 构建并运行全部控制面集成与协议测试
```

前端热更新开发模式：

```bash
pnpm --filter @nas-hub/web dev
```

---

## 文档导航

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — 当前版本的完整系统架构、微内核总线、多设备协议与安全边界
- **[control-plane/README.md](control-plane/README.md)** — 环境变量、HTTP/SSE API 与控制面运行说明
- **[web/README.md](web/README.md)** — Web 控制台本地开发与构建指南
- **[deploy/qnap/README.md](deploy/qnap/README.md)** — NAS 常驻运行、独立 Docker 代理与可选公网反向隧道部署参考
- **[docs/README.md](docs/README.md)** — 全部 25 篇设计规范与架构演进 RFC 分类索引

---

## 开源协议

本项目基于 **[MIT License](LICENSE)** 开源。
