# Docker 镜像只读检查

通过 `docker-update-check.check_updates` 查询登记的 Compose 项目。运行中容器的镜像 ID 是本地镜像配置摘要，工具使用远端清单中的配置摘要对比。遇到多架构清单，先按已安装镜像的系统与架构定位对应清单。固定摘要、无法识别的引用、默认跳过的代理及查询失败分别标在结果列表中。 [Docker Buildx 清单检查](https://docs.docker.com/reference/cli/docker/buildx/imagetools/inspect/)

`NASHUB_MOCK=1` 使用固定数据，可以直接用来验证 CLI、MCP、日志和结果。

真实检查需要可信的 Docker API 只读代理。代理仅需开放 `GET /containers/json` 与 `GET /images/<image-id>/json`。Registry 查询使用控制面环境中可用的 Docker CLI 和 Buildx。通过 `NASHUB_TOOL_CONFIG_FILE` 为工具配置项目白名单，例如

```json
{
  "docker-update-check": {
    "docker_read_url": "https://docker-inventory.example",
    "allowed_stacks": ["media"],
    "protected_services": ["mihomo"]
  }
}
```

可选配置包括 `docker_read_token`（代理 Bearer Token）、`docker_bin`（Docker CLI 路径）与 `docker_config_dir`（Registry 认证配置目录）。Agent 只能传入 `stack` 和 `include_protected`。后者仅将受保护服务纳入读检查。Daemon 查询固定使用 GET，镜像查询调用 Buildx 的 `imagetools inspect --raw`。
