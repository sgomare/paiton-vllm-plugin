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

For development (Vite dev server on :5188 proxying `/api` to the host):

```sh
npm run dev
```

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PAITON_DASHBOARD_PORT` | `8891` | port to listen on |
| `PAITON_DASHBOARD_BIND` | `127.0.0.1` | bind address; keep it local |
| `PAITON_DASHBOARD_DATA` | `dashboard/.data` | chats and settings live here |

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