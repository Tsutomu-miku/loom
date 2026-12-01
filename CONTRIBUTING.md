# 参与贡献（Contributing to Loom）

感谢你关注 **Loom**！欢迎提交 Issue、设计建议、插件仓库或 Pull Request。

## 开发环境准备

- **Node.js 24**（使用内置 `node:sqlite`）
- **pnpm 10+**
- **Git**

```bash
git clone https://github.com/Tsutomu-miku/loom.git
cd loom
pnpm install --frozen-lockfile
pnpm build
```

## 提交前必过门禁

所有 PR 在合并前均需通过以下检查：

```bash
pnpm typecheck
pnpm lint
pnpm test
```

验证工作台里的终端切页、真实 PTY 和 CSP 时，请在支持 `node-pty` 的 Linux 或 macOS 上运行 Chromium 回归测试：

```bash
pnpm exec playwright install chromium
pnpm test:browser
```

## 架构边界与开发约定

1. **保持微内核精简**：控制面（`control-plane/`）只承载通用底座能力与总线抽象，不合入特定业务服务的硬编码逻辑；具体业务能力请作为独立插件发布（参考 [`Tsutomu-miku/loom-plugins`](https://github.com/Tsutomu-miku/loom-plugins)）。
2. **契约先行**：新增或调整协议/清单字段时，同步更新 `specs/*.schema.json`、Zod 校验与对应单测。
3. **安全与脱敏**：任何涉及外部凭据、Token、跨节点代理或文件读写的改动，必须补充越权/脱敏/边界回归测试，禁止在日志、示例或测试中写入真实凭据、公网 IP 或个人隐私信息。
4. **文档同步**：对外可见的接口、环境变量、CLI 命令或架构变更，请同步更新 `README.md`、`ARCHITECTURE.md` 或对应子目录 README。

## 开发自定义插件

无需改动 Loom 主仓库即可开发并分享插件：

1. 在独立 Git 仓库（或单仓库的子目录）中提供 `plugin.yaml`（参考 [`specs/plugin.schema.json`](specs/plugin.schema.json)）；
2. 实现 `host.entry` 导出 `activate(ctx)`，按需注册 Actions、路由、UI 槽位、引擎、渠道或摘要卡片；
3. 在 Loom Web 控制台 `/plugins` 点击「+ 添加插件」粘贴你的 GitHub 仓库链接即可完成安装与热加载。

更详细的插件契约与样式规范可参考 [`docs/10-microkernel-and-plugin-system.md`](docs/10-microkernel-and-plugin-system.md) 与 [`docs/15-ui-design-system-and-plugin-styling.md`](docs/15-ui-design-system-and-plugin-styling.md)。
