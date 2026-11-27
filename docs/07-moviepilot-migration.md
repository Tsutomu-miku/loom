# 07. 绞杀者模式：用可组合媒体小工具渐进替代 MoviePilot

本文件指导如何依托 `nas-hub` 的「能力托管 + 轻量事件联动 + 统一通知」，**小步、可逆、零风险地逐步替代重型单体 MoviePilot**，而不必一口气重写一个新单体。

---

## 1. 为什么用「绞杀者模式（Strangler Fig）」？

MoviePilot 内部耦合了 6~8 个子域：站点管理、资源检索、订阅追更、下载器联动、入库整理/刮削重命名、媒体库刷新、通知推送、插件市场。

个人实际高频使用的往往只有其中一小部分。如果直接从零重写整套系统，周期长且风险大；而采用绞杀者模式：
- **始终保持现有媒体服务可用**，不中断日常看片；
- **每次只拆一个边界清晰的最小能力**，做成独立小工具接入 `nas-hub`；
- 每拆完一块并稳定跑 1~2 周后，就关掉 MoviePilot 里对应的开关/插件；
- 最终当你真正用到的能力都独立出来时，MoviePilot 自然退役，且每一块小工具都可以独立升级、替换或交给 AI 重写。

---

## 2. 媒体能力的模块化拆解蓝图

```mermaid
flowchart LR
  subgraph Adapters["第 1 步: 存量基础适配器 (Adapter)"]
    QB["qb-adapter\n(查任务 / 推送种子 / 状态事件)"]
    JF["jellyfin-adapter\n(刷新媒体库 / 查询已入库)"]
    NET["storage-115-adapter\n(可选: 网盘同步/查询)"]
  end

  subgraph MicroTools["第 2~3 步: 逐个拆出的独立媒体小工具 (Script / Service)"]
    SEARCH["media-search\n(资源检索, 人类/Agent 共用)"]
    SUB["media-watchlist\n(轻量追更订阅, 独立 SQLite)"]
    ORG["media-organizer\n(识别 / TMDB 刮削 / 硬链重命名)"]
  end

  subgraph Core["nas-hub 控制面底座"]
    EV["轻量事件总线"]
    NOTIF["统一通知网关"]
    MCP["MCP / Web 面板"]
  end

  MCP --> SEARCH
  SUB -->|"定时检索"| SEARCH
  SEARCH -->|"push_torrent"| QB
  QB -->|"event: media.download.completed"| EV
  EV --> ORG
  ORG -->|"event: media.organized"| EV
  EV --> JF
  EV --> NOTIF
```

---

## 3. 分阶段替代路线

### Phase 0：先纳管，零破坏（建立统一操作面）
**目标**：不动 MoviePilot 的任何现有逻辑，先让 `nas-hub` 与 AI Agent 能看见并安全操作周边基础设施。
- 接入 `qb-adapter`（`read`：列出种子/下载进度/目录；`write`：添加种子/暂停恢复）；
- 接入 `jellyfin-adapter`（`read`：查库内影片是否已存在；`write`：触发局部目录扫描）；
- 可选接入只读 `moviepilot-adapter`（查状态/触发备份），作为过渡期观测窗口。

**收益**：此时 DSH / Codex 已经可以通过 `nas-hub` 统一回答「某部剧下完了没」「Jellyfin 里有没有」这类问题，不再需要 SSH 或写一次性脚本。

### Phase 1：拆出第一个高内聚小工具（推荐从「入库整理/通知」或「只读巡检」起步）
**候选切入点（三选一，按你的实际痛点定）**：
1. **方案 A：下载完成通知 + 状态巡检**（最轻、风险为零）
   - 定时检查 `qb-adapter` 完成项，走 `nas-hub` 统一通知网关发结构化消息，先替换掉 MoviePilot 的通知模块。
2. **方案 B：独立入库整理与硬链刮削（`media-organizer`）**（价值最高）
   - 给定源目录与目标媒体库，调用 TMDB 识别剧集/电影信息，先支持 `dry_run: true` 输出完整「源路径 → 目标路径」映射预览；
   - 确认后用**硬链接（hardlink）**而非移动/删除（保护 qBittorrent 做种，零数据丢失风险）；
   - 完成后发出 `media.organized` 事件 → 自动触发 `jellyfin-adapter.refresh` 与 `core.notify.send`。
   - **验证策略**：先在一个独立测试下载目录试跑 1~2 周，确认命名与刮削完全符合习惯后，再关闭 MoviePilot 的自动整理。
3. **方案 C：按需资源检索 + Agent 联动（`media-search`）**
   - 封装你真正使用的 1~2 个索引源（如 Jackett / 特定接口），提供标准化检索 Action；
   - 以后直接在聊天里对 Agent 说「帮我找 XXX 的 4K 资源并推给 qBittorrent」，Agent 调用 `media-search` + `jellyfin-adapter` 查重 + 给你看候选列表 + 经确认后调 `qb-adapter` 推送。

### Phase 2：补齐轻量追更（按需）
- 如果确实需要自动追新剧/新番，再加一个极简的 `media-watchlist` 常驻小服务（独立 SQLite，仅记录「TMDB ID / 季集 / 清晰度偏好 / 上次检查时间」），复用 `media-search`、`qb-adapter` 和控制面 Cron 调度，不再自带一套通知和下载管理。

### Phase 3：平稳下线 MoviePilot
- 对照清单确认仍在使用的功能已 100% 迁出；
- 停止 MoviePilot 定时任务观察 2 周无回退需求；
- 归档最终配置备份后停用容器。

---

## 4. 媒体小工具的设计铁律

1. **绝不触碰原视频文件的破坏性删除**：默认使用硬链接（`ln`）或软链接；任何删文件操作必须独立成 `risk: "confirm"` Action 且支持 `dry_run`。
2. **每个小工具数据自治**：各自拥有 `$NASHUB_DATA_DIR` 下的独立 SQLite/JSON 状态，禁止多个工具共享读写同一张表；跨工具协作一律走标准 Action 调用或 Event。
3. **Agent 与人类共用同一套检索/整理能力**：不要为 Agent 单独写一套逻辑，只要契约清晰，人类点面板按钮和 Agent 调 MCP 走完全同一条执行链。
