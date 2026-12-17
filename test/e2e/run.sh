#!/usr/bin/env bash
set -euo pipefail

# Browser E2E gate: boot the built Worker against an isolated D1/R2 state
# directory and let Playwright drive the storefront + admin flows. State is
# created from the same migrations the integration gate uses, then leaves
# everything behind in a temp directory so a developer's local store is untouched.

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if [[ ! -f dist/server/wrangler.json ]]; then
  echo "test:e2e needs a production build (run npm run build first)" >&2
  exit 1
fi

state_dir="$(mktemp -d "${TMPDIR:-/tmp}/minshop-e2e.XXXXXX")"
worker_log="$state_dir/worker.log"
worker_pid=""
test_port="${E2E_PORT:-8792}"
status=0

curl() { command curl -q "$@"; }

cleanup() {
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill "$worker_pid" 2>/dev/null || true
    wait "$worker_pid" 2>/dev/null || true
  fi
  if [[ "${E2E_KEEP_STATE:-0}" == "1" ]]; then
    echo "E2E state kept at $state_dir" >&2
  else
    rm -rf "$state_dir"
  fi
}
trap cleanup EXIT INT TERM

npx wrangler d1 migrations apply DB --local --persist-to "$state_dir" >/dev/null

# Same observability workaround as test/integration/d1-integration.sh: the dev
# proxy's collector intermittently answers with its own bare 500.
export X_LOCAL_OBSERVABILITY=false
npx wrangler dev \
  --config dist/server/wrangler.json \
  --persist-to "$state_dir" \
  --var AUTH_SECRET:e2e-auth-secret \
  --var SECRETS_KEK:e2e-secrets-kek \
  --ip 127.0.0.1 \
  --port "$test_port" >"$worker_log" 2>&1 &
worker_pid="$!"

ready=""
for _ in {1..60}; do
  if ready="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/api/products?limit=1" 2>/dev/null)"; then
    break
  fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then
    sed -n '1,200p' "$worker_log" >&2
    exit 1
  fi
  sleep 0.25
done

if [[ -z "$ready" ]]; then
  sed -n '1,200p' "$worker_log" >&2
  echo "E2E failed: Worker did not become ready" >&2
  exit 1
fi

E2E_BASE_URL="http://127.0.0.1:$test_port" npx playwright test "$@" || status=$?

if [[ "$status" -ne 0 ]]; then
  echo "--- worker log ---" >&2
  sed -n '1,200p' "$worker_log" >&2
fi
exit "$status"
