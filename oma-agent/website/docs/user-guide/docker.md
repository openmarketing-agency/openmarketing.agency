---
sidebar_position: 7
title: "Docker terminal backend"
description: "Run tool commands in a Docker sandbox without running the agent in Docker"
---

# Docker terminal backend

This checkout does not build or publish a standalone OMA Agent Docker image.
[Install the native CLI](../getting-started/installation.md) and run `hermes`,
`hermes gateway run`, or `hermes serve` directly. For data from an existing
container, see [Switching to a source checkout](./switching-to-source.md#docker-users).

Docker remains an optional execution backend for tool commands. It does not
change how the agent or gateway is installed. With Docker running, select
`terminal.backend: docker` in `config.yaml` or run:

```sh
hermes config set terminal.backend docker
```

See [Configuration → Docker Backend](./configuration.md#docker-backend) for
sandbox images, persistence, mounts and credential forwarding.
