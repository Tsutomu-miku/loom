# `tools/` — 托管工具、工作流与适配器目录

本目录遵循 **「目录即工具（Directory-as-Tool）」** 约定：每个子目录代表一个被 `nas-hub` 托管的能力单元。

## 标准目录结构

```text
tools/
├── _drafts/                  # AI 生成或待审阅草稿目录（不自动对外启用）
└── <tool-id>/
    ├── manifest.yaml         # 必填：必须通过 specs/manifest.schema.json 校验
    ├── README.md             # 推荐：工具说明、依赖与回滚指引
    ├── run.sh / adapter.py   # 可选：script / adapter 执行入口（语言无关）
    └── tests/                # 推荐：支持 NASHUB_MOCK=1 的离线测试
```

## 编写新工具前的 4 条检查

1. 完整阅读 [`docs/03-capability-contract.md`](../docs/03-capability-contract.md) 与 [`specs/examples/`](../specs/examples/) 中的 4 类参考清单。
2. 每个 Action 必须显式标注 `risk`（`read` | `write` | `confirm`），变更类动作强烈建议实现 `dry_run: true`。
3. 严禁把任何 Token、密码、私有地址写死在 `manifest.yaml` 或脚本里，一律声明在 `config_schema`（带 `x-secret: true`）中由控制面注入。
4. 脚本所有诊断日志写 `stderr`，最终结构化 JSON 写入 `$NASHUB_RESULT_FILE`。

## 规划中的首批工具

- **M0**：`docker-update-check`（只读 Docker 镜像更新检查，支持 mock 模式）
- **M1**：`ai-toolchain-upgrade`（`debian-runtime` 容器外受控构建与切换）
- **M3**：`qb-adapter`、`jellyfin-adapter`、首个替代 MoviePilot 的独立媒体小工具（如 `media-organizer`）
- **M4**：白名单受控 Docker 升级、有状态账单/订阅服务接入清单
