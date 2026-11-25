#!/usr/bin/env bash
# Run the Playwright e2e suite (e2e/) against the dev stack: real Perspective sessions on
# the sample project, signed in as the demo users, and the gateway config page.
#
# Usage:
#   ops/e2e.sh              Rebuild + redeploy into the running gateway, then run the suite.
#   ops/e2e.sh --fresh      Recreate the whole stack unattended (ops/setup.sh), then run it.
#                           What CI runs; also the fix for an expired trial.
#   ops/e2e.sh --no-deploy  Test whatever the gateway serves now.
# Extra arguments go to `playwright test`, such as: ops/e2e.sh --no-deploy tests/sharing.spec.ts

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

MODE="deploy"
case "${1:-}" in
  --fresh)     MODE="fresh";  shift ;;
  --no-deploy) MODE="none";   shift ;;
esac

require_docker
case "${MODE}" in
  fresh)  "${OPS_DIR}/setup.sh"; sleep 10 ;;
  deploy) "${OPS_DIR}/deploy.sh"; wait_for_demo 30 || true ;;
  none)   wait_for_gateway 12 ;;
esac

bundle_ok=""
for _ in $(seq 1 24); do
  if curl -fsS -o /dev/null "${GATEWAY_URL}/res/powerchart-ultra/PowerChartUltra.js" 2>/dev/null; then
    bundle_ok=1
    break
  fi
  sleep 5
done
if [[ -z "${bundle_ok}" ]]; then
  err "Gateway is up but not serving the module bundle. Is the module installed and accepted?"
  exit 1
fi

cd "${PROJECT_ROOT}/e2e"
if [[ ! -d node_modules ]]; then
  info "Installing e2e dependencies (first run)..."
  npm ci
fi
info "Running the Playwright suite against ${GATEWAY_URL} ..."
E2E_BASE_URL="${GATEWAY_URL}" npx playwright test "$@"
