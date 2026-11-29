---
sidebar_position: 7
title: "Docker 终端后端"
description: "在 Docker 沙箱中执行工具命令，而非在容器内运行 agent"
---

# Docker 终端后端

此仓库不再构建或发布独立的 OMA Agent Docker 镜像。请先[安装原生 CLI](../getting-started/installation.md)，再直接运行 `hermes`、`hermes gateway run` 或 `hermes serve`。

Docker 仍可作为工具命令的可选执行后端，不影响 agent 或 gateway 的安装方式。启动 Docker 后，在 `config.yaml` 中设置 `terminal.backend: docker`，或执行：

```sh
hermes config set terminal.backend docker
```

沙箱镜像、持久化、挂载及凭据转发的说明见[配置 → Docker 后端](./configuration.md#docker-后端)。
