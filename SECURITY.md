# 安全策略（Security Policy）

Loom 用于托管个人服务器、NAS 与多设备工作流中的核心能力，默认遵循 **最小权限边界** 与 **数据主权优先** 原则。

## 核心安全设计

- **数据留存本地**：`Loom Server` 的 SQLite 数据库、加密 KV 密钥（`data/db/run-key`）、节点令牌哈希与审计日志均仅保存在你可控的中心主机。
- **插件信任边界**：Host 插件与控制面共享 Node.js 进程，安装或更新任何第三方插件/脚本前请务必审阅源码与清单权限；`docker.sock` 等高危宿主机权限应隔离在受控白名单代理容器内。
- **凭据与反代防护**：
  - 所有管理接口与插件 API 强制要求 Bearer Token（或带签名的 Webhook）；
  - 临时 MCP Token（`loom_mcp_*`）仅允许直连本机回环调用，携带 `X-Forwarded-For` / `Forwarded` 反代头时会被拒绝；
  - `loom node` 在非 loopback 地址下强制要求 `wss://`（TLS）。
- **日志与快照脱敏**：控制面自动擦除管理员 Token、节点 Token、已声明密钥入参以及插件通过 `ctx.registerSecret()` 注册的敏感值。

## 反馈安全漏洞

如果你发现了潜在的安全隐患（如鉴权绕过、路径穿越、脱敏遗漏、跨节点越权等）：

- **请勿在公开 Issue 中直接披露可复现的攻击细节或真实凭据**；
- 请优先使用 GitHub 仓库的 **Security Advisories（Private vulnerability reporting）** 私密提交，或在脱敏后联系仓库维护者。

我们会在核实后尽快提供修复与更新说明。
