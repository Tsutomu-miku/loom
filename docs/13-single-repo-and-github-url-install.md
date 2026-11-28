# 13. 个人插件单仓架构与 DSH 风格 GitHub 源码直装规范

> **背景**：此前 `hub-pack-nas` 和 `hub-pack-subscriptions` 拆成多个独立 Git 仓库，每次新增一个小工具都要新建仓库并写 `pack.yaml`；同时工作台当前的安装弹窗需要手动选择来源类型、拆填仓库地址与分支，不支持直接粘贴 GitHub 网页子目录链接，也不支持单插件独立安装/更新/卸载，更无法直接拉取个人私有 GitHub 仓库。
>
> 本文档参考 **DSH 插件管理器** 的安装体验，给出两项升级：
> 1. **个人插件统一单仓（Monorepo）**：将所有个人插件收敛到同一个 GitHub 仓库（`Tsutomu-miku/nas-hub-plugins`），一目录一插件，零建仓负担；
> 2. **直接粘贴 GitHub 源码链接即可安装**：工作台提供**单一输入框 + 先解析预览再确认安装**的两步闭环，直接粘贴仓库根地址、`/tree/<branch>/<subpath>` 子目录链接、`/blob/...` 文件链接或本地路径即可安装、热加载、检查更新与卸载，并原生兼容私有仓库认证与代理网络。

---

## 一、个人插件统一单仓规范（`Tsutomu-miku/nas-hub-plugins`）

将原有 `hub-pack-nas` 与 `hub-pack-subscriptions` 合并为一个长期维护的个人插件单仓（历史两仓可保持只读留档，不再新增分散仓库）：

```text
nas-hub-plugins/
├── README.md                       # 仓库总览与新插件新增说明
├── deploy/                         # 宿主机配套脚本（如 nas-docker-agent.mjs）
│   ├── README.md
│   ├── nas-docker-agent.mjs
│   └── docker-agent/
└── plugins/                        # 所有个人插件统一平铺存放，一目录一插件
    ├── docker-manager/
    │   ├── plugin.yaml             # id: docker-manager（保持不变！）
    │   ├── host.mjs
    │   ├── client.mjs
    │   ├── locales/en.json         # 插件自带可选英文词典，单装也能完整双语
    │   └── ui/
    ├── nas-status/
    │   ├── plugin.yaml             # id: nas-status（保持不变！）
    │   ├── host.mjs
    │   ├── locales/en.json
    │   └── ui/
    └── subscriptions/
        ├── plugin.yaml             # id: subscriptions（保持不变！）
        ├── host.mjs
        ├── locales/en.json
        └── ui/
```

### 设计原则
1. **一目录一插件，完全自包含**：
   - 以后新增任何个人小工具（AI 工具链升级、自动化任务、账单、通知等），只需在 `plugins/<plugin-id>/` 下新增目录并放入 `plugin.yaml`、`host.mjs`、`ui/`（及可选 `locales/en.json`），`git push` 后复制浏览器地址栏链接即可直接安装。
   - 每个插件通过 `plugin.yaml` 中 `ui.slots[].group` 声明自己在侧栏的逻辑分组（例如 `docker-manager` 与 `nas-status` 声明 `NAS 运维`，`subscriptions` 声明 `个人工具`），不再强依赖外层 `pack.yaml` 才能分组或国际化。
2. **保持既有插件 ID 不变，迁移零数据丢失**：
   - `nas-hub` 内核的隔离 KV（`store.scopedKv(pluginId)`）、数据目录（`data/plugins/<pluginId>`）以及 `tool-config.json`（如 `docker-manager` 的 `agent_url`/`agent_token`）全部按 `pluginId` 索引，与是否属于某个 Pack 无关。
   - 因此将 `docker-manager`、`nas-status`、`subscriptions` 从旧 Pack 切换为从单仓直装的独立插件后，已有订阅账单与 Docker 保护/代理设置 **100% 无缝保留**。
3. **100% 向后兼容 Pack 生态**：
   - 内核继续保留对含 `pack.yaml` 的第三方插件包的安装/更新/卸载能力（且同步支持仓库子目录中的 Pack）。

---

## 二、DSH 风格「粘贴源码链接即装」协议

### 2.1 单一输入解析器（Source URL Resolver）

前端不再让用户手选 `Git / 本地目录` 下拉框，也无需手动拆分仓库地址、分支和子路径。后端统一解析用户粘贴的任意字符串：

| 用户粘贴的输入 | 解析结果 |
| --- | --- |
| `https://github.com/Tsutomu-miku/nas-hub-plugins` | `source_type: "git"`, `source: "https://github.com/Tsutomu-miku/nas-hub-plugins.git"`, `ref: undefined`, `subpath: undefined` |
| `https://github.com/Tsutomu-miku/nas-hub-plugins/tree/main` | `ref: "main"`, `subpath: undefined` |
| `https://github.com/Tsutomu-miku/nas-hub-plugins/tree/main/plugins/subscriptions` | `ref: "main"`, `subpath: "plugins/subscriptions"` |
| `https://github.com/Tsutomu-miku/nas-hub-plugins/blob/main/plugins/subscriptions/plugin.yaml` | 自动识别文件链接，剥离末段文件名 → `ref: "main"`, `subpath: "plugins/subscriptions"` |
| `https://github.com/Tsutomu-miku/nas-hub-plugins/tree/feat/v2/plugins/docker-manager` | **含 `/` 分支名精准拆分**：先用 `git ls-remote --heads --tags <repoUrl>` 取远端引用列表，对 `/tree/` 后的路径做最长 ref 前缀匹配，准确切出 `ref: "feat/v2"` 与 `subpath: "plugins/docker-manager"`；若首段为 40 位 SHA 则直接按 commit 处理 |
| `github:Tsutomu-miku/nas-hub-plugins` 或 `github:Tsutomu-miku/nas-hub-plugins/plugins/subscriptions#main` | 自动展开为 GitHub HTTPS 仓库 URL + `ref` + `subpath` |
| `git+https://github.com/owner/repo.git#ref` / `ssh://git@github.com/owner/repo.git` / `git@github.com:owner/repo.git` | 自动规范化为标准 Git URL（兼容常见 `git@host:org/repo` SCP 写法） |
| `/home/node/workspaces/my-plugin` 或 `file:///home/node/workspaces/my-plugin` | `source_type: "local"`（若目录内是 Git 仓仍可按路径安装） |

#### 容错与安全红线
1. 自动清理浏览器复制附带的尾斜杠、无害 query（如 `?tab=readme-ov-file`）与无害 hash（如 `#readme`；`#ref` 仅在明确 Git 简写格式下解析）。
2. 严禁 URL 内嵌明文用户名/密码（如 `https://user:pass@github.com/...` 直接拒绝）。
3. `subpath` 必须通过严格正则与 `contained()` 校验：禁止 `..`、绝对路径、反斜杠、空段、符号链接越界。
4. 所有 `git` 子进程继续强制 `-c core.hooksPath=/dev/null`、`-c protocol.ext.allow=never`、`-c submodule.recurse=false`、`GIT_TERMINAL_PROMPT=0`。

---

### 2.2 私有 GitHub 仓库认证与代理支持（适配 QNAP 实机环境）

实测确认用户的个人仓库（如 `Tsutomu-miku/nas-hub` 等）为**私有 GitHub 仓库**，且 QNAP `debian-runtime` 通过 `mihomo` 代理访问 GitHub：

1. **代理透传**：`git` 子进程默认继承环境变量 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY`（可选支持 `NASHUB_GIT_PROXY` 显式覆盖）。
2. **私有 GitHub HTTPS 安全鉴权**：
   - 在控制面配置中新增可选 `githubToken`：优先读取 `NASHUB_GITHUB_TOKEN_FILE`（文件内容 trim 后读取），其次 `NASHUB_GITHUB_TOKEN`；
   - 在 `deploy/qnap/workbench.sh` 中，若 `$root/secrets/github.token` 存在且可读（权限 `0600`），自动导出 `NASHUB_GITHUB_TOKEN_FILE="$root/secrets/github.token"`；
   - **安全注入方式**：仅当目标 URL 主机为 `github.com` 且配置了 `githubToken` 时，通过临时 `GIT_ASKPASS`（或 `GIT_CONFIG_PARAMETERS` + 环境变量脚本，绝不将 Token 拼进 URL、CLI 参数或 `profile.yaml`，并将 Token 注册进 `Redactor` 保证日志与报错绝不泄露）；
   - 公开仓库无需配置 Token 即可正常匿名拉取。
3. **可理解的错误分类（对标 DSH）**：
   - 私有仓缺 Token / 鉴权失败 → `auth_required`（「无法访问私有 GitHub 仓库，请在服务端配置 github.token / NASHUB_GITHUB_TOKEN，或改用 SSH 地址」）
   - 网络/代理超时或无法连接 GitHub → `network_error`（「无法连接 GitHub，请检查 NAS 代理或网络设置后重试」）
   - 分支或子目录不存在 → `path_not_found`（「未找到指定分支或目录，请检查链接是否正确」）
   - 未发现有效插件清单 → `invalid_manifest`（「该链接下未找到有效的 plugin.yaml 或 pack.yaml」）

---

### 2.3 三态自动识别与两步式安装闭环（Inspect → Install）

#### 1. `POST /api/v1/sources/inspect`（只读预览，仅 `human_admin`）
- **入参**：`{ input: string, ref?: string }`
- **流程**：
  1. 解析 `input` 得到 `{ source, source_type, ref, subpath }`（若用户显式传了 `ref` 则覆盖链接里的 ref）；
  2. 拉取浅拷贝至隔离临时目录（若指定了 `subpath`，可用 `git clone --depth 1` / `git fetch --depth 1` + `sparse-checkout` 提速，并立刻清理 `.git`）；
  3. 检查目标目录内容，自动判定 3 种结果之一：
     - **`kind: "plugin"`**：目标目录根下存在 `plugin.yaml` → 校验清单，返回插件详情（`id`, `name`, `version`, `description`, `subpath`, `actions`, `ui_slots`, `already_installed`, `installed_commit`, `resolved_commit`）；
     - **`kind: "pack"`**：目标目录根下存在 `pack.yaml` → 校验清单，返回 Pack 详情与内含插件列表；
     - **`kind: "collection"`**：目标目录本身不是单插件也不是 Pack，但在 `plugins/*/plugin.yaml`（或一级子目录 `*/plugin.yaml`）和/或 `packs/*/pack.yaml` 下发现了可安装项 → 返回全部发现项列表（每项含 `kind`, `id`, `name`, `version`, `description`, `subpath`, `already_installed`, `installed_commit`），让用户在弹窗里直接勾选想装的插件！
  4. `finally` 立即清理临时目录，不写入任何持久化状态。

#### 2. `POST /api/v1/sources/install`（统一安装入口，仅 `human_admin`）
- **入参**：`{ input: string, ref?: string, selected_subpaths?: string[] }`
- **行为**：
  - 拉取一次来源后按目标类型安装：
    - **单个插件**（直接粘贴插件子目录链接，或单插件仓）：校验通过 → 原子落盘到 `<data>/installed-plugins/<id>/<commit>/` → 写入 `profile.yaml` 的 `plugins[]` → 热加载生效；
    - **多插件单仓勾选安装**（粘贴仓根地址后在预览里勾选了 1~N 个插件，传 `selected_subpaths`）：**仅拉取一次仓库**，逐个校验清单与 ID 冲突，全部通过后一次性原子落盘、写入 `profile.yaml` 并热加载；失败全量回滚不留半成品；
    - **插件包（Pack）**：兼容原有逻辑，落盘至 `<data>/installed-packs/<id>/<commit>/` 并支持可选 `subpath`。
- **兼容保留**：原有 `POST /api/v1/packs/install` 继续保留（内部复用统一解析器，也因此自动获得 GitHub 链接解析能力）。

#### 3. 独立插件完整生命周期接口（与 Pack 完全对等）
| 接口 | 行为 |
| --- | --- |
| `POST /api/v1/plugins/:id/update` | 按 `profile.yaml` 中记录的 `source` + `ref` + `subpath` 拉取最新提交；若目标 commit 与当前一致返回 `{ updated: false }`；否则校验新版本、落盘到 `installed-plugins/<id>/<newCommit>/`、保留原 `enabled` 与 `config` 字段并热重载（激活失败自动回退原版本） |
| `DELETE /api/v1/plugins/:id` | 仅限受管安装（含 `installed_at`）的独立插件：停用并 `dispose`、从 `profile.yaml` 移除、清理 `installed-plugins/<id>`（保留 `data/plugins/<id>` 与 KV 中的用户业务数据） |
| `GET /api/v1/plugins` | 对 `human_admin` 附加独立插件的来源元数据（`source`, `source_type`, `ref`, `subpath`, `commit`, `installed_at`, `translations`） |

---

## 三、`profile.yaml` 与微内核最小契约演进

### 3.1 `specs/profile.schema.json` 扩展（100% 向后兼容）
- `packs[]` 新增可选字段：`subpath?: string`（相对仓库根的子目录路径，如 `packs/nas`）；
- `plugins[]` 新增与 `packs[]` 对齐的可选来源字段：
  ```yaml
  plugins:
    - id: "docker-manager"
      source: "https://github.com/Tsutomu-miku/nas-hub-plugins.git"
      source_type: "git"          # "local" | "git"，默认 "local"
      ref: "main"                 # 可选分支/标签/提交
      subpath: "plugins/docker-manager"
      commit: "a1b2c3d..."        # 40 位 SHA
      installed_at: "2026-11-28T14:30:00.000Z"
      enabled: true
      config: {}
  ```

### 3.2 内核关键修复与增强
1. **解除受管独立插件目录名限制**：`kernel.ts` 加载独立插件时，受管安装路径为 `<data>/installed-plugins/<id>/<commit>/`，以 `plugin.yaml` 内的 `manifest.id === entry.id` 作为唯一合法性校验（仅对旧版 `tools/<id>` 目录扫描保留 `basename === id` 约束）。
2. **独立插件自带 `locales/en.json`**：`Kernel` 为每个独立插件加载其目录下可选的 `locales/en.json`，通过 `GET /api/v1/ui/manifest` 与 `GET /api/v1/plugins` 返回 `translations`。
3. **侧栏智能分组（`workspace-navigation.ts`）**：
   - 独立插件若在 `ui.slots[].group` 中声明了分组名（如 `NAS 运维`、`生活账单`），侧栏直接按该分组归类展示（并走插件自身词典中英翻译）；
   - 未声明 `group` 且不属于 Pack 的独立插件，归入 `个人插件 / Personal Plugins`；
   - 属于 Pack 的插件保持原有按 Pack 分组行为。

---

## 四、Web「插件管理」DSH 风格交互升级（中英文同步）

1. **顶部入口**：主按钮改为 **`+ 添加插件`**（`Add Plugin`），旁保留 **`重新加载插件`**。
2. **两步式安装弹窗**：
   - **Step 1 · 粘贴链接**：
     - 单个输入框（自动聚焦）：`粘贴 GitHub 源码链接、子目录链接或本地路径`；
     - 折叠式「安装示例」（点击示例可直接一键填入输入框）：
       - 个人插件仓库：`https://github.com/Tsutomu-miku/nas-hub-plugins`
       - 仓库内单个插件：`https://github.com/Tsutomu-miku/nas-hub-plugins/tree/main/plugins/subscriptions`
       - 指定分支/标签：`https://github.com/Tsutomu-miku/nas-hub-plugins/tree/v1.0.0/plugins/docker-manager`
       - 本地路径：`/home/node/workspaces/my-plugin`
     - 按钮：`[取消]` / **`[解析来源]`**。
   - **Step 2 · 解析预览 & 确认安装**：
     - 顶部展示规范化后的仓库地址、解析到的 `ref@shortSha` 与子目录；
     - **单插件模式**：展示插件名称、ID、版本、描述、提供的 Actions / UI 页面，直接点 **`[确认安装]`**；
     - **多插件单仓模式**：展示扫描到的全部插件勾选列表（默认勾选尚未安装的项；已安装的标出 `已安装` 徽标），底部按钮 **`[安装所选 (N)]`**；
     - **Pack 模式**：展示 Pack 详情及包含插件列表，点 **`[确认安装]`**；
     - 失败态：展示精确中文/英文诊断与排查建议，支持 **`[返回修改]`** 或 **`[重试]`**。
3. **已安装列表统一管理**：
   - 每个通过 Git/本地受管安装的独立插件卡片直接展示：名称、ID、版本、来源徽标（如 `Git · main@a1b2c3d · plugins/docker-manager`）、Actions/UI 信息，以及 **`[启用/停用]`**、**`[检查并更新]`**（Git 来源显示）、**`[卸载]`**（带二次确认，明示保留插件数据）；
   - 当未安装任何 Pack 时，自动隐藏空的「插件包」分组，页面简洁清爽。
