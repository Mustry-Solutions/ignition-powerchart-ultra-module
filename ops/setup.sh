#!/usr/bin/env bash
# Build the module and bring up a fresh dev stack with it installed, fully unattended:
# headless commissioning, dev certificate and EULA pre-accepted, dev config seeded
# (Postgres connection, alarm journal, PowerChart Ultra configurations), demo users,
# tags and history from the sample project. Also the fix for an expired trial.
#
# Usage: ops/setup.sh

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

require_docker
if [[ -n "${PCU_TEST_MODULE_DIR:-}" ]]; then
  # CI downloads only the dev-signed module and its public certificate. Never fall
  # back to building a different module if the artifact is incomplete.
  CERT_FILE="${PCU_TEST_MODULE_DIR}/dev-cert.pem"
  openssl x509 -in "${CERT_FILE}" -noout
  rm -f "${MODULES_DIR}"/PowerChart*.modl
  cp "${PCU_TEST_MODULE_DIR}/PowerChart-Ultra.modl" "${MODULES_DIR}/"
else
  build_and_stage_module
fi
stage_tsdb_module
info "Recreating the stack from fresh volumes (unattended)..."
"${COMPOSE[@]}" down -v --remove-orphans
"${COMPOSE[@]}" up -d
# First boot parks in COMMISSIONING over the unaccepted module: wait for the module
# registry, seed the acceptance, restart; then seed the config resources.
wait_for_gateway 60
wait_for_modules_registry 60
accept_staged_module
wait_for_commissioned 60
# The re-login test needs a project that requires authentication and has only a landing page.
# Reuse the sample's Trends view and identity provider without running its demo scripts twice.
docker exec -i -u ignition "${CONTAINER_NAME}" sh -e <<'SH'
cd /usr/local/bin/ignition/data/projects
ps=com.inductiveautomation.perspective
mkdir -p standalone/ignition standalone/$ps/views standalone/$ps/session-permissions
echo '{"title":"Standalone chart","enabled":true,"inheritable":false,"parent":""}' > standalone/project.json
cp -R powerchart/ignition/global-props powerchart/ignition/script-python standalone/ignition/
cp -R powerchart/$ps/views/Trends standalone/$ps/views/
cp -R powerchart/$ps/general-properties powerchart/$ps/page-config standalone/$ps/
cd standalone/$ps
echo '{"pages":{"/":{"title":"Trends","viewPath":"Trends"}},"sharedDocks":{}}' > page-config/config.json
cp general-properties/resource.json session-permissions/
echo '{"type":"AllOf","securityLevels":[{"name":"Authenticated","children":[]}]}' > session-permissions/data.bin
SH
seed_config_resources
wait_for_commissioned 60
wait_for_demo 60 || true
echo
ok "Gateway ready at ${GATEWAY_URL} (admin / password)."
echo "   Sample project:  ${GATEWAY_URL}/data/perspective/client/powerchart/trends"
echo "   Timescale demo:  ${GATEWAY_URL}/data/perspective/client/powerchart/timescale"
echo "   Gateway page:    ${GATEWAY_URL}/app/services/powerchart-ultra"
echo "   Demo users:      alice, bob, carol (password Trend-Demo-2026)"
echo "   Redeploy:        ops/deploy.sh      Logs: ops/logs.sh      Stop: ops/teardown.sh"
