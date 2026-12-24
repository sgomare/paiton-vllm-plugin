# Paiton dashboard

A Strata-style web GUI for this repository: browse the model library, start and stop the
repo's own Docker launchers, chat with the OpenAI-compatible vLLM servers and watch live
metrics — all from a browser on the machine that hosts the GPUs.

The interface design and interaction patterns are ported from
[Strata](https://github.com/Niko1221/Strata) (MIT License, © Niko1221 and the Strata
contributors); the host and screens are a rewrite for Paiton. See
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

## Run it

Requires Node.js 20+ (developed on Node 26). The dashboard runs anywhere; server control
needs Linux + Docker + an AMD GPU, and degrades gracefully (read-only catalog, no start
buttons) when they are missing.

```sh
cd dashboard
npm install
npm run build        # produces dist/
node server/index.mjs
# → http://127.0.0.1:8891
```

Or let [`serve.sh`](serve.sh) do the build-and-start dance for you — it is
idempotent, so it is safe to call any time:

```sh
bash dashboard/serve.sh          # build when needed, start when not running
bash dashboard/serve.sh status   # also: stop · --build · --foreground
```

For development (Vite dev server on :5188 proxying `/api` to the host):

```sh
npm run dev
```

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PAITON_DASHBOARD_PORT` | `8891` | port to listen on |
| `PAITON_DASHBOARD_BIND` | `127.0.0.1` | bind address; the model-script hook defaults it to `0.0.0.0` (LAN) |
| `PAITON_DASHBOARD_DATA` | `dashboard/.data` | chats, settings, pid/log and the bundled Node live here |

## Run it automatically

The dashboard is a **host process, not part of the vLLM images** — and that is on
purpose. It supervises the model servers through the docker CLI and docker socket,
launches the repo's own `run-*.sh` scripts from the checkout, and reads `amd-smi`,
`/proc` and `/sys` for host telemetry. Inside a model container it would have no
docker socket (it could not start, stop or adopt servers), no repo (the catalog's
launchers would not resolve), a container's-eye view of the hardware, and it would
die together with the very model you use its UI to restart. A dedicated dashboard
container is possible (docker socket + repo mount + `/dev/kfd`), but that is a
second container to manage — the opposite of the goal.

**Every model startup script starts it for you.** The launchers under `models/`
(`serve-docker.sh`, `run-*.sh`, `launch.sh`) call `dashboard/serve.sh` before
starting their container — idempotently, so it is a no-op once a dashboard is up.
On Linux, when the host has no Node.js 20+, `serve.sh` downloads a pinned Node LTS
into `dashboard/.data/node` (user-local: no root, no package manager, no system
files touched; other operating systems are left to install Node themselves).
Through the hook the dashboard listens on `0.0.0.0:8891` (your LAN); export
`PAITON_DASHBOARD_BIND=127.0.0.1` to keep it on the host machine only. `--dry-run`,
`--stop` and `--logs` modes do not start it, and a dashboard failure never blocks a
model — you only get a one-line warning.

**systemd service (the most durable option).** The hook ties the dashboard's life
to your model scripts; a systemd unit decouples it — it survives reboots, restarts
itself if it ever dies, and you can then start/stop models from its own UI:

```sh
sudo cp dashboard/packaging/paiton-dashboard.service /etc/systemd/system/
sudoedit /etc/systemd/system/paiton-dashboard.service   # set User + checkout paths
sudo systemctl daemon-reload
sudo systemctl enable --now paiton-dashboard
```

`serve.sh` stays the manual entry point (`status` · `stop` · `--build` ·
`--foreground`). After `git pull`, run `bash dashboard/serve.sh stop && bash
dashboard/serve.sh`: the pulled sources are newer than the build, so the UI is
rebuilt and the host restarts with any server-side changes. A *running* dashboard
keeps serving the old `dist/` until then — the hook only rebuilds when it starts
the host itself.

## What it does

- **Chat** — sessions stored in `.data/chats/`; answers stream as NDJSON frames through the
  host (the vLLM servers send no CORS headers). Reasoning models show a collapsible thinking
  section; per-model controls for `enable_thinking` / `reasoning_effort`.
- **Models** — the library in [`catalog/paiton-models.json`](catalog/paiton-models.json):
  12 chat models with launch specs (port, bind, flags, capabilities) and 9 image/video/3D/tool
  entries with their terminal commands. The start dialog shows the exact command the
  launcher will run before you start anything.
- **Servers** — start/stop through the repo's launchers (`models/*/serve-docker.sh`,
  `run-qwen4-35b.sh`, `run-rocm10.sh`, `run-flashnext.sh`), container logs, and per-server
  API keys (kept in the host's memory only — never persisted, never sent to the UI).
  Containers started from a terminal are adopted automatically.
- **Monitor** — GPU sensors (`rocm-smi`), per-server queue/KV-cache from vLLM `/metrics`,
  host-measured tokens per second and time-to-first-token, and a recent-request log.
- **About** — a read-only page: what the dashboard is, how it connects, where your data
  lives, and the attributions.

## Host API

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | version, uptime, docker availability |
| `GET /api/catalog` | the model catalog |
| `GET /api/servers` | live state of every catalog server |
| `POST /api/servers/:id/start` · `/stop` | run / stop the launcher |
| `POST /api/servers/:id/preview` | the command start would run (API key masked) |
| `GET /api/servers/:id/logs?tail=N` | captured launcher/container output |
| `PUT /api/servers/:id/key` | set the proxy API key (memory only) |
| `GET /api/monitor` | one metrics snapshot |
| `GET /api/events` | SSE: `servers`, `monitor` (1×/s), `chats`, `settings` |
| `GET/POST/PUT/DELETE /api/chats…` | chat history |
| `POST /api/chat/stream` | one turn; NDJSON frames `start/delta/reasoning/stats/done/error` |
| `POST /api/chat/stop` | cancel an in-flight turn |
| `GET/PUT /api/settings` | dashboard settings |
| `GET /api/proxy/:serverId/health\|models\|metrics` | pass-throughs to a running server |

## Layout

```
dashboard/
  catalog/paiton-models.json   the model library (data foundation)
  serve.sh                     idempotent build-and-start launcher (also systemd ExecStart)
  packaging/                   paiton-dashboard.service — systemd unit template
  server/                      zero-dependency Node host
    index.mjs                  routes, SSE wiring, static serving
    launchers.mjs              start/stop supervisor, external-container adoption
    proxy.mjs                  OpenAI SSE → NDJSON chat frames, metrics merge
    monitor.mjs                /metrics + rocm-smi snapshots
    chat-store.mjs settings.mjs events.mjs catalog.mjs util.mjs
  src/                         React 19 + Vite 6 frontend (hash router, no UI kit)
    app/ screens/ components/ lib/ styles/
  scripts/dev.mjs              dev runner (host + Vite together)
```

Chats and settings are plain JSON under `.data/` (gitignored). Nothing secret is written
to disk; API keys live in the host's memory for the lifetime of the process.