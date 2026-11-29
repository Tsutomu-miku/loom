# 23. 连接器受控写通道（`connectors.mutate`）与三档写权限规范

> **背景**：在 `docs/22` 通过 `connectors.query` 彻底解放外部工具的**只读查询**后，实机使用 `loom-bot` 在微信尝试「重新整理 MoviePilot 失败视频」时暴露了后半截系统性瓶颈：
> 1. **写操作仍停留在手工枚举范式**：MoviePilot 连接器仅内置了 `moviepilot_subscribe` 一个写动作，无法覆盖手动重新整理（`/api/v1/transfer/manual`）、`PiAgentBridge` 安全预览/重试（`/api/v1/plugin/PiAgentBridge/transfer_retry/preview` & `/transfer_retry`）、站点签到、重新刮削，以及其他工具的长尾 `POST / PUT` 操控需求；
> 2. **权限粒度过粗**：原连接器只有布尔 `allowWrites`，无法区分「只允许内置白名单写」与「开放受控通用写通道」；
> 3. **认证级别提示不足**：MoviePilot 的管理写接口与 `PiAgentBridge` 插件接口均强制要求管理员登录换取的 **Bearer JWT**（`auth: "bear"` / `get_current_active_manage_user`），单靠 `API_TOKEN` 会返回 `401/403`。
>
> 本规范为 `loom-plugins/plugins/connectors` 补齐与 `connectors.query` 对称的 **受控通用写通道 `connectors.mutate`（`risk: "write"`，免审批直通）** 与 **连接器级三档写权限策略**，无需改动 Loom 微内核，彻底实现外部工具「读/写对称透明 + 安全底线不可逾越」。

---

## 一、连接器三档写权限模型（向后兼容 `allowWrites`）

在 `ConnectorRecord` 中新增 `writeMode: "read_only" | "safe_writes" | "managed_writes"`：

| `writeMode` | 中文标签 | 允许的写能力 | 适用场景 |
|---|---|---|---|
| `read_only` | 只读（禁止写入） | 无（仅允许 `read` 动作与 `connectors.query`） | 纯观测、监控类连接 |
| `safe_writes` | 仅白名单与扩展端点 | 允许内置专用写 Actions + 管理员声明的 `endpoints`（`http_write`） | 常规受限操作 |
| `managed_writes` | 受控完整写 | 在 `safe_writes` 基础上，**额外放行 `connectors.mutate`（仅 `POST / PUT`，免审批 `risk: "write"`，仍严禁 `DELETE` 与黑名单路径）** | 信任的个人工具（如 MoviePilot、qBittorrent、Jellyfin、Mihomo），供 Bot 自由组合完成复杂操作 |

### 向后兼容规则（零破坏现有数据）
- 读取旧 KV 记录时：若缺少 `writeMode`，`allowWrites === false` 自动映射为 `"read_only"`，`allowWrites !== false` 映射为 `"safe_writes"`；
- API 响应（`/connections` 与 `connectors.list`）同时返回 `writeMode` 与兼容字段 `allowWrites: writeMode !== "read_only"`；
- 前端与 API 更新时：若仅传 `writeMode`，自动同步 `allowWrites`；若旧客户端仅传 `allowWrites`，`false → "read_only"`、`true → "safe_writes"`。

---

## 二、新增核心 Action：`connectors.mutate`（`risk: "write"`）

与 `connectors.query` 对称，覆盖全部 5 种驱动（`moviepilot`、`qbittorrent`、`jellyfin`、`mihomo`、`custom-http`），统一复用该连接器已托管的认证与直连网桥客户端。

### 2.1 输入契约（`actions.mjs`）

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["connectorId", "method", "path"],
  "properties": {
    "connectorId": { "type": "string", "format": "uuid" },
    "method": { "type": "string", "enum": ["POST", "PUT"] },
    "path": { "type": "string", "minLength": 1, "maxLength": 500 },
    "query": {
      "type": "object",
      "maxProperties": 24,
      "additionalProperties": { "anyOf": [{ "type": "string" }, { "type": "number" }, { "type": "boolean" }] }
    },
    "body": { "description": "可选 JSON 对象或数组请求体（与 form 互斥）" },
    "form": {
      "type": "object",
      "maxProperties": 32,
      "additionalProperties": { "anyOf": [{ "type": "string" }, { "type": "number" }, { "type": "boolean" }] },
      "description": "可选 application/x-www-form-urlencoded 表单体（适配 qBittorrent 等工具，与 body 互斥）"
    }
  }
}
```

- **超时配置**：Action `timeout_seconds: 120`，上游请求超时 `60000ms`（覆盖 MoviePilot 同步重新整理与刮削等耗时操作）；
- **`body` 与 `form` 互斥**：同时传入时返回 `invalid_mutate_payload`。JSON 请求体和 URL 编码表单的序列化大小上限均为 128 KiB。

### 2.2 不可逾越的安全护栏
1. **严格权限门禁**：
   - 连接器必须 `enabled === true` 且 `writeMode === "managed_writes"`，否则返回清晰错误码 `managed_writes_required`（指导用户在连接器页面开启「受控完整写」）；
2. **仅允许 `POST` 与 `PUT`**：绝不接受 `DELETE`、`PATCH` 等方法；
3. **严格路径校验与破坏/凭据黑名单**：
   - 经 `checkPath` 规范化，禁止 `..`、禁止 `//`、禁止控制字符、禁止协议/主机名注入、禁止重定向跳往外部主机；
   - 沿用并统一强化路径黑名单，拒绝：
     - **破坏性/系统停机路径段**：`delete`、`destroy`、`remove`、`purge`、`wipe`、`clear`、`truncate`、`reset`、`restore`、`shutdown`、`restart`、`reboot`、`uninstall`；
     - **系统核心配置与命令执行段**：`config`、`configs`、`configuration`、`settings`、`preferences`、`exec`、`command`、`shell`、`rpc`；
     - **认证与凭据修改/导出段**：`login`、`logout`、`auth`、`token`、`tokens`、`secret`、`secrets`、`password`、`env`、`credentials`、`users`、`apikey`、`apikeys`；
   - 例外白名单核对：确保正常业务路径不被误杀，如 `/api/v1/transfer/manual`、`/api/v1/plugin/PiAgentBridge/transfer_retry/preview`、`/api/v1/plugin/PiAgentBridge/transfer_retry`、`/api/v1/media/scrape/...`、`/api/v1/subscribe/`、`/api/v2/torrents/addTags`、`/proxies/<group>`、`POST /Library/Refresh` 等均顺畅通过！
4. **双层全量脱敏与无损业务字段返回**：
   - 响应经全量密钥 `Redactor` + 递归敏感键名脱敏（`password`/`secret`/`token`/`api_key`/`cookie`/`authorization` 等）；
   - 响应体超过 64 KiB 时标记 `truncated`。上限内完整保留上游业务字段（如 `success`、`message`、`errmsg`、`data.planHash`）。

---

## 三、升级工具 API 知识指南（`skills/connectors-api-guide.md`）

在 `skills/connectors-api-guide.md` 中新增 **「受控写操作（`connectors.mutate`）」** 章节，提供经真实源码核对的端到端指南：

1. **前置核查**：先调 `connectors.list` 确认目标连接器的 `writeMode === "managed_writes"`（若非，如实提示用户在连接器页开启；若 MoviePilot 写接口返回 `401/403`，提示将认证模式切换为「用户名 + 密码（JWT）」）；
2. **MoviePilot 重新整理失败视频（推荐优先使用 `PiAgentBridge` 两段式安全重试，无则回退原生 `/api/v1/transfer/manual`）**：
   - **步骤 1（查失败记录）**：`connectors.query` 调 `/api/v1/history/transfer`（`query: { page: 1, count: 50 }`, `filter: { field: "status", equals: false }`），取得 `id`（`history_id`）与文件名；
   - **步骤 2（查 TMDB 准确 ID）**：用 `connectors.query` 调 `/api/v1/media/search`，核对年份、类型和集数后读取 `media_id`，旧版可参考 `tmdbid`。
   - **步骤 3A（已装 `PiAgentBridge` 插件，优先使用）**：
     1. `connectors.query` 调 `/api/v1/plugin/PiAgentBridge/transfer_history/{history_id}` 取得 `revision`；
     2. `connectors.mutate` 调 `POST /api/v1/plugin/PiAgentBridge/transfer_retry/preview`，JSON `body` 传 `{ history_id, revision, identification? }`。需要修正识别时传入 `{ source: "themoviedb", id: "<media_id>", type: "电视剧"|"电影", season?, episodes? }`。上游预览响应给出 `data.planHash` 与 `data.files`。
     3. 核对来源、目标文件名与季集号。若 `cleanupTarget` 为真或预览不完整，停止重试。否则用原请求体调用 `POST /api/v1/plugin/PiAgentBridge/transfer_retry`，额外将预览的 `data.planHash` 写入请求字段 `plan_hash`。检查 `data.completed` 并回查历史。收到 HTTP 409 时重新读取记录和预览。
   - **步骤 3B（通用原生接口，当 `PiAgentBridge` 未安装返回 404 时）**：
     - 在支持预览的 MoviePilot v3 上，对 `POST /api/v1/transfer/manual` 传 `logid`、`media_source: "themoviedb"`、`media_id`、`type_name` 和 `preview: true`，电视剧按需带 `season` 与 `episode_detail`。核对预览后以相同范围和 `preview: false` 提交。
3. **其余工具常用写操作指引**：
   - **qBittorrent**：使用 `form` 参数调用 `POST /api/v2/torrents/addTags`、`setCategory`、`recheck`、`reannounce` 等；
   - **Jellyfin**：`POST /Items/{itemId}/Refresh`（刷新单部剧/电影元数据）、`POST /Library/Refresh`；
   - **Mihomo**：`PUT /proxies/{group}`（`body: { name }`）。

---

## 四、连接器 UI 升级（`plugins/connectors/ui/`）

严格遵守 `docs/15` + `docs/18` 标准 `.lm-*` 原语，中英文同步：

1. **编辑弹窗（`editor.js`）**：
   - 将原「允许写入」复选框升级为清晰的三档选择 **`写入权限模式`**（`只读` / `仅白名单与扩展端点` / `受控完整写`），附一句简明安全说明（严禁 `DELETE` 与凭据/核心配置路径）；
   - 当驱动为 `moviepilot` 时，在认证方式下方给出精准提示：**「如需使用 TMDB 搜索、重新整理失败视频或管理写接口，请选择“用户名密码登录（JWT）”并开启“受控完整写”」**；
2. **连接器卡片（`entry.js`）**：
   - 清晰展示当前权限徽标（`只读` / `白名单写` / `受控完整写`）；
3. **能力面板（`entry.js`）**：
   - 在已有的「只读 API 试跑」旁（当该连接器为 `managed_writes` 时），增加可切换的 **「受控写试跑（POST / PUT）」**（支持选择 `POST`/`PUT`、填路径、选 JSON `body` 或 `form`、或点选预设写模板如 MoviePilot 的 `PiAgentBridge 整理预览`——试跑前做一次轻量确认提示，结果以脱敏 JSON 实时展示）；
   - MCP 能力清单中同步清晰列出 `connectors.mutate`（仅当 `writeMode === "managed_writes"` 时显示可用，否则灰标说明需开启受控完整写）。

---

## 五、验收门禁与 QNAP 实机纪律

1. **自动化测试全绿**（`loom-plugins` 全部 `typecheck / lint / test / build` 通过）：
   - `writeMode` 三档向后兼容迁移测试（旧 `allowWrites: false/true` 无损映射）；
   - `connectors.mutate` 完整测试：
     - `read_only` / `safe_writes` 拦截返回 `managed_writes_required`；
     - `managed_writes` 下 `POST`（JSON `body` 与 `form` 表单）、`PUT` 端到端通过，且 `body`+`form` 同时传被拒；
     - 严格拦截 `DELETE`、路径穿越、破坏性路径（`delete`/`reset`/`shutdown`/`config` 等）、凭据路径（`login`/`token`/`password` 等）；
     - 完整模拟 **MoviePilot `login` JWT → `transfer_history` → `media/search` → `PiAgentBridge/transfer_retry/preview` → `transfer_retry`** 端到端闭环；
     - 完整脱敏测试（请求与响应中的密钥/JWT/密码绝不泄露）；
2. **QNAP 实机上线与安全验收（通过部署的 Loom 工作台地址，严守 `nas-ops` 红线）**：
   - **绝不动线上任何容器与网络，绝不切 Mihomo 节点，绝不在未获确认前真正执行 `transfer_retry` 移动用户的真实媒体文件**；
   - 备份常驻工作台 `profile.yaml` 与 SQLite 后热更新 `connectors` 插件，核验现有连接器旧配置平滑兼容无损；
   - 实机核验：
     - 「外部连接器」编辑弹窗正确显示三档写入模式与 MoviePilot JWT 提示；
     - 实证当前只读连接器调用 `connectors.mutate` 返回 `managed_writes_required` 拦截；
     - 实证 `loom-bot`（或 `/capabilities/connectors/mutate`）已能看到新版 `connectors.mutate` 契约与 `skills/connectors-api-guide.md` 完整指南；
     - 在交付回复中用清晰 2 步指引告诉用户：**在 Loom 外部连接器点 MoviePilot「编辑」→ 认证改为「用户名密码登录（JWT）」填现有 MoviePilot 管理员账密 → 写入权限选「受控完整写」保存**，即可立刻在微信对 Bot 说「帮我重新整理失败的视频」端到端闭环！
   - 附 **3~4 张 Chromium 暗/浅双主题截图**（连接器三档权限卡片、MoviePilot 编辑弹窗含三档权限与 JWT 提示、能力面板含 `connectors.mutate` 与新版 `skills` 展示、浅色抽检）与最新提交链接。
