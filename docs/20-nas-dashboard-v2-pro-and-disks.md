# 20. NAS 看板 v2 专业重构规范（磁盘阵列 · 实时 I/O · 专业运维驾驶舱）

> **背景**：v1 版本的 `nas-dashboard` 已打通主机遥测、`summaries` 生态摘要与 Loom MCP 能力，但在**专业运维深度**与**视觉信息架构**上仍停留在基础卡片水平：
> 1. **缺失核心存储与磁盘维度**：NAS 最核心的资产是硬盘与 RAID 阵列，v1 只展示了一个目录容量百分比，看不到 **物理硬盘清单（型号、介质、固件、容量、健康状态）**、看不到 **RAID 阵列拓扑与降级/重建状态**、也看不到 **每块盘与阵列的实时读写吞吐（MB/s）、IOPS 与繁忙度（util%）**；
> 2. **信息层级与图表质感不够专业**：v1 顶部 4 张均分卡片偏单薄（把温度和网络生硬拼在一张卡）、内存没有多段构成拆解、CPU 没有 `user / sys / iowait` 细分、趋势图缺乏面积填充、双曲线图例、真实时间戳刻度与鼠标悬浮准星读数，缺少 TrueNAS SCALE / Grafana / Linear 风格的专业运维指挥台质感。
>
> **实机硬件探测已证实**：在 QNAP `debian-runtime` 容器内（**零额外特权、无需重建容器**）可直接实时读取全部 5 块物理硬盘（`sda`~`sdd` 4× Seagate IronWolf 4TB HDD + `nvme0n1` Samsung 256GB NVMe SSD）、`/proc/mdstat` 与 `/sys/block/md*/md/*` 完整 RAID 阵列拓扑（`md1` RAID5 `[4/4] [UUUU]`、`md2` NVMe 等）、`/proc/diskstats` 逐盘实时读写 I/O，以及 `/proc/stat` CPU 分项与 `/sys/class/hwmon` 4 核温度。
>
> 本规范将 `nas-dashboard` 全面升级为 **v2 专业运维驾驶舱**（全部改动收敛在 `loom-plugins/plugins/nas-dashboard/`，零微内核破坏、零容器改动、平滑兼容已有 `metrics.sqlite` 与用户配置）。

---

## 一、新增专业磁盘与存储遥测采集（`collector.mjs`）

全部采集均为免特权只读 Linux procfs / sysfs 解析，**零硬编码设备名**（动态遍历 `/sys/block`、`/proc/mdstat`、`/proc/diskstats`），并在无该文件的环境（如 macOS/CI 测试）优雅降级返回空数组，同时支持注入 mock 文件系统做完整单测。

### 1.1 物理磁盘动态发现（`/sys/block/{sd*,nvme*}`）

动态筛选真实物理块设备（匹配 `/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+)$/`，排除 `loop*` / `ram*` / `dm-*` / `nbd*` / `fbdisk*`）：

```ts
export interface PhysicalDiskMetrics {
  name: string;               // 如 "sda"、"nvme0n1"
  media: "hdd" | "ssd" | "nvme"; // nvme* => "nvme"; rotational==="1" => "hdd"; else "ssd"
  vendor?: string;            // /sys/block/<dev>/device/vendor（如 "Seagate"）
  model: string;              // /sys/block/<dev>/device/model（如 "ST4000VN006-3CW1"）
  firmware?: string;          // device/rev 或 device/firmware_rev（如 "SC60" / "EXD7201Q"）
  transport?: string;         // device/transport（如 "pcie"）或 "sata"
  sizeBytes: number;          // Number(size) * 512
  state: string;              // device/state（如 "running" / "live"）
  queueDepth?: number;        // device/queue_depth
  arrays: string[];           // 所属 RAID 阵列名（反查自 /proc/mdstat，如 ["md1"]）
  io: {
    readBytesPerSec: number | null;
    writeBytesPerSec: number | null;
    readIops: number | null;
    writeIops: number | null;
    utilPct: number | null;   // 0~100，基于 diskstats 字段 10 (io_ticks_ms) / elapsedMs
    avgLatencyMs: number | null; // 基于读写耗时增量 / 总 IO 次数增量
    inFlight: number;         // diskstats 字段 9 (当前队列中 IO 数)
    totalReadBytes: number;   // 累计读取字节（sectors_read * 512）
    totalWriteBytes: number;  // 累计写入字节（sectors_written * 512）
  };
}
```

> **隐私与安全约束**：严禁读取或暴露原始硬盘完整序列号（`serial`）到页面或公开接口；对未知路径做好边界裁剪与异常处理。

### 1.2 RAID 阵列拓扑与健康状态（`/proc/mdstat` + `/sys/block/md*/md/*`）

解析 `/proc/mdstat` 及每个 `md*` 的 sysfs 节点：

```ts
export interface RaidMemberStatus {
  partition: string;          // 如 "sda3"
  disk: string;               // 归属物理盘名，如 "sda" / "nvme0n1"
  slot: number;               // 槽位序号
  spare: boolean;             // (S)
  faulty: boolean;            // (F)
  up: boolean;                // 从 [UUUU] / [U_] 映射对应在线态
}

export interface RaidArrayMetrics {
  name: string;               // 如 "md1"、"md2"
  role: "data" | "system";    // 自动分类：容量 >= 16 GiB 且非 md9/md13/md256/md321/md322 归为 "data"，其余归为 "system"
  level: string;              // "raid5" | "raid1" | "raid0" | "raid10" | ...
  state: string;              // "active" | "inactive" 等
  arrayState?: string;        // sysfs md/array_state（如 "clean" / "active" / "write-pending"）
  sizeBytes: number;          // blocks * 1024
  chunkBytes?: number;        // sysfs md/chunk_size
  raidDisks: number;          // 设计盘数，如 4
  activeDisks: number;        // 当前在线盘数，如 4
  degraded: number;           // sysfs md/degraded 或 (raidDisks - activeDisks)
  health: "healthy" | "rebuilding" | "degraded"; // degraded>0 且非重建 => degraded；syncAction 非 idle => rebuilding；否则 healthy
  syncAction?: string;        // "idle" | "resync" | "recovery" | "check" | "repair"
  syncPct?: number | null;    // 重建/校验百分比（如解析 sync_completed 或 mdstat 进度）
  members: RaidMemberStatus[];
  io: {
    readBytesPerSec: number | null;
    writeBytesPerSec: number | null;
    readIops: number | null;
    writeIops: number | null;
    utilPct: number | null;
  };
}
```

> **数据阵列 vs 系统内部阵列智能分层（极关键的专业体验）**：
> QNAP 底层会自动创建 `md9` / `md13` / `md256` / `md321` / `md322` 等几百 MB ~ 几 GB 的系统分区/Swap 小阵列（例如单盘 NVMe 上 QNAP 会自带 `[2/1] [U_]` 的 `md321` swap mirror）。
> - 主视图优先突出 **数据阵列（`role === "data"`，如 `md1` RAID 5 11.15 TiB、`md2` NVMe 206 GiB）**；
> - `role === "system"` 的内部小阵列收纳在底部可展开折叠区，默认不触发误报警，只对 **数据阵列（`role === "data"`）** 的降级/故障默认触发高优先级告警！

### 1.3 CPU 分项与内存构成细分（升级已有采集）

- **CPU 分项（`/proc/stat` 第一行完整字段）**：
  - 除总 `pct` 外，同时计算 `userPct`（用户态）、`systemPct`（内核态）、`iowaitPct`（I/O 等待——对 NAS 存储瓶颈排查至关重要！）；
  - 额外解析当前主机名（`os.hostname()`）与内核版本（`os.release()`），用于顶部专业主机身份栏。
- **内存多段细分（`/proc/meminfo`）**：
  - 区分 `activeUsedBytes`（真实进程占用 = `MemTotal - MemFree - Buffers - Cached - SReclaimable`）、`cacheBytes`（`Buffers + Cached + SReclaimable` 可回收缓存）、`availableBytes`（`MemAvailable`）、`freeBytes`（`MemFree`），支撑总览页的**专业多段式内存条**（进程占用 + 缓存占用 + 空闲）。
- **存储卷增强**：
  - 除 `statfsSync` 容量外，从 `/proc/mounts` 匹配出该挂载点的**设备源（如 `/dev/mapper/cachedev1`）与文件系统类型（如 `ext4`）**，并在界面以等宽小字展示。

### 1.4 24 小时 SQLite 历史表平滑升级（零数据丢失）

- 在 `<dataDir>/metrics.sqlite` 的采样表中，启动时通过 `PRAGMA table_info(samples)` 检测并平滑执行 `ALTER TABLE ADD COLUMN`（若不存在）：
  - `cpu_iowait_pct REAL`
  - `disk_read_bps REAL`
  - `disk_write_bps REAL`
- 每次 10s 内存缓冲与 60s SQLite 采样同步写入聚合物理盘读写吞吐（汇总所有物理盘 `sd*` / `nvme*` 的 `readBytesPerSec` 与 `writeBytesPerSec`）及 `cpu_iowait_pct`。

---

## 二、专业视觉与信息架构重设计（Obsidian / TrueNAS / Grafana 质感）

严格沿用 Loom 官方设计 Token（`--bg-canvas` / `--bg-surface` / `--bg-elevated` / `--border-subtle` / `--status-*` / `--font-mono`）与标准 `.lm-*` 原语，**克制、高信息密度、等宽数字对齐（`tabular-nums`）、暗/浅双主题均清晰锐利、零花哨渐变与大阴影**。

### 2.1 顶部主机身份与状态条（Host Telemetry Header Strip）

替换之前单薄的两行标题，顶部紧凑呈现专业 NAS 节点身份：
- **左区**：页面标题 `NAS 看板` + 节点状态胶囊（绿/黄/红圆点 + 节点名）+ 单行等宽规格元信息条：`tsumikustore · Intel Celeron N5105 (4C) · Linux 5.10.60-qnap · 运行 70天 13小时`；
- **右区**：实时采样呼吸指示（`● 实时 · 10s`）+ `[立即刷新]` 按钮；
- **下方**：统一 `.lm-tabs` 下划线 4 Tab 导航：**`总览`** · **`磁盘与存储`** · **`性能趋势`** · **`服务与告警`**。

### 2.2 Tab 1 · `总览`（专业运维驾驶舱，黄金比例层次布局）

1. **Row 1 · 4 联专业遥测仪表卡（`.lm-grid-4`，统一精致高度、底部带渐变面积微折线 Area Sparkline）**：
   - **卡 1 · CPU & 负载**：大号等宽 `XX.X%` + `User X% · Sys X% · IOwait X%` 细粒度拆解 + `.lm-progress` + `Load 1.13 / 1.47 / 1.60` + 底部面积微折线；
   - **卡 2 · 内存构成**：大号等宽 `XX.X%` + `已用 / 总量 GiB` + **专业多段式内存条**（主色=进程占用，浅蓝/次级色=Buffers/Cached，底色=空闲）+ `缓存 X GiB · Swap X / X GiB` + 面积微折线；
   - **卡 3 · 磁盘 I/O & 阵列**：大号等宽实时总吞吐 `R XX / W XX MB/s`（或 `KB/s`）+ 总 IOPS + **RAID 状态胶囊（如 `md1 RAID5 [4/4] 健康` · `5 盘在线`）** + 点击「查看磁盘 →」直达 `磁盘与存储` Tab + 磁盘读写微折线；
   - **卡 4 · 温度 & 网络**：大号等宽 `XX°C` + **4 核温度紧凑芯片排（`C0 50°` `C1 50°` `C2 50°` `C3 50°`）** + 实时网卡 `eth0 · ↓ RX / ↑ TX` 双色速率显示 + 温度/网络微折线。
2. **Row 2 · 黄金比例双栏主工作区（宽屏 `grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr)`，窄屏自动单栏）**：
   - **左主栏（存储池 + RAID + 物理磁盘一眼掌控）**：
     - **存储池与阵列快览卡**：
       - 主存储池大条（`/dev/mapper/cachedev1 · ext4` · `6.9 / 10.6 TiB` · 剩余 `3.8 TiB` · 精细进度条）；
       - 紧凑数据阵列徽标条（如 `md1 · RAID5 · 4/4 [UUUU] · 正常`、`md2 · RAID1 · 1/1 [U]`，异常降级时醒目红标）；
     - **物理硬盘实时状态表**（`.lm-table` 紧凑版，等宽对齐）：
       - 列：`设备`（`sda` + `HDD` / `NVMe` 小标签）| `型号` | `容量` | `阵列` | `实时读 / 写` | `繁忙度`（迷你条 + `%`）| `状态`；
       - 卡片右上角带「全部存储详情 →」切到 `磁盘与存储` Tab。
   - **右副栏（Loom 生态态势 + 快捷服务导航）**：
     - **Loom 生态态势区**：动态渲染 `ctx.summaries.collect()` 返回的各插件摘要卡（Docker 容器 21 个实况、通知中心、账单订阅、渠道/AI 引擎），每张卡紧凑清晰、右上角「打开 →」无刷新跳转；
     - **快捷服务导航卡**：支持分组 `.lm-segmented` 筛选、`[+ 添加]`、`[探活]`，紧凑卡片网格带绿/红延迟点与外链跳转。

### 2.3 Tab 2 · `磁盘与存储`（专业存储与阵列专页）

1. **顶部存储总览摘要条**：总物理盘数（如 `5 块 · 4 HDD + 1 NVMe`）、物理总容量（`16.26 TB`）、数据阵列健康数（`2/2 健康`）、聚合实时读写吞吐与总 IOPS；
2. **RAID 阵列拓扑区（`.lm-grid-2` 排布数据阵列）**：
   - 每张阵列卡展示：阵列名（`md1`）+ 级别标签（`RAID 5`）+ 健康徽标（`健康` / `重建中 XX%` / `降级`）+ 原始容量 + Chunk 大小 + `sync_action` 状态 + 实时聚合读写速率与 IOPS；
   - **可视化盘位槽阵（Drive Bay Strip）**：把每个成员盘渲染为整齐的硬件槽位胶囊（如 `sda3 · 正常`、`sdb3 · 正常`、`sdc3 · 正常`、`sdd3 · 正常`，带绿/黄/红状态灯与盘符/型号提示；重建中附同步进度条）；
   - 下方提供 `<details>` 可展开折叠的 **「系统内部阵列（N 个）」**（展示 `md9` / `md13` / `md256` / `md321` / `md322` 的级别、盘数与状态，清晰标注为 QNAP 系统分区/Swap 内部阵列）。
3. **物理硬盘详细清单（全幅 `.lm-table-wrap` + `.lm-table`）**：
   - 列：`设备` | `介质`（`HDD` / `NVMe SSD`）| `厂商 & 型号` | `固件` | `容量` | `归属阵列` | `状态` | `实时读 / 写` | `IOPS (R/W)` | `I/O 繁忙度 & 平均延迟` | `累计读 / 写`；
   - 底部一行专业小字注释：说明数据来自本机只读 Linux `sysfs` / `procfs`（免特权容器安全边界内全量实时指标；底层 SMART 坏道与机械盘盘温需宿主机特权探针）。
4. **存储卷挂载表**：展示全部监控挂载点的标签、路径、设备源、文件系统类型、已用 / 可用 / 总容量与使用率进度条。

### 2.4 Tab 3 · `性能趋势`（专业可交互原生 SVG 监控面板）

- 顶部时间窗 `.lm-segmented`：**`实时 10 分钟`**（10s 级高精度 60 点！）· **`1 小时`** · **`6 小时`** · **`24 小时`** + 采样点数与自动刷新提示；
- **5 张专业 SVG 面积折线图**（前 4 张 `.lm-grid-2` 对称排布，第 5 张宽幅展示）：
  1. **CPU 使用率（%）**：主曲线总 CPU%（渐变面积填充）+ 虚线辅曲线 `IOwait %`；
  2. **内存占用（%）**：真实内存占用曲线（渐变面积填充）；
  3. **磁盘读写吞吐（MB/s）**：读取（主色）+ 写入（对比语义色）双曲线 + 右上角清晰图例；
  4. **网络吞吐（KB/s 或 MB/s）**：下行 `↓ RX` + 上行 `↑ TX` 双曲线 + 图例；
  5. **CPU 封装温度（°C）**：温度曲线 + 告警阈值水平参考虚线；
- **专业图表细节要求（纯原生 SVG + 指针事件，零第三方图表库）**：
  - 清晰的 Y 轴刻度数值与 3 条水平细虚参考线（`--border-subtle`）；
  - 清晰的 X 轴真实时间标签（首/中/尾 `HH:mm` 或 `HH:mm:ss`）；
  - 曲线头部显示 `当前 / 平均 / 峰值` 三个等宽统计数字；
  - **鼠标悬浮交互（Hover Crosshair + Tooltip）**：指针在图上滑动时显示垂直虚线准星 + 活跃数据圆点 + 紧凑悬浮读数条（精确显示该时刻时间与数值，离开自动恢复），零外部依赖、暗/浅主题完美适配！

### 2.5 Tab 4 · `服务与告警`（增强 RAID 降级告警）

- 保留节点名、自定义存储卷路径、快捷服务管理弹窗；
- **告警规则升级**：新增 **「数据 RAID 阵列降级告警」**（默认开启，触发时发送 `level: "error"` 紧急通知至 `notification-center`），保留 CPU / 内存 / 磁盘空间 / 温度 / 服务离线阈值 + 连续 2 次确认 + 30 分钟冷却去重。

### 2.6 顶栏微挂件微调
- 保持简洁紧凑：`● NAS · CPU 14% · MEM 53% · 64°C`，当数据 RAID 阵列发生降级时圆点自动切红并在胶囊追加 `RAID!` 警示徽标。

---

## 三、标准 Actions 升级（赋能 `loom-bot`）

1. **`nas-dashboard.overview`**（`read`，向后兼容扩展）：
   - 在现有字段基础上补充 `host: { hostname, kernel, uptimeSeconds }`、`cpu.breakdown: { userPct, systemPct, iowaitPct }`、`memory.cacheBytes`、`disks`、`arrays`、`diskIo: { readBytesPerSec, writeBytesPerSec, readIops, writeIops }`。
2. **新增 `nas-dashboard.disks`**（`read`）：
   - 返回 `{ summary: { diskCount, hddCount, ssdCount, nvmeCount, totalPhysicalBytes, dataArraysHealthy, dataArraysTotal, totalReadBytesPerSec, totalWriteBytesPerSec, totalIops }, arrays, disks, volumes }`，供 `loom-bot` 精准回答一切磁盘/RAID/IO 问题。
3. **`nas-dashboard.history`**（`read`）：
   - 支持 `{ hours?: 1..24, window?: "live" | "1h" | "6h" | "24h" }`，返回包含 `cpu_iowait_pct`、`disk_read_bps`、`disk_write_bps` 在内的统计与采样序列。

---

## 四、验收门禁

1. **自动化测试全绿**（`loom-plugins` 全部 `typecheck / lint / test / build` 通过）：
   - `/sys/block` 物理盘解析（HDD vs SSD vs NVMe、容量、厂商/型号/固件、不泄露序列号）；
   - `/proc/diskstats` 双次差值计算（读/写 MB/s、IOPS、util%、平均延迟、累计字节）；
   - `/proc/mdstat` + `/sys/block/md*/md/*` 解析（正常 `[4/4] [UUUU]`、降级 `[4/3] [UUU_]`、重建进度、数据阵列与系统阵列自动分层）；
   - `metrics.sqlite` 旧表平滑 `ALTER TABLE` 迁移不丢历史数据；
   - 数据阵列降级触发 `error` 告警（而内部系统阵列默认不误报）；
   - `nas-dashboard.disks` 与扩展后的 `nas-dashboard.overview` Actions 测试。
2. **QNAP 实机闭环验收（`http://192.168.31.82:3081/`，严守 `nas-ops` 红线不动 `media`/`music`/`mihomo` 与 `debian-runtime`）**：
   - 总览页实机展示主机身份条（`tsumikustore · N5105 · Linux 5.10.60-qnap`）、4 联专业遥测卡（含多段内存条、4 核温度芯片、实时磁盘读写与 `md1 RAID5` 状态）、左 7 右 5 黄金双栏（主存储池 + 5 块物理硬盘实时表 + Loom 生态态势卡）；
   - 「磁盘与存储」专页实机完整展示 `md1`（RAID5 4× 4TB 酷狼 `[4/4]` 槽位可视化）与 `md2`（NVMe）数据阵列、折叠的系统内部阵列、以及 5 块物理硬盘的实时读写/IOPS/繁忙度/累计读写明细表；
   - 「性能趋势」页实机展示 5 张带 Y/X 刻度、面积填充、双曲线图例与鼠标悬浮准星读数的专业 SVG 图表；
   - 在 `loom-bot` 实测经 `loom mcp` 调用 `nas-dashboard.disks`，确认 Bot 能准确回报 4× Seagate 4TB + 1× Samsung 256GB NVMe 与 `md1 RAID5 [4/4]` 健康状态；
   - 附 **5 张 Chromium 暗/浅双主题截图**（暗色总览驾驶舱、暗色磁盘与存储专页、暗色性能趋势含悬浮/完整 5 图、浅色总览抽检、浅色磁盘与存储抽检）与最新提交链接。
