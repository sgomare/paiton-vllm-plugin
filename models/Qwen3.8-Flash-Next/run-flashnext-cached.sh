#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Keep the Paiton dashboard running alongside this server (idempotent; installs Node.js on Linux if missing).
PAITON_DASHBOARD_BIND="${PAITON_DASHBOARD_BIND:-0.0.0.0}" bash "$script_dir/../../dashboard/serve.sh" >/dev/null ||
  echo 'warning: the Paiton dashboard did not start (see dashboard/.data/dashboard.log)' >&2
# Decode mode with the prefix-caching opt-in (align mode, 2,048-token blocks; byte-identical hits). Options you pass come later.
exec python3 "$script_dir/launch-flashnext.py" --mode decode --prefix-caching --name paiton-flashnext-cached "$@"
