#!/usr/bin/env bash
# Idempotent launcher for the Paiton dashboard host — the "one thing to manage" switch.
#
# Makes sure Node.js 20+ is available (on Linux it downloads a pinned Node LTS into
# .data/node when the host has none — no root, no system package manager needed),
# builds the web UI when it is missing or older than the sources, then starts the
# dashboard unless one is already listening. Safe to call from any model launcher
# script, from @reboot, or as a systemd ExecStart (with --foreground). The startup
# scripts under models/ call this automatically, so the dashboard comes up with
# the first model you start.
#
#   bash dashboard/serve.sh               # build if needed, start if not running
#   bash dashboard/serve.sh --build       # force a frontend rebuild first
#   bash dashboard/serve.sh --foreground  # run attached (systemd, tmux)
#   bash dashboard/serve.sh stop          # stop the instance serve.sh started
#   bash dashboard/serve.sh status        # pid, health and URL
#
# Environment (the same names the server reads):
#   PAITON_DASHBOARD_PORT  listen port          (default 8891)
#   PAITON_DASHBOARD_BIND  bind address         (default 127.0.0.1; 0.0.0.0 for LAN)
#   PAITON_DASHBOARD_DATA  pid file, log, bundled Node, chats and settings
#                          (default dashboard/.data)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PAITON_DASHBOARD_PORT:-8891}"
BIND="${PAITON_DASHBOARD_BIND:-127.0.0.1}"
DATA="${PAITON_DASHBOARD_DATA:-$HERE/.data}"
PIDFILE="$DATA/dashboard.pid"
LOG="$DATA/dashboard.log"
NODE_VERSION=v24.24.0  # pinned Node LTS used when the host has no Node 20+ of its own
MODE=ensure
FORCE_BUILD=0

usage() {
  cat <<'USAGE'
Usage: bash dashboard/serve.sh [--build] [--foreground] | stop | status

  (no argument)  ensure Node 20+, build the UI when missing/stale, start the
                 dashboard when not running
  --build        force a frontend rebuild first (also rebuilds a running instance's dist)
  --foreground   build if needed, then run the host in this process (systemd, tmux)
  stop           stop the instance serve.sh started (pid file under .data/)
  status         report whether the dashboard runs and where

After `git pull`, run `serve.sh stop && serve.sh`: the pulled sources are newer
than dist/, so the build runs again and the host picks up server-side changes too.
USAGE
}

while (($#)); do
  case $1 in
    -f|--foreground) MODE=foreground; shift ;;
    --build) FORCE_BUILD=1; shift ;;
    stop) MODE=stop; shift ;;
    status) MODE=status; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "serve.sh: unknown option '$1'" >&2; usage >&2; exit 2 ;;
  esac
done

# Several model launchers may call serve.sh at once; serialize them so two builds
# or two hosts never race. (flock ships with Linux; macOS simply skips the lock.)
if command -v flock >/dev/null 2>&1; then
  mkdir -p "$DATA"
  exec 9>"$DATA/serve.lock"
  flock 9
fi

# One HTTP health probe of the dashboard API; $1 is the host to ask.
probe() {
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS -m 2 "http://$1:$PORT/api/health" >/dev/null 2>&1; then return 0; fi
    return 1
  fi
  if node -e 'fetch(`http://${process.argv[1]}:${process.argv[2]}/api/health`, { signal: AbortSignal.timeout(1500) })
      .then((response) => process.exit(response.ok ? 0 : 1))
      .catch(() => process.exit(1))' "$1" "$PORT" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

# Is a dashboard listening? One bound to 0.0.0.0 answers on 127.0.0.1 as well;
# one bound to a concrete LAN address only answers there.
healthy() {
  if probe 127.0.0.1; then return 0; fi
  if [[ $BIND != 127.0.0.1 ]]; then
    if probe "$BIND"; then return 0; fi
  fi
  return 1
}

# The pid recorded by a previous serve.sh start, when that process still lives.
running_pid() {
  if [[ -f $PIDFILE ]]; then
    local pid
    pid="$(cat "$PIDFILE" 2>/dev/null || true)"
    if [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null; then printf '%s' "$pid"; fi
  fi
  return 0
}

needs_build() {
  if [[ $FORCE_BUILD == 1 ]]; then return 0; fi
  if [[ ! -f $HERE/dist/index.html ]]; then return 0; fi
  # Rebuild when any source file is newer than the built index (e.g. after git pull).
  if [[ -n $(find "$HERE/src" "$HERE/index.html" "$HERE/public" -newer "$HERE/dist/index.html" 2>/dev/null | head -n 1) ]]; then
    return 0
  fi
  return 1
}

# --- Node.js -------------------------------------------------------------------
# The dashboard host needs Node 20+. A system install that is new enough wins;
# otherwise fall back to the pinned copy under .data/node, downloading it on
# Linux when neither exists (user-local: no root, no package manager, no system
# files touched). Other operating systems are left to install Node themselves.

node_major_ok() {  # $1: path to a node binary; true when it reports a major >= 20
  local major
  major="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
  [[ $major =~ ^[0-9]+$ ]] && ((major >= 20))
}

ensure_node() {
  if command -v node >/dev/null 2>&1 && node_major_ok "$(command -v node)"; then
    return 0
  fi
  if [[ -x $DATA/node/bin/node ]] && node_major_ok "$DATA/node/bin/node"; then
    export PATH="$DATA/node/bin:$PATH"
    return 0
  fi
  if [[ $(uname -s) != Linux ]]; then
    echo "serve.sh: Node.js 20+ is required but not installed; the automatic install supports Linux only." >&2
    echo "  Install Node from your package manager or https://nodejs.org, then run serve.sh again." >&2
    return 1
  fi
  local arch url tgz
  case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "serve.sh: no automatic Node install for $(uname -m); install Node 20+ manually." >&2; return 1 ;;
  esac
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    echo "serve.sh: curl or wget is needed to download Node.js." >&2
    return 1
  fi
  url="https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-$arch.tar.gz"
  tgz="$DATA/node-$NODE_VERSION-linux-$arch.tar.gz"
  mkdir -p "$DATA"
  echo "serve.sh: Node.js 20+ not found - downloading Node $NODE_VERSION (one-time, about 50 MB)..." >&2
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$tgz" "$url"
  else
    wget -q -O "$tgz" "$url"
  fi || { echo "serve.sh: download failed: $url" >&2; return 1; }
  rm -rf "$DATA/node"
  mkdir -p "$DATA/node"
  tar -xzf "$tgz" --strip-components=1 -C "$DATA/node" || { echo "serve.sh: extracting $tgz failed." >&2; return 1; }
  rm -f "$tgz"
  export PATH="$DATA/node/bin:$PATH"
  node_major_ok "$DATA/node/bin/node" || { echo "serve.sh: the downloaded Node does not run on this host." >&2; return 1; }
  echo "serve.sh: Node $(node -p process.version) ready under $DATA/node." >&2
}

build() {
  cd "$HERE"
  if [[ ! -d node_modules ]]; then
    echo "serve.sh: installing dashboard dependencies (npm ci)..." >&2
    npm ci --no-audit --no-fund
  fi
  echo "serve.sh: building the web UI..." >&2
  npm run build
}

export_env() {
  export PAITON_DASHBOARD_PORT="$PORT" PAITON_DASHBOARD_BIND="$BIND" PAITON_DASHBOARD_DATA="$DATA"
}

start() {
  ensure_node
  mkdir -p "$DATA"
  if needs_build; then build; fi
  export_env
  nohup node "$HERE/server/index.mjs" --dist "$HERE/dist" >>"$LOG" 2>&1 &
  local pid=$!
  echo "$pid" >"$PIDFILE"
  local attempt
  for attempt in $(seq 1 20); do
    if healthy; then
      echo "dashboard running (pid $pid) — http://${BIND}:${PORT}"
      echo "log: $LOG"
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "serve.sh: the host exited during startup; last lines of $LOG:" >&2
      tail -n 20 "$LOG" >&2 || true
      rm -f "$PIDFILE"
      return 1
    fi
    sleep 0.5
  done
  echo "serve.sh: started (pid $pid) but not answering on ${BIND}:${PORT} yet — watch $LOG" >&2
  return 1
}

foreground() {
  ensure_node
  if needs_build; then build; fi
  export_env
  cd "$HERE"
  exec node server/index.mjs --dist dist
}

stop() {
  local pid
  pid="$(running_pid)"
  if [[ -z $pid ]]; then
    if healthy; then
      echo "a dashboard is answering on ${BIND}:${PORT}, but serve.sh has no pid file for it" >&2
      echo "(it was started by hand — stop it there, or: pkill -f 'server/index.mjs')" >&2
      return 1
    fi
    echo "not running"
    return 0
  fi
  kill "$pid"
  rm -f "$PIDFILE"
  echo "stopped (pid $pid)"
}

status() {
  local pid
  pid="$(running_pid)"
  if [[ -n $pid ]]; then
    if healthy; then
      echo "running (pid $pid) — http://${BIND}:${PORT}"
    else
      echo "pid $pid is alive but not answering on ${BIND}:${PORT}"
    fi
    return 0
  fi
  if healthy; then
    echo "running (started outside serve.sh) — http://${BIND}:${PORT}"
    return 0
  fi
  echo "not running"
}

case $MODE in
  stop) stop ;;
  status) status ;;
  foreground) foreground ;;
  *)
    pid="$(running_pid)"
    if [[ -n $pid ]] || healthy; then
      if [[ $FORCE_BUILD == 1 ]]; then
        ensure_node
        build
        echo "rebuilt — the running host serves the new dist/ from disk; reload the browser."
        echo "Server-side changes also need a restart: serve.sh stop && serve.sh"
      else
        echo "dashboard already running — http://${BIND}:${PORT} (nothing to do)"
      fi
      exit 0
    fi
    start
    ;;
esac