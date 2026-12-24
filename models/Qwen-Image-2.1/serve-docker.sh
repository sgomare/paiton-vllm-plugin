#!/usr/bin/env bash
set -euo pipefail
# Keep the Paiton dashboard running alongside this server (idempotent; installs Node.js on Linux if missing).
PAITON_DASHBOARD_BIND="${PAITON_DASHBOARD_BIND:-0.0.0.0}" bash "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)/dashboard/serve.sh" >/dev/null ||
  echo 'warning: the Paiton dashboard did not start (see dashboard/.data/dashboard.log)' >&2
image="${PAITON_IMAGE:-ghcr.io/eliovp/paiton-vllm-plugin:qwen-image21-mxfp4-rdna4-v1.1.0}"
cache="${PAITON_CACHE:-paiton-qwen-image21-cache}"
port="${PAITON_PORT:-8191}"
# The API listens on every interface (0.0.0.0); PAITON_BIND=127.0.0.1 keeps it on this machine.
bind="${PAITON_BIND:-0.0.0.0}"
name="${PAITON_CONTAINER:-paiton-qwen-image21}"
exec docker run --rm --name "$name" --device /dev/kfd --device /dev/dri \
  --ipc=host -p "$bind:$port:8191" -v "$cache:/cache" "$image" "$@"
