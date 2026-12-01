# OpenScreen on a headless Ubuntu host

Does OpenScreen (getopenscreen/openscreen 2.4.0) make demo videos on a cloud-style Ubuntu box with no GPU and no desktop, and how long does it take?

```bash
# One container (OpenScreen and Hermes together)
./run.sh                                     # scripted pipeline, no model
OPENROUTER_API_KEY=... ./run-agent.sh        # Hermes agent runs the openscreen-demo prompt

# Two containers: the sidecar design OMA will ship
./run-sidecar.sh                             # scripted pipeline over HTTP MCP, no model
OPENROUTER_API_KEY=... ./run-sidecar.sh      # plus a Hermes agent in its own container
```

Needs Docker with `linux/amd64` (emulated on Apple Silicon). The first build takes about 10 minutes. Results land in `results/<stamp>/` (gitignored): `metrics.json` or `agent-metrics.json`, the MP4s, frames and logs. None of this runs in CI.

## Host setup the test proves

- `linux/amd64` only: OpenScreen ships no arm64 Linux build.
- One long-running `Xvfb :99` with `DISPLAY=:99`. Do not wrap `openscreen mcp` in `xvfb-run`: it merges stderr into stdout and corrupts the stdio JSON-RPC.
- `mesa-vulkan-drivers`: the compositor renders on lavapipe (llvmpipe) when there is no GPU.
- `openscreen --no-sandbox mcp` when running as root in a container.
- No live recording (`startRecording`): use the `openscreen-capture` skill's headless Playwright recipe. Install that skill alongside `openscreen-demo`.
- oma-agent needs **Python 3.14** (its core dependencies are gated on `python_version >= '3.14'`; Ubuntu 24.04 ships 3.12) and the **`.[mcp]` extra**. Without that extra, Hermes registers MCP servers but cannot connect to them.

## Results, 2026-12-01

Docker Desktop on Apple Silicon, amd64 under Rosetta (`VirtualApple`), 10 CPUs, 8.3 GB, llvmpipe Vulkan. Expect a native x86 host to be faster.

### Scripted pipeline (`run.sh`)

| Stage | Seconds |
|---|---|
| `openscreen help` (cold Electron start) | 1.52 |
| `openscreen sources` | 3.19 |
| Headless capture + encode (12.2 s take, 2560×1440, captured at 19.7 fps) | 20.61 |
| MCP connect + list 64 tools | 1.58 |
| `createProject` / `setPointerTrack` | 0.96 / 0.01 |
| `exportVideo` 720p (2 runs) | 8.82 / 6.98 (0.72× / 0.57× of the video's length) |
| `exportVideo` 1080p | 11.73 (0.96×) |
| `getFrames` (3) | 1.04 |
| CLI `export` 720p | 10.34 (0.85×) |
| **Total** | **66.8** |

The first image build took 567 s; the image is 1.1 GB.

### Agent (`run-agent.sh`, `anthropic/claude-sonnet-5.5`, MCP working)

| Metric | Value |
|---|---|
| Wall time, prompt to answer | 260.9 s |
| Tools / model + overhead | 150.6 s / 110.3 s |
| Tool calls | 34 (1 error, recovered) |
| `npx skills add` (3 calls) | ≈ 81 s |
| Headless capture | 27.6 s |
| `exportVideo` 1080p30 (×2) | 13.7 s, 14.3 s |
| `getFrames` / `getContactSheet` (5 calls) | 12.4 s |
| Tokens | 1.03 M in (953 K cache read), 8.2 K out |
| Cost (list price, upper bound) | ≤ $2.14 |
| Output | 15.63 s, 1920×1080, 30 fps, 2.64 MB |

An earlier run without the `mcp` extra also finished (318 s, ≤ $2.24, 16 s at 1080p60). The agent drove `openscreen mcp` through a client it wrote itself, and it could not see its frames.

## Two containers: the sidecar design (`run-sidecar.sh`)

Hermes runs alone in `agent`, with Python 3.14, the `mcp` extra and pre-installed skills, and no OpenScreen, browser or Xvfb. OpenScreen runs in `openscreen` behind `sidecar/bridge.mjs`: one long-lived `openscreen mcp` behind Streamable HTTP on :8931. The bridge checks a bearer key, keeps every path argument inside `/srv/oma-media`, and adds a `capture` tool that runs the headless recipe in that container. The two containers share only that endpoint and the media folder, which is mounted at the same path in both. The demo app is served from a third container.

| Stage (bench, 12.3 s take) | Seconds |
|---|---|
| Sidecar ready (Xvfb + Electron + MCP connected), warm / cold | 10.1 / 26.5 |
| Request without the key → 401; `/etc/passwd` path → refused | ok |
| HTTP connect + list tools | 0.07 |
| `capture` in the sidecar | 25.2 |
| `exportVideo` 720p (2 runs) / 1080p | 10.2, 7.3 / 11.7 (0.96× of the video's length) |
| `getFrames` ×3 (194 KB) | 0.97 |

Images: sidecar 1.1 GB, agent 426 MB. Sidecar RSS after a run is about 1.1 GB.

| Agent (`claude-sonnet-5.5`, skills pre-installed) | Value |
|---|---|
| Wall time, prompt to answer | 133.2 s |
| Tools / model + overhead | 56.7 s / 76.5 s |
| Tool calls | 24, no errors |
| `capture` / `exportVideo` (1080p60) | 25.6 s / 22.1 s |
| Tokens | 622 K in (564 K cache read), 5.8 K out |
| Cost (list price, upper bound) | ≤ $1.30 |
| Output | 16.07 s, 1752×1080, 60 fps, 4.02 MB |

### Output defaults and logging (bridge)

The bridge applies OMA's output defaults, says so in each tool result, and lets the agent override them:
- `createProject` → `setAspectRatio 16:9`, so `good` exports are 1920×1080 and `medium` 1280×720, not 1752×1080 / 1168×720.
- `exportVideo` without `fps` → 30 fps (OpenScreen's default is 60).

The bench checks both. Logs are one JSON object per line: `tool_call` (tool, ms, ok, key args, result incl. output size), `default_applied`, `tool_refused`, `http_rejected`, `upstream_*`. A `reqId` ties the lines of one request together. Storyboard source and callout text are logged as sizes only, and the key is never logged.

Agent run with the defaults: 153.2 s wall (62.8 s tools / 90.4 s model), 26 tool calls (1 error: a call without `projectId`, recovered), 677 K in / 6.5 K out tokens, ≤ $1.42. Output: 16.0 s, **1920×1080, 30 fps, 2.93 MB**. The previous run made 4.02 MB at 1752×1080 and 60 fps.
