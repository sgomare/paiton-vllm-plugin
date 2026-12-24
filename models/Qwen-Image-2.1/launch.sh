#!/usr/bin/env bash
set -euo pipefail
# Keep the Paiton dashboard running alongside this server (idempotent; installs Node.js on Linux if missing).
PAITON_DASHBOARD_BIND="${PAITON_DASHBOARD_BIND:-0.0.0.0}" bash "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)/dashboard/serve.sh" >/dev/null ||
  echo 'warning: the Paiton dashboard did not start (see dashboard/.data/dashboard.log)' >&2
package_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec "${PAITON_PYTHON:-python3}" "$package_dir/run.py" "$@"
