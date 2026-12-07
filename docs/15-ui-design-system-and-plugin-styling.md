# 15. Loom UI 设计系统与插件样式规范（Design System & Plugin Styling Contract）

> **目的**：彻底解决此前暴露的「宿主全局裸选择器污染插件控件（checkbox 错位、任务看板输入框双边框）、插件各自造轮子导致字号/间距/弹窗/宽度不统一、引用不存在的 CSS 变量（如 `--bg-input`）、全屏插件高度塌陷与外部 Tailwind 污染宿主」等系统性样式问题。
>
> **定位**：本文档是 **Loom 宿主前端** 与 **所有外部插件（包括未来新增的任何个人插件）** 的唯一视觉与样式契约真源。任何插件前端必须遵守本规范。

---

## 一、现状样式问题根因清单（必须从源头封死）

| 序号 | 已观察到的真实问题 | 根本原因 | 规范根治手段 |
| --- | --- | --- | --- |
| **1** | 通知中心复选框严重上浮错位、与文字 0px 粘连；任务看板输入框出现丑陋双边框 | 宿主 `web/src/styles.css` 对裸选择器 `input, select, textarea` 全局施加 `padding: 5px 8px; min-height: 30px; border` | 裸选择器严格排除 `checkbox/radio/range`，并限制只作用于非隔离宿主区域；提供统一的 `.lm-check` 与 `.lm-switch` 原语 |
| **2** | 通知中心输入框背景异常；各插件标题大小不一（`15px` / `21px` / `22px`）、按钮和弹窗各画各的 | 宿主未对外暴露完整的 Token 契约（如缺 `--bg-input`）与共享组件类名，插件只能盲猜变量并手写整套 CSS | 固化官方 Token 表 + 宿主内置 `.lm-*` 共享 UI 原语层（`primitives.css`），所有标准插件直接复用 |
| **3** | 通知中心 `1040px` 居中左右留巨大黑边，插件管理全幅，Docker 页 `1500px` 居中，页面跳动割裂 | 缺少统一的页面容器宽度与对齐标准 | 规定所有标准插件页**左对齐铺满 `.stage`（`max-width: 1280px` 左对齐，不居中悬空）**，与宿主页面严格齐平 |
| **4** | 任务看板底部留出大块黑色空洞、Tailwind 样式直接塞进 `document.head` 与宿主 Tailwind 冲突 | `SlotMount` 只有带 `20px` padding 的滚动容器，不支持 `layout: "full"` 满高模式，且未对自带样式库的全屏插件做 CSS 隔离 | 为 `ui.slots[]` 增加 `layout: "standard" \| "full"`；全屏应用型插件在 Shadow DOM（或严格作用域）内挂载并同步宿主 `theme` |
| **5** | 「插件管理」页每张卡片堆 6~7 行纯文本，页面过长、视觉主次不清 | 元数据未做紧凑归并 | 收紧插件卡片密度：标题行合并状态点、单行简介、单行紧凑元数据条 |

---

## 二、官方 Design Token 契约（暗色 + 浅色双主题必保）

宿主 `web/src/styles/tokens.css` 在 `:root`（默认 `[data-theme="dark"]`）与 `[data-theme="light"]` 上暴露以下**完整且稳定的 CSS 变量**。

> **铁律**：插件 **禁止** 写死十六进制纯黑白/深灰颜色（如 `#000`、`#fff`、`#111`），**禁止** 猜测未列在下表中的变量名！

### 2.1 中性色、品牌色与阴影

暗色 Crisp Obsidian 与浅色 Crisp Porcelain 用中性色区分侧栏、画布和卡片。暖橙用于主要操作、焦点、激活状态和主图表序列。

| 变量 | Crisp Obsidian | Crisp Porcelain | 用途 |
| --- | --- | --- | --- |
| `--bg-canvas` | `#09090b` | `#f5f5f4` | 侧栏与外壳 |
| `--bg-surface` | `#0e0e11` | `#fbfbfa` | 工作区 |
| `--bg-elevated` | `#17171b` | `#ffffff` | 卡片、面板与弹窗 |
| `--bg-input` | `#0b0b0e` | `#ffffff` | 输入控件 |
| `--bg-terminal` | `#08080a` | `#111114` | 固定深色的日志与代码区。交互终端跟随工作台主题 |
| `--bg-hover` | `rgba(255, 255, 255, 0.05)` | `rgba(15, 15, 18, 0.045)` | 悬停背景 |
| `--bg-selected` | `rgba(255, 255, 255, 0.085)` | `rgba(15, 15, 18, 0.075)` | 选中背景 |
| `--bg-scrim` | `rgba(8, 8, 10, 0.66)` | `rgba(15, 15, 18, 0.38)` | 弹窗遮罩 |
| `--border-subtle` | `rgba(255, 255, 255, 0.085)` | `rgba(15, 15, 18, 0.09)` | 卡片边框与分割线 |
| `--border-strong` | `rgba(255, 255, 255, 0.16)` | `rgba(15, 15, 18, 0.17)` | 控件边框 |
| `--accent-focus` | `var(--brand-primary)` | `#d95826` | 键盘聚焦环 |
| `--text-primary` | `#fafafa` | `#0c0c0e` | 正文与标题 |
| `--text-secondary` | `#b0b0ba` | `#4c4c54` | 标签与次要描述 |
| `--text-muted` | `#848490` | `#6b6b75` | 占位符与时间戳 |
| `--brand-primary` | `#f07b28` | `#d95826` | 激活指示与主图表序列 |
| `--brand-primary-hover` | `#fa8c3c` | `#bf4819` | 品牌悬停色 |
| `--brand-fg` | `#ff9f52` | `#b84418` | 品牌图标与文字 |
| `--brand-soft` | `rgba(240, 123, 40, 0.12)` | `rgba(217, 88, 38, 0.08)` | 导航激活背景、气泡与聚焦底色 |
| `--brand-border` | `rgba(240, 123, 40, 0.3)` | `rgba(217, 88, 38, 0.24)` | 品牌描边 |
| `--btn-primary-bg` | `var(--brand-primary)` | `#c2481c` | 主按钮背景 |
| `--btn-primary-fg` | `#120c07` | `#ffffff` | 主按钮文字 |
| `--btn-primary-hover` | `var(--brand-primary-hover)` | `var(--brand-fg)` | 主按钮悬停背景 |
| `--chart-primary` | `var(--brand-primary)` | `var(--brand-fg)` | 主图表序列（暖橙） |
| `--chart-secondary` | `#5ba4e6` | `#2563eb` | 次要图表序列（青蓝） |
| `--chart-tertiary` | `#34d399` | `#047857` | 补充图表序列（青绿） |
| `--shadow-card` | 细内高光和两层暗影 | 发丝高光和两层环境投影 | 卡片与选中分段 |
| `--shadow-elevated` / `--shadow-dialog` | 深色叠层阴影 | 低饱和叠层阴影 | 浮层、Toast 与弹窗 |
| `--shadow-primary` | 暖橙投影与内高光 | 赤陶投影与内高光 | 主按钮 |
| `--shadow-topbar` / `--scrollbar-thumb` | 深色顶栏描边与滚动滑块 | 浅色顶栏描边与滚动滑块 | 宿主外壳与滚动容器 |
| `--status-ok` / `-bg` / `-fg` | `#22c55e` / `rgba(34, 197, 94, 0.1)` / `#4ade80` | `#16a34a` / `rgba(22, 163, 74, 0.1)` / `#15803d` | 成功 |
| `--status-warn` / `-bg` / `-fg` | `#eab308` / `rgba(234, 179, 8, 0.11)` / `#facc15` | `#d97706` / `rgba(217, 119, 6, 0.1)` / `#b45309` | 警告 |
| `--status-danger` / `-bg` / `-fg` | `#ef4444` / `rgba(239, 68, 68, 0.11)` / `#f87171` | `#dc2626` / `rgba(220, 38, 38, 0.1)` / `#b91c1c` | 错误 |
| `--status-info` / `-bg` / `-fg` | `#38bdf8` / `rgba(56, 189, 248, 0.12)` / `#7dd3fc` | `#0284c7` / `rgba(2, 132, 199, 0.1)` / `#036085` | 信息 |

主按钮使用配套的三个 `--btn-primary-*` 变量。浅色主按钮使用较深的赤陶底与白字，暗色使用暖橙底与深色文字。两组文字都达到 4.5:1 的最低对比度。图表可用颜色区分序列，同时保留文本标签或线型。

### 动效 Token

| Token | 值 | 用途 |
| --- | --- | --- |
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | 视图、弹窗、抽屉、KPI |
| `--ease-out-snappy` | `cubic-bezier(0.2, 0.9, 0.3, 1)` | 焦点、开关、悬停和折叠箭头 |
| `--dur-press` / `--dur-fast` | 120ms / 150ms | 按压 / 控件反馈 |
| `--dur-pop` / `--dur-base` | 220ms / 240ms | 菜单浮层 / 侧栏和 Tab |
| `--dur-panel` / `--dur-slow` | 300ms / 420ms | 路由、插件、抽屉与弹窗 / 指标变化 |
| `--control-transition` | `var(--dur-fast) var(--ease-out-snappy)` | 指定需要过渡的属性 |

- 路由和插件就绪时从 10px 淡入，Tab 内容从 8px 淡入。`.lm-enter` 用于内容入场，`.lm-pop-in` 用于菜单和浮层。保留正在过渡的 Tab 容器来替换数据。后台轮询、原位置数据替换和历史消息阅读不重新触发入场。
- 原生 `dialog` 与遮罩由宿主提供入场动效。标准弹窗使用 `.lm-dialog`。保留原生焦点处理。
- 行与控件过渡优先使用 `transform`、`opacity` 及颜色／阴影。布局过渡仅用于分组折叠、执行日志高度和数值进度。加载状态使用带状态文字的 `.lm-skeleton`。
- `prefers-reduced-motion: reduce` 关闭 CSS 动画与过渡。用 Web Animations API 驱动局部指标时也读取这个偏好。焦点、当前项和状态仍需有静态样式。
- 并排检出两仓时，在插件仓执行 `npm run check:styles -- ../loom/web/src` 校验宿主和插件的 CSS 变量及动效契约。

### 2.2 排版、间距与圆角 Token（像素级统一）

```css
:root {
  --font-sans: "Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

  /* Type Scale */
  --text-page-title: 16px;      /* 页面 h1，彻底禁用 21px/22px 大号粗暴标题 */
  --text-section-title: 13.5px; /* 分区 h2 */
  --text-card-title: 13px;      /* 卡片/条目 h3 */
  --text-body: 13px;            /* 正文 */
  --text-sm: 12px;              /* 按钮、表单标签、表格单元格、辅助说明 */
  --text-xs: 11px;              /* Badge、Tag、眉标、时间戳 */

  /* Radius Scale */
  --radius-sm: 4px;             /* Badge / Tag / kbd */
  --radius-md: 6px;             /* Button / Input / Select / Nav item */
  --radius-lg: 8px;             /* Card / Section / Table container */
  --radius-xl: 10px;            /* Modal / Dialog */

  /* Control Heights */
  --control-h: 30px;            /* 标准按钮、输入框、下拉框高度 */
  --control-h-sm: 26px;         /* 行内紧凑操作按钮高度 */
}
```

---

## 三、宿主共享 UI 原语层（`.lm-*` Primitives）

宿主在 `web/src/styles/primitives.css` 中提供一套极简、稳定、高密度的 `.lm-*` 类名原语，供宿主页面与**所有标准工作台插件**直接复用。标准插件只需写少量业务布局微调 CSS，**不再各自重造按钮、表单、复选框、卡片、徽标与弹窗**。

### 3.1 页面骨架（统一左对齐，消灭居中黑边）
- **`.lm-page`**：标准工作台内左对齐，占满可用宽度并限制在 `1760px`。其他挂载环境默认限制在 `1280px`。插件可在自己的页面根上用 `--lm-page-max-width` 覆盖上限。
- **`.lm-page-head`**：`display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;`
  - 左侧：`.lm-title`（`h1`, `16px`, `font-weight: 650`, `letter-spacing: -0.015em`）+ 可选 `.lm-subtitle`（`12px`, `--text-secondary`, `margin-top: 3px`）；
  - 右侧：`.lm-actions`（`display: flex; align-items: center; gap: 6px; flex-wrap: wrap;`）。

### 3.2 分区卡片与列表行
- **`.lm-card`**：`background: var(--bg-elevated); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); padding: 14px 16px;`
- **`.lm-card-head`**：`display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px;`（内含 `h2`，`13.5px`, `font-weight: 600`）
- **`.lm-list`** + **`.lm-row`**：
  - `.lm-row`：`display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border-subtle);`（首行去顶边框或紧跟 `.lm-card-head` 保持清晰分隔）；
  - `.lm-row-main`：`min-width: 0; flex: 1;`（标题行 + 紧凑元数据行，绝不堆 6 行散落文字）。

### 3.3 按钮与表单控件
- **按钮**：
  - `.lm-btn`：次级按钮，`height: var(--control-h); padding: 0 10px; border-radius: var(--radius-md); border: 1px solid var(--border-strong); background: var(--bg-surface); color: var(--text-primary); font-size: var(--text-sm); font-weight: 500; display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap;`
  - `.lm-btn-primary`：`background: var(--btn-primary-bg); color: var(--btn-primary-fg); border-color: transparent; font-weight: 600;`
  - `.lm-btn-danger`：`color: var(--status-danger-fg); border-color: var(--border-strong);`（hover 时 `background: var(--status-danger-bg); border-color: var(--status-danger);`）
  - `.lm-btn-ghost`：`border-color: transparent; background: transparent; color: var(--text-secondary);`
  - `.lm-btn-sm`：`height: var(--control-h-sm); padding: 0 8px; font-size: 11.5px;`
- **输入框 / 下拉框 / 文本域**：
  - `.lm-field`：`display: grid; gap: 5px;`（内含 `.lm-label` `12px --text-secondary` + 控件 + 可选 `.lm-help` `11.5px --text-muted`）
  - `.lm-input` / `.lm-select` / `.lm-textarea`：`width: 100%; min-width: 0; min-height: var(--control-h); padding: 5px 9px; background: var(--bg-input); color: var(--text-primary); border: 1px solid var(--border-strong); border-radius: var(--radius-md); font-size: var(--text-sm);`
- **复选框与开关（彻底修复错位！）**：
  - **`.lm-check`**：`display: inline-flex; align-items: center; gap: 7px; font-size: var(--text-sm); color: var(--text-primary); cursor: pointer; user-select: none; min-height: 24px;`
  - `.lm-check input[type="checkbox"]`：`width: 15px; height: 15px; min-height: 0; padding: 0; margin: 0; flex-shrink: 0; accent-color: var(--accent-focus); cursor: pointer;`
  - **`.lm-check-row`**：`display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px;`（多个复选框横向排列时保持宽裕呼吸间距）。
  - **`.lm-switch`**：复用宿主既有 `.switch` 拨动开关规范（`32×18px` 轨道 + `12px` 圆点），布尔启停类设置优先使用开关。

### 3.4 状态徽标、提示条与表格
- **`.lm-badge`**（带可选 `.dot` 状态圆点）：`.is-ok` / `.is-warn` / `.is-danger` / `.is-info` / 默认中性，统一 `font-size: 11px; padding: 1px 6px; border-radius: var(--radius-sm);`
- **`.lm-tag`**：等宽轻量标签（版本号、ID、来源 Commit），`border: 1px solid var(--border-subtle); background: var(--bg-surface); color: var(--text-secondary);`
- **`.lm-alert`**：消息提示条（`.is-error` / `.is-warn` / `.is-info`），带清晰左色条或语义浅底与圆角 `var(--radius-md)`
- **`.lm-table-wrap` + `.lm-table`**：统一边框、表头底色 `--bg-elevated`、单元格 `12.5px`、等宽数字 `tabular-nums`、hover 高亮。

### 3.5 统一弹窗原语（`.lm-dialog`）
无论宿主弹窗还是插件 `<dialog>`，统一三段式结构与视觉：
- 宽度：`width: min(500px, calc(100vw - 32px));`（宽弹窗 `.lm-dialog--lg` 为 `min(640px, ...)`），`margin: auto; padding: 0; border-radius: var(--radius-xl); border: 1px solid var(--border-strong); background: var(--bg-elevated); color: var(--text-primary); box-shadow: var(--shadow-dialog);`
- `::backdrop`：`background: var(--bg-scrim); backdrop-filter: blur(2px);`
- **`.lm-dialog-head`**：`padding: 13px 16px; border-bottom: 1px solid var(--border-subtle); display: flex; align-items: center; justify-content: space-between;`（标题 `14px font-weight: 600`，右侧用 `26×26px` 轻量关闭图标按钮 `×`，不再放生硬的方形“关闭”大按钮）
- **`.lm-dialog-body`**：`padding: 16px; display: grid; gap: 12px; max-height: 70vh; overflow-y: auto;`
- **`.lm-dialog-foot`**：`padding: 12px 16px; border-top: 1px solid var(--border-subtle); display: flex; justify-content: flex-end; gap: 8px;`

---

## 四、两类插件布局与 CSS 隔离契约（Standard vs Full）

模块插件可以在 `ui.styles` 按顺序声明相对 `ui.dir` 的 CSS 文件。未声明时，宿主优先发现 `style.css`，也识别打包目录的 `styles.css`。空数组可关闭自动发现。Manifest 下发带包指纹的 `style_urls`，远程节点的样式请求通过对应节点代理。

宿主并行加载入口和 CSS，样式就绪后才显示插件。超过 120ms 时显示加载占位。样式错误或超时会显示重试入口。宿主按 URL 复用样式，在插件停用或包指纹更换时回收旧链接。

标准插件使用宿主给出的 `[data-loom-plugin="<id>"]` 作为样式作用域，可以用 CSS `@scope` 声明。宿主管理 CSS 时 `sdk.stylesManaged` 为真。全画布应用可以在开放的 Shadow DOM 内保留自己的样式，宿主会等待该样式，一般打包样式留在对应的 Shadow DOM 中。

在 `specs/plugin.schema.json` 与 `control-plane/src/kernel/types.ts` 的 `UiSlot` 中新增可选字段 `layout?: "standard" | "full"`（默认 `"standard"`），同时在 `MountContext` 中暴露 `readonly theme: "dark" | "light"` 与 `onThemeChange(cb)`：

| 插件形态 | `layout` | 适用插件 | 宿主容器与样式隔离策略 |
| --- | --- | --- | --- |
| **标准工作台插件** | `"standard"`（默认） | `docker-manager`、`subscriptions`、`notifier` 及绝大多数个人小工具 | 渲染在 `.stage` 标准内边距（`20px`）滚动容器中；直接消费宿主 `tokens.css` 与 `.lm-*` 原语，插件自有 CSS 只允许带唯一前缀（如 `.dm-*`、`.ntf-*`）做局部布局微调，**严禁写任何裸标签选择器** |
| **全画布独立应用插件** | `"full"` | `dsh-task-board` 等自带独立框架/Tailwind/shadcn 样式的双宿主复杂应用 | 1. 宿主 `.stage` 自动切为 `stage--full`（`padding: 0; overflow: hidden; display: flex; flex-direction: column;`），`.plugin-slot` 严格 `flex: 1; min-height: 0; height: 100%;`，彻底消除底部大黑块与双重边距；<br>2. 插件在 `mount(container, sdk)` 内使用 **Shadow DOM（`container.attachShadow({ mode: "open" })`）** 挂载自身 DOM、Radix Portal 容器与 `<link rel="stylesheet" href="...styles.css">`——**绝不向宿主 `document.head` 注入外部 Tailwind 样式表**，彻底实现双向零样式污染；<br>3. 宿主通过 `sdk.theme` 与 `sdk.onThemeChange` 将 `dark` / `light` 同步至 ShadowRoot 根节点，确保暗色/浅色切换与 Loom 融为一体 |

### 宿主自身 CSS 零污染铁律
- `web/src/styles.css` 中的表单基础样式必须改为：
  `input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"]), select, textarea`
- 且限定不穿透隔离插件容器（使用 `:where(...)` 低优先级或配合 Shadow DOM 天然隔离），永不破坏第三方组件内部边框与间距。

---

## 五、媒体 / 图片渲染与 CSP 协同（含二维码渲染）

- 宿主 `control-plane/src/api.ts` 的 `Content-Security-Policy` 显式允许 `img-src 'self' data: blob: https:;`（继续禁止 `script-src` 放宽，安全边界不降级），确保插件展示内联 SVG / `data:image/png` / `data:image/svg+xml` 二维码以及看板图片附件时不被 CSP 静默拦截。
- 二维码统一优先在前端或后端生成**本地矢量 SVG / Canvas / PNG Data URL**（带白色安静区留白 `padding: 12px; background: #ffffff; border-radius: 8px;`，确保暗色主题下手机微信/QQ 100% 清晰可扫！），严禁把二维码退化成无法扫描的纯文本链接。

---

## 六、上线前强制视觉验收清单（所有插件适用）

每次新增或修改任何页面/插件，必须用 Chromium 分别在 **暗色（Dark）** 与 **浅色（Light）** 主题下核验通过以下 7 项：
1. **标题与对齐**：页面主标题 `16px`，所有标准页面左对齐 `.stage` 起点，无莫名居中黑边；
2. **表单零畸变**：无错位 checkbox、无双边框输入框、无引用未定义 CSS 变量导致的白底/透明输入框；
3. **弹窗一致性**：标题栏、右上角关闭按钮、内容间距、底部右对齐按钮、遮罩模糊与宿主完全一致；
4. **全屏插件撑满**：`layout: "full"` 插件（如任务看板）占满可视高度、底部输入栏正确贴底、不向 `document.head` 泄露外部 Tailwind；
5. **双主题可读性**：切换亮/暗主题后无白字白底、黑字黑底、暗色下二维码具备白色安静区可直接扫码；
6. **高密度信息层级**：列表卡片无冗长 6~7 行纯文本堆砌，次要元数据紧凑收纳；
7. **无横向溢出**：在 `1440×900` 与 `1024×768` 下无非预期水平滚动条与按钮折行挤压。
