#!/usr/bin/env bash
# Idempotent launcher for the Paiton dashboard host — the "one thing to manage" switch.
#
# Builds the web UI when it is missing or older than the sources, then starts the
# dashboard unless one is already listening. Safe to call from any model launcher
# script, from @reboot, or as a systemd ExecStart (with --foreground).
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
#   PAITON_DASHBOARD_DATA  pid file, log, chats and settings (default dashboard/.data)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PAITON_DASHBOARD_PORT:-8891}"
BIND="${PAITON_DASHBOARD_BIND:-127.0.0.1}"
DATA="${PAITON_DASHBOARD_DATA:-$HERE/.data}"
PIDFILE="$DATA/dashboard.pid"
LOG="$DATA/dashboard.log"
MODE=ensure
FORCE_BUILD=0

usage() {
  cat <<'USAGE'
Usage: bash dashboard/serve.sh [--build] [--foreground] | stop | status

  (no argument)  build the UI when missing/stale, start the dashboard when not running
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

# One HTTP health probe of the dashboard API; $1 is the host to ask.
probe() {
  node -e 'fetch(`http://${process.argv[1]}:${process.argv[2]}/api/health`, { signal: AbortSignal.timeout(1500) })
    .then((response) => process.exit(response.ok ? 0 : 1))
    .catch(() => process.exit(1))' "$1" "$PORT" >/dev/null 2>&1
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

build() {
  cd "$HERE"
  if [[ ! -d node_modules ]]; then
    echo "serve.sh: installing dashboard dependencies (npm ci)…" >&2
    npm ci --no-audit --no-fund
  fi
  echo "serve.sh: building the web UI…" >&2
  npm run build
}

export_env() {
  export PAITON_DASHBOARD_PORT="$PORT" PAITON_DASHBOARD_BIND="$BIND" PAITON_DASHBOARD_DATA="$DATA"
}

start() {
  mkdir -p "$DATA"
  if needs_build; then build; fi
  export_env
  nohup node "$HERE/server/index.mjs" --dist dist >>"$LOG" 2>&1 &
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