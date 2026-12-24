#!/usr/bin/env bash
# Start the LTX-2.5 server. The first start downloads the 38 GB weights (see README.md).
#   PAITON_DETACH=1 ./launch.sh      # run in the background; follow with: docker logs -f paiton-ltx-2.5
set -euo pipefail
# Keep the Paiton dashboard running alongside this server (idempotent; installs Node.js on Linux if missing).
PAITON_DASHBOARD_BIND="${PAITON_DASHBOARD_BIND:-0.0.0.0}" bash "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)/dashboard/serve.sh" >/dev/null ||
  echo 'warning: the Paiton dashboard did not start (see dashboard/.data/dashboard.log)' >&2
image="${PAITON_IMAGE:-ghcr.io/eliovp/paiton-vllm-plugin:ltx-2.5-rdna4-v0.1.0@sha256:ec204b710b4536f1cb31785272d4996795522145d8abc7ccbc9442b9769c97a8}"
cache="${PAITON_CACHE:-paiton-ltx-2.5-cache}"            # a Docker volume name or an absolute host path
port="${PAITON_PORT:-30000}"
bind="${PAITON_BIND:-127.0.0.1}"                          # 0.0.0.0 serves other machines too
name="${PAITON_CONTAINER:-paiton-ltx-2.5}"
devices=(--device /dev/kfd)
if [ -n "${PAITON_RENDER:-}" ]; then devices+=(--device "$PAITON_RENDER"); else devices+=(--device /dev/dri); fi
detach=(); [ "${PAITON_DETACH:-0}" = 1 ] && detach=(-d)
env=(); [ -n "${HF_TOKEN:-}" ] && env=(-e HF_TOKEN)
exec docker run --rm "${detach[@]}" --name "$name" "${devices[@]}" --group-add video --ipc=host \
  "${env[@]}" -p "$bind:$port:30000" -v "$cache:/cache" "$image" "$@"
