#!/usr/bin/env bash
set -euo pipefail

# Browser E2E gate: boot the built Worker against an isolated D1/R2 state
# directory and let Playwright drive the storefront + admin flows. State is
# created from the same migrations the integration gate uses, then leaves
# everything behind in a temp directory so a developer's local store is untouched.
#
# Each browser project gets a fresh Worker + D1 state: the first test walks the
# first-run setup wizard, which can only happen once per state directory.

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if [[ ! -f dist/server/wrangler.json ]]; then
  echo "test:e2e needs a production build (run npm run build first)" >&2
  exit 1
fi

curl() { command curl -q "$@"; }

base_port="${E2E_PORT:-8792}"
browsers_env="${E2E_BROWSERS:-chromium,webkit,firefox}"
args=("$@")

explicit_project=false
for arg in "${args[@]}"; do
  case "$arg" in
    --project|--project=*) explicit_project=true ;;
  esac
done

projects=()
if $explicit_project; then
  projects=("")
else
  read -r -a projects <<<"${browsers_env//,/ }"
fi

worker_pid=""
state_dir=""
worker_log=""

cleanup_current() {
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill "$worker_pid" 2>/dev/null || true
    wait "$worker_pid" 2>/dev/null || true
  fi
  worker_pid=""
  if [[ -n "$state_dir" ]]; then
    if [[ "${E2E_KEEP_STATE:-0}" == "1" ]]; then
      echo "E2E state kept at $state_dir" >&2
    else
      rm -rf "$state_dir"
    fi
  fi
  state_dir=""
}

trap cleanup_current EXIT INT TERM

index=0
for project in "${projects[@]}"; do
  test_port=$((base_port + index))
  index=$((index + 1))
  state_dir="$(mktemp -d "${TMPDIR:-/tmp}/minshop-e2e.XXXXXX")"
  worker_log="$state_dir/worker.log"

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

  status=0
  if [[ -n "$project" ]]; then
    E2E_BASE_URL="http://127.0.0.1:$test_port" npx playwright test --project="$project" "${args[@]}" || status=$?
  else
    E2E_BASE_URL="http://127.0.0.1:$test_port" npx playwright test "${args[@]}" || status=$?
  fi

  if [[ "$status" -ne 0 ]]; then
    echo "--- worker log ($project) ---" >&2
    sed -n '1,200p' "$worker_log" >&2
    exit "$status"
  fi
  cleanup_current
done
