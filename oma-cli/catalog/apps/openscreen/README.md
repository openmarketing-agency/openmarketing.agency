# OpenScreen

[OpenScreen](https://github.com/getopenscreen/openscreen) 2.4.0 for agent-made product demo videos: a headless capture of a web page, then cursor, zooms, callouts and an MP4 or GIF export. The image is built from [`oma/images/openscreen`](../../../../oma/images/openscreen) and runs OpenScreen's `openscreen mcp` behind an HTTP MCP bridge, with Xvfb for Electron and Mesa lavapipe for rendering. It needs no GPU.

## What is different about this app

- **linux/amd64 only.** OpenScreen ships no arm64 Linux build, so the manifest declares `platforms: [linux/amd64]`. Install refuses an arm64 Docker host. For development only, `OMA_APPS_ALLOW_EMULATION=1` runs it emulated (Docker Desktop on Apple Silicon), which is slower.
- **Private route.** Traefik serves it only on the loopback entrypoint, `http://127.0.0.1:<private_port>/openscreen` (port 8090 unless `oma apps init --private-port` chose another). It has no public host, and `oma apps domain` and `oma apps tunnel` refuse it.
- **Reached through Workspace.** In **Campaign → Tools**, choose **OMA-managed** for OpenScreen and **Connect**. Workspace asks the host app manager for this deployment's endpoint and key, registers the managed MCP route, and **Sync tools** gives each campaign role `oma-openscreen`. OpenScreen calls may run for up to 30 minutes; other managed apps keep the 30-second limit.
- **Files stay in the app's volume.** Takes, projects and exports live in `oma_openscreen_media`. A role copies a finished video into its own `saves/` with Workspace's `saveExport` tool, and puts a voiceover or logo into the volume with `uploadMedia`. The volume is not backed up: exports are kept in the agents' `saves/`.

## Install

```sh
oma apps install openscreen --plan
oma apps install openscreen
oma apps verify openscreen
```

Setup and verify check that the bridge is healthy, that its generated `OPENSCREEN_API_KEY` lists OpenScreen's tools and `capture` over MCP, and that a request without the key is refused. The container takes about 1.1 GB of memory in use, so the manifest reserves 1.5 GB.

## Output defaults

The bridge starts new projects at 16:9 and exports MP4s at 30 fps when an agent does not choose, and says so in the tool result. An agent can change either, for example `setAspectRatio 9:16` for Reels or Shorts. To change the defaults for an installation, set `OMA_ASPECT_RATIO` and `OMA_EXPORT_FPS` in an override.

## Logs

`oma apps logs openscreen` prints one JSON object per line: `tool_call` (tool, ms, ok, key arguments, result and output size), `default_applied`, `tool_refused`, `http_rejected`, `file_get`, `file_put` and `upstream_*` (OpenScreen's own output). A `reqId` ties the lines of one request together. The key is never logged, and storyboards and callout text are logged as sizes only.
