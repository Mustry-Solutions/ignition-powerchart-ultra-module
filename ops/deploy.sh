#!/usr/bin/env bash
# Rebuild the module and reload it into the running gateway. Sample project edits are
# read at gateway start, so this also picks those up. For a clean slate: ops/setup.sh.
#
# Usage: ops/deploy.sh

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_docker
if ! "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -q '^gateway$'; then
  warn "Gateway isn't running. Running setup.sh instead."
  exec "${OPS_DIR}/setup.sh"
fi
build_and_stage_module
info "Restarting the gateway to load the new build..."
# A changed compose file (such as its environment) needs a new container; data stays
# in the volumes. Otherwise a restart is enough.
if [ -n "$("${COMPOSE[@]}" up -d --no-deps --no-start --dry-run gateway 2>&1 | grep -i 'recreate')" ]; then
  "${COMPOSE[@]}" up -d --no-deps gateway
else
  "${COMPOSE[@]}" restart gateway
fi
wait_for_commissioned 60
ok "Redeployed: ${GATEWAY_URL}/data/perspective/client/powerchart/trends"
