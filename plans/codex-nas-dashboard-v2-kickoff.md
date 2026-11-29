# Codex 实施手册 — NAS 看板 v2 专业重构（磁盘阵列 · 实时 I/O · 运维驾驶舱）

本手册指导 **Codex** 按 [`docs/20-nas-dashboard-v2-pro-and-disks.md`](../docs/20-nas-dashboard-v2-pro-and-disks.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md)，将 `Tsutomu-miku/loom-plugins/plugins/nas-dashboard` 全面升级为专业 NAS 运维驾驶舱，补齐物理磁盘、RAID 阵列拓扑、逐盘实时读写 I/O 与专业交互式趋势图表，并在 QNAP 常驻工作台完成实机验收。

> **安全与运维红线**：
> - **绝不重启、修改或影响 QNAP 线上 `media`、`music`、`mihomo` 容器，也绝不重建 `debian-runtime`**（全部 5 块硬盘、RAID 阵列与 `/proc/diskstats` 均已验证在 `debian-runtime` 容器内免特权直接可读）；
> - **绝不读取或输出硬盘完整序列号（`serial`）**，绝不泄露任何 Token / Secret；
> - 全部改动收敛在 `loom-plugins/plugins/nas-dashboard/`（除非发现必须的极小通用 CSS 修复，否则不动 Loom 微内核）；
> - 升级 `metrics.sqlite` 必须平滑 `ALTER TABLE ADD COLUMN`，**绝不删除或丢失已有历史数据与用户设置**；
> - 升级 QNAP 常驻工作台前必须先备份 `profile.yaml` 与 SQLite 数据库。

---

## 1. 必读真源

1. [`docs/20-nas-dashboard-v2-pro-and-disks.md`](../docs/20-nas-dashboard-v2-pro-and-disks.md) — 本轮 v2 磁盘遥测、视觉信息架构与图表交互真源
2. [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — Loom 官方双主题 Token 与 `.lm-*` 原语规范

---

## 2. 分步实施清单（5 步）

### Step 1：升级 `collector.mjs` — 真实物理盘、RAID 阵列、逐盘 I/O 与精细 CPU/内存采集
1. **物理磁盘动态发现（零硬编码）**：
   - 遍历 `/sys/block` 中匹配 `/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+)$/` 的块设备，读取 `device/vendor`、`device/model`、`device/rev` / `device/firmware_rev`、`device/state`、`device/transport`、`device/queue_depth`、`queue/rotational`、`size`（× 512 字节）；严格不采集/不暴露 `serial`；
   - 自动识别介质类型：`nvme` / `hdd` / `ssd`；
2. **逐盘与阵列实时 I/O（`/proc/diskstats`）**：
   - 基于相邻采样间隔精确计算每块物理盘及每个 `md*` 阵列的 `readBytesPerSec`、`writeBytesPerSec`、`readIops`、`writeIops`、`utilPct`（`io_ticks_ms` 差值占比，钳制 `0~100`）、`avgLatencyMs`、`inFlight` 以及历史累计 `totalReadBytes` / `totalWriteBytes`；
   - 启动基线预采样一并覆盖 `/proc/diskstats`，避免首屏全部显示 `—`；
3. **RAID 阵列拓扑解析（`/proc/mdstat` + `/sys/block/md*/md/*`）**：
   - 解析阵列名、级别（`raid5` / `raid1` 等）、状态、原始容量、Chunk 大小、`raidDisks`、`activeDisks`、`degraded`、`syncAction`、`syncPct`（重建/校验进度）、以及每个成员盘（`partition`、`disk`、`slot`、`spare`、`faulty`、`up`）；
   - 将阵列归属反写到物理盘的 `arrays` 字段；
   - 按 `docs/20` 规则自动区分 **`role: "data"`（数据阵列，如 `md1`、`md2`）** 与 **`role: "system"`（内部系统/Swap 小阵列，如 `md9`/`md13`/`md256`/`md321`/`md322`）**；
4. **CPU / 内存 / 存储卷 / 主机身份增强**：
   - `/proc/stat` 细化输出 `userPct`、`systemPct`、`iowaitPct`；
   - `/proc/meminfo` 细化输出 `activeUsedBytes`（真实进程占用）、`cacheBytes`（Buffers+Cached+SReclaimable）、`availableBytes`、`freeBytes`；
   - `/proc/mounts` 为每个监控存储卷补充 `device` 与 `fsType`；
   - 补充主机名 `os.hostname()` 与内核版本 `os.release()`。

### Step 2：升级 `host.mjs` — SQLite 平滑迁移、RAID 降级告警与 `nas-dashboard.disks` Action
1. `metrics.sqlite` 启动时用 `PRAGMA table_info(samples)` 检测并平滑追加 `cpu_iowait_pct`、`disk_read_bps`、`disk_write_bps` 列（零损保留历史数据），10s 内存缓冲与 60s 持久采样同步写入聚合磁盘读写速率与 `cpu_iowait_pct`；
2. 新增数据 RAID 阵列降级告警开关（默认开启，只针对 `role === "data"` 的阵列，降级时触发 `level: "error"` 通知，带连续确认与冷却去重，不因系统内部小阵列误报）；
3. 扩展 `nas-dashboard.overview` 与 `nas-dashboard.history` 输出，并新增只读 Action **`nas-dashboard.disks`**（`risk: "read"`），向 `loom-bot` 与 MCP 客户端透明暴露完整磁盘/阵列/I/O 状态；
4. 新增 `/disks` 或将完整磁盘/阵列数据纳入 `/overview` 与 `/status`（`/status` 附 `raidDegraded` 供顶栏微挂件高亮警示）。

### Step 3：全面重设计专业 UI（`ui/entry.js`、`ui/charts.js`、`ui/style.css` 等，中英文同步）
严格按 `docs/20` 第二节打造 TrueNAS SCALE / Grafana / Linear 级专业运维控制台质感：
1. **顶部主机身份条 + `.lm-tabs` 4 Tab**：`总览` · `磁盘与存储` · `性能趋势` · `服务与告警`；
   - 顶部紧凑展示主机名、CPU 规格、内核版本、连续运行时长、实时呼吸点与 `[立即刷新]`；
2. **`总览` Tab（黄金比例非对称驾驶舱）**：
   - Row 1：4 联专业遥测卡（带等宽大数字、细腻分解信息、多段式内存构成条、4 核温度迷你胶囊、磁盘读写 + `md1 RAID5` 健康徽标、底部低透明渐变 Area Sparkline）；
   - Row 2：左 1.45fr（存储池容量大条 + 数据阵列状态条 + **物理硬盘实时状态紧凑表**）+ 右 1fr（Loom 动态生态态势卡片 + 快捷服务导航墙）；
3. **`磁盘与存储` Tab（专业存储专页）**：
   - 顶部存储汇总指标条（盘数/介质构成、物理总容量、数据阵列健康数、聚合读写与 IOPS）；
   - 数据 RAID 阵列拓扑卡（含 **成员盘位可视化槽阵 `[sda3 · 正常]`**、Chunk/Sync 状态与实时聚合吞吐）+ 底部 `<details>` 可展开「系统内部阵列」；
   - 全幅物理硬盘详细表格（`.lm-table`，设备/介质/厂商型号/固件/容量/归属阵列/状态/实时读写/IOPS/繁忙度条与延迟/累计读写）+ 透明能力注释；
   - 存储卷挂载明细表（含设备源与文件系统类型）；
4. **`性能趋势` Tab（专业可交互原生 SVG 监控图）**：
   - `.lm-segmented` 支持 **`实时 10 分钟`** / **`1 小时`** / **`6 小时`** / **`24 小时`** 切换；
   - 5 张专业 SVG 面积折线图（CPU 含 `IOwait` 辅线、内存、磁盘读/写双曲线、网络 RX/TX 双曲线、CPU 温度含阈值参考线），全部带 Y 轴刻度与虚线参考网格、X 轴真实时间、图例、`当前 / 平均 / 峰值` 统计，以及 **零依赖鼠标悬浮垂直准星与精确 Tooltip 读数**；
5. **`服务与告警` Tab**：补充「数据 RAID 阵列降级告警」开关与阈值设置。

### Step 4：自动化测试与合入 `main`
- 补齐全面单元测试：物理盘/HDD/NVMe 解析（含不泄露 `serial` 断言）、`/proc/diskstats` 差值与 util% 计算、`/proc/mdstat` 正常/降级/重建与 data/system 分层、`metrics.sqlite` 旧库 `ALTER TABLE` 无损迁移、RAID 降级告警（且系统阵列不误报）、`nas-dashboard.disks` Action 与图表格式化；
- 在 `loom-plugins` 跑通全部 `typecheck / lint / test / build` 并推送合入 `main`。

### Step 5：QNAP 常驻工作台热更新与实机视觉/功能验收（`http://192.168.31.82:3081/`）
1. 备份常驻工作台 `profile.yaml` 与 SQLite（含已有 `nas-dashboard/metrics.sqlite`）；热更新 `nas-dashboard` 插件并核验旧历史采样与已有配置零丢失；
2. **实机验证（绝不动线上 `media`/`music`/`mihomo` 与 `debian-runtime`）**：
   - 总览页实机展示真实主机身份（`tsumikustore · N5105 · Linux 5.10.60-qnap`）、4 联专业遥测卡（多段内存条、4 核温度胶囊、实时磁盘读写与 `md1 RAID5` 徽标）与黄金双栏物理盘表 + Loom 生态卡片；
   - 「磁盘与存储」专页实机完整呈现 `md1`（RAID5 4× 4TB 酷狼 `[4/4]` 盘位矩阵）、`md2`（NVMe）、折叠的系统内部阵列以及 5 块物理硬盘的实时读写/IOPS/繁忙度/累计读写表格；
   - 「性能趋势」页实机呈现 5 张带刻度网格、面积填充、双曲线图例与鼠标悬浮准星读数的专业 SVG 图表；
   - 在 `loom-bot` 实测经 `loom mcp` 透明调用 `nas-dashboard.disks`，确认 Bot 准确回报真实硬盘型号与 `md1 RAID5 [4/4]` 健康状态；
   - 核对已有业务数据无损，线上 `media`/`music`/`mihomo` 与 `debian-runtime` 容器 ID 及启动时间完全不变；
3. 用 Chromium 在 1440×900 与 1024×768 下实拍暗/浅双主题 **5 张实机截图**（暗色总览驾驶舱、暗色磁盘与存储专页、暗色性能趋势 5 图、浅色总览抽检、浅色磁盘与存储抽检），汇报最新提交链接。
