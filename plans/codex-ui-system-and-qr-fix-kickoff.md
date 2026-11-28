# Codex 实施手册 — Loom UI 设计系统落地、全插件样式统一与微信二维码闭环修复

本手册指导 **Codex** 按 [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) 从根本上统一 **Loom 宿主** 与 **全部已装插件** 的视觉样式，并端到端闭环修复 **通知中心微信 iLink 二维码不显示** 的问题。

> **安全与运维纪律**：
> - 严守 `nas-ops` 红线：**绝不重启或修改 `media`、`music`、`mihomo` 等线上业务容器**；
> - 绝不在任何日志、代码、Commit、评论中泄露任何密钥或扫码凭据；
> - 全部仓库均需通过 `typecheck` / `lint` / `test` / `build` 后合入 `main`，并在 QNAP 常驻工作台完成暗色 + 浅色双主题 Chromium 实机视觉验收。

---

## 1. 必读真源

- [`docs/15-ui-design-system-and-plugin-styling.md`](../docs/15-ui-design-system-and-plugin-styling.md) — 完整 Token 表、`.lm-*` 共享原语、`layout: "standard" | "full"`、Shadow DOM 隔离与验收清单

---

## 2. 分步实施清单（5 步）

### Step 1：Loom 核心设计系统与基础设施修复（`Tsutomu-miku/loom`）
1. **补齐官方 Token（`web/src/styles/tokens.css`）**：
   - 按 `docs/15` 第二节补齐暗色/浅色双主题下的 `--bg-input`、`--bg-scrim`、`--font-sans`、`--font-mono`、`--text-*`、`--radius-*`、`--control-h`、`--control-h-sm`。
2. **新增共享 UI 原语层（`web/src/styles/primitives.css`，在 `styles.css` 引入）**：
   - 实现 `.lm-page`（左对齐、`max-width: 1280px`）、`.lm-page-head`、`.lm-title`（`16px`）、`.lm-subtitle`、`.lm-card`、`.lm-card-head`、`.lm-list`、`.lm-row`、`.lm-actions`、`.lm-btn`（`primary` / `danger` / `ghost` / `sm`）、`.lm-field`、`.lm-input` / `.lm-select` / `.lm-textarea`、`.lm-check` / `.lm-check-row`、`.lm-switch`、`.lm-badge` / `.lm-tag`、`.lm-alert`、`.lm-empty`、`.lm-table-wrap` / `.lm-table`、`.lm-dialog`（head/body/foot）。
3. **修复宿主裸选择器污染（`web/src/styles.css`）**：
   - 将裸 `input, select, textarea` 修正为 `:where(input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"]), select, textarea)`，并确保 checkbox/radio 永不受 `min-height: 30px; padding: 5px 8px` 污染。
4. **支持 `layout: "full"` 与 `theme` 同步**：
   - `specs/plugin.schema.json`、`control-plane/src/kernel/types.ts`、`web/src/api.ts` 在 `UiSlot` 中增加可选 `layout?: "standard" | "full"`；
   - `web/src/App.tsx` 与 `web/src/slots.tsx`：当当前页面插件声明 `layout: "full"` 时，`.stage` 切为 `.stage--full`（零内边距、满高 `flex: 1; min-height: 0; overflow: hidden;`），`.plugin-slot` 满高撑开；同时在 `MountContext` 暴露 `readonly theme: "dark" | "light"` 与 `onThemeChange(cb)`。
5. **修复 CSP `img-src` 策略（`control-plane/src/api.ts`）**：
   - 将静态页 CSP 补充为允许 `img-src 'self' data: blob: https:;`（保持 `script-src` 严格受限），避免拦截内联二维码图片与插件附件图。
6. **收紧「插件管理」卡片视觉密度（`web/src/plugins-view.tsx`）**：
   - 将状态（绿色圆点 + 运行中）并入标题行；描述控制为简洁一行；仓库链接、Actions、UI 扩展合为紧凑单行元数据条，提升整页可读性与精致感。

### Step 2：修复 `dsh-task-board` 全屏布局与样式隔离（`Tsutomu-miku/dsh-task-board`）
1. `plugin.yaml` 页面槽位声明 `layout: "full"`；
2. 改造 `src/hub-client.tsx`：
   - **不再向宿主 `document.head` 注入 `dist/styles.css`**；
   - 改在 `container` 内创建 Shadow DOM（`attachShadow({ mode: "open" })`），在 ShadowRoot 内放入 `<link rel="stylesheet" href="...styles.css">`、应用根节点（满高 `height: 100%; display: flex; flex-direction: column;`）与 Radix Portal 容器（传给 `AppShell` 避免弹层逃逸失样式）；
   - 通过 `sdk.theme` / `sdk.onThemeChange` 将 Loom 暗色/浅色主题同步到 ShadowRoot 根容器；
   - 验证聊天输入框无双边框、主区域严格占满可视高度、底部输入栏正确贴底、弹层/下拉菜单在 Shadow DOM 内定位与样式完好，且 DSH 原有入口与测试 100% 零回归。

### Step 3：闭环排查并修复微信 iLink 二维码 + 通知中心迁移 `.lm-*`（`Tsutomu-miku/loom-plugins/plugins/notifier/`）
1. **彻底定位并闭环修复微信二维码不显示问题**：
   - 复现用户在 `http://192.168.31.82:3081/` 点击微信 iLink 扫码绑定时的真实请求、响应体、DOM 元素、Console 报错与网络状态（重点核查：iLink 接口返回的是 URL 还是图片、是否被 CSP 拦截、前端二维码渲染库/SVG/Canvas 是否正确生成可扫图形、暗色模式下是否有白色安静区背景 `padding: 12px; background: #ffffff; border-radius: 8px;`）；
   - 确保打开弹窗后**稳定渲染出清晰、高对比度、手机微信可直接识别的真实二维码图片**（严禁仅显示链接文字），若拉取二维码失败则显示明确错误与「重新获取二维码」按钮。
2. **全面迁移通知中心 UI 至 `.lm-*` 原语**：
   - 使用 `.lm-page`（左对齐铺满，去掉 `1040px` 居中黑边）、`.lm-page-head`（`16px` 标题）、`.lm-card`、`.lm-row`、`.lm-btn` / `.lm-btn-primary` / `.lm-btn-sm`、`.lm-check` / `.lm-check-row`（修复 3 个复选框错位粘连）、`.lm-dialog`（统一头部 `×` 关闭、底部右对齐按钮、统一遮罩）、`--bg-input` 规范输入框，大幅删减 `notifier/ui/style.css` 冗余代码。

### Step 4：对齐 `docker-manager` 与 `subscriptions` 插件样式（`Tsutomu-miku/loom-plugins`）
- 移除 `docker-manager/ui/style.css` 与 `subscriptions/ui/style.css` 中与宿主冲突的 `21px` 大标题、自造 `--dm-*` 变量和重复按钮/输入框规则，统一改用宿主 `.lm-*` 原语与官方 Token；
- 核对 `docker-manager` 表格、保护开关、日志弹窗与 `subscriptions` 表单/统计条在暗色与浅色主题下均整齐一致、无错位和横滚。

### Step 5：自动化测试、合入 `main` 与 QNAP 双主题实机视觉验收
1. 三个仓库（`loom`、`loom-plugins`、`dsh-task-board`）全部跑通 `typecheck / lint / test / build` 并推送 `main`；
2. 升级 QNAP 常驻工作台并热更新全部插件（核对 `media` / `music` / `mihomo` 容器未动，已有订阅数据与 Docker 设置无损）；
3. 用 Chromium 在 QNAP 实机上按 `docs/15` 第六节 **7 项视觉验收清单** 逐页检查，附 4~5 张实拍截图：
   1. **插件管理页**（收紧密度后的暗色总览）；
   2. **任务看板页**（满高撑开、输入框单边框精致、Shadow DOM 隔离无污染）；
   3. **通知中心主页面**（左对齐全幅、复选框整齐对齐、统一按钮卡片）；
   4. **通知中心微信扫码弹窗**（清晰可见、白底安静区、真实可扫二维码）；
   5. **浅色主题抽检**（至少 1 张浅色模式下插件页截图，证明双主题可读性完好）。
