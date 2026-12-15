#!/usr/bin/env bash
# Shared helpers for the ops/ scripts. Sourced by the other scripts; not run directly.

set -euo pipefail

# Resolve key paths relative to this file, so scripts work from any directory.
OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${OPS_DIR}/.." && pwd)"

# Local self-signed signing material for development (gitignored). On a fresh
# gateway the certificate is accepted either once in the commissioning wizard
# (setup.sh) or unattended by seeding data/modules.json (accept_staged_module,
# used by e2e.sh --fresh / CI). These are throwaway dev creds.
SIGNING_DIR="${OPS_DIR}/signing"
KEYSTORE_FILE="${SIGNING_DIR}/dev-keystore.p12"
CERT_FILE="${SIGNING_DIR}/dev-cert.pem"
CERT_ALIAS="pcu-dev"
SIGNING_PASS="devpassword"
SIGNING_DNAME="CN=Mustry Solutions (Dev), O=Mustry Solutions, C=BE"

# Must match MODULE_ID in common/.../PowerChartUltraModule.java.
MODULE_ID="com.mustrysolutions.powerchartultra"


# Use Java 17 for Gradle (matches the module's toolchain): the macOS Temurin install,
# or a JDK unpacked under ~/.local/jdks, unless JAVA_HOME is already set.
if [[ -z "${JAVA_HOME:-}" ]]; then
  for candidate in /Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home "${HOME}"/.local/jdks/jdk-17*; do
    if [[ -x "${candidate}/bin/java" ]]; then
      export JAVA_HOME="${candidate}"
      export PATH="${JAVA_HOME}/bin:${PATH}"
      break
    fi
  done
fi
# A build for another Ignition line (ops/ignition-2027.env) only needs its JDK installed: Gradle
# finds it as the toolchain while it runs on Java 17 (a macOS install on its own, one under
# ~/.local/jdks through these paths).
TOOLCHAIN_ARGS=()
jdks="$(find "${HOME}/.local/jdks" -mindepth 1 -maxdepth 1 -name 'jdk-*' -type d 2>/dev/null | paste -sd, - || true)"
[[ -z "${jdks}" ]] || TOOLCHAIN_ARGS=(-Porg.gradle.java.installations.paths="${jdks}")
unset jdks

# Settings already in the environment win over .env and .env.local, as they do for docker
# compose: one checkout can then run a stack per Ignition release side by side, such as
#   PCU_STACK=pcu830 COMPOSE_PROJECT_NAME=pcu830 IGNITION_VERSION=8.3.0 \
#     GATEWAY_HTTP_PORT=9830 DB_PORT=5830 ops/setup.sh
# (COMPOSE_PROJECT_NAME gives that stack its own volumes.)
PCU_ENV_SET="$(export -p | grep -E '^(declare -x|export) (PCU_STACK|GATEWAY_HTTP_PORT|DB_PORT|IGNITION_VERSION|COMPOSE_PROJECT_NAME|GATEWAY_MODULES_DIR)=' || true)"

# Read host port overrides from .env (if present) so the printed URL matches compose.
if [[ -f "${PROJECT_ROOT}/.env" ]]; then
  # shellcheck disable=SC1091
  set -a; source "${PROJECT_ROOT}/.env"; set +a
fi
# A second checkout's own stack: PCU_STACK, GATEWAY_HTTP_PORT and DB_PORT in .env.local (not
# tracked), read after .env, here and by docker compose.
if [[ -f "${PROJECT_ROOT}/.env.local" ]]; then
  # shellcheck disable=SC1091
  set -a; source "${PROJECT_ROOT}/.env.local"; set +a
fi
eval "${PCU_ENV_SET}"
GATEWAY_HTTP_PORT="${GATEWAY_HTTP_PORT:-9188}"
# The folder the gateway loads modules from (docker-compose.yml): a stack for another Ignition line
# has its own, so a build for one line never replaces the other's module. GATEWAY_MODULES_DIR is
# relative to the repository root, as docker-compose.yml mounts it from there.
if [[ "${GATEWAY_MODULES_DIR:-}" == /* ]]; then
  echo "GATEWAY_MODULES_DIR must be relative to the repository root, such as ops/modules-2027 (got ${GATEWAY_MODULES_DIR})." >&2
  exit 1
fi
MODULES_DIR="${PROJECT_ROOT}/${GATEWAY_MODULES_DIR:-ops/modules}"
MODULES_REL="${MODULES_DIR#"${PROJECT_ROOT}/"}"
# Exists before anything can bring the gateway up: Docker would create a missing bind-mount source
# as root, and a build could not stage a module into it.
mkdir -p "${MODULES_DIR}"
# (Named after PCU_STACK, so a second checkout can run its own stack from its .env.local.)
CONTAINER_NAME="${PCU_STACK:-pcu}-ignition"
GATEWAY_URL="http://localhost:${GATEWAY_HTTP_PORT}"
ADMIN_USER="admin"
ADMIN_PASS="password"

# docker compose invocation, always pointed at this project's compose file.
COMPOSE=(docker compose -f "${PROJECT_ROOT}/docker-compose.yml")
if [[ -f "${PROJECT_ROOT}/.env.local" ]]; then
  COMPOSE+=(--env-file "${PROJECT_ROOT}/.env" --env-file "${PROJECT_ROOT}/.env.local")
fi

# --- pretty logging -------------------------------------------------------
if [[ -t 1 ]]; then
  C_BLUE=$'\033[34m'; C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'; C_RESET=$'\033[0m'
else
  C_BLUE=""; C_GREEN=""; C_YELLOW=""; C_RED=""; C_RESET=""
fi
info()  { echo "${C_BLUE}==>${C_RESET} $*"; }
ok()    { echo "${C_GREEN}✓${C_RESET} $*"; }
warn()  { echo "${C_YELLOW}!${C_RESET} $*"; }
err()   { echo "${C_RED}✗${C_RESET} $*" >&2; }

# --- guards ---------------------------------------------------------------
require_docker() {
  if ! docker info >/dev/null 2>&1; then
    err "Docker does not appear to be running. Start Docker Desktop and try again."
    exit 1
  fi
}

# --- signing --------------------------------------------------------------
# Generate a local self-signed keystore + exported certificate the first time,
# so the module can be signed for the dev gateway. Throwaway dev credentials.
ensure_dev_keystore() {
  if [[ -f "${KEYSTORE_FILE}" && -f "${CERT_FILE}" ]]; then
    return 0
  fi
  local keytool="${JAVA_HOME:-}/bin/keytool"
  [[ -x "${keytool}" ]] || keytool="keytool"
  info "Generating a self-signed dev signing keystore (first time only)..."
  mkdir -p "${SIGNING_DIR}"
  "${keytool}" -genkeypair \
    -alias "${CERT_ALIAS}" \
    -keyalg RSA -keysize 2048 \
    -validity 3650 \
    -dname "${SIGNING_DNAME}" \
    -keystore "${KEYSTORE_FILE}" -storetype PKCS12 \
    -storepass "${SIGNING_PASS}"
  "${keytool}" -exportcert \
    -alias "${CERT_ALIAS}" \
    -keystore "${KEYSTORE_FILE}" -storetype PKCS12 \
    -storepass "${SIGNING_PASS}" \
    -rfc -file "${CERT_FILE}"
  ok "Created dev keystore at ops/signing/ (gitignored)."
}

# --- build & stage --------------------------------------------------------
# Build the module (signed with the local dev cert) and copy the freshly built
# .modl into the modules folder (ops/modules) so the gateway can pick it up.
# CI asks for assemble and runs check in parallel on a separate runner.
build_and_stage_module() {
  if [[ $# -eq 0 ]]; then set -- build; fi
  ensure_dev_keystore
  info "Building and signing the module with Gradle (first build downloads dependencies)..."
  # `clean` so the signed .modl is produced fresh and never confused with a stale
  # unsigned artifact. This module is small, so a clean build is quick.
  # (The `+` form keeps an empty array safe under `set -u` on macOS bash 3.2.)
  ( cd "${PROJECT_ROOT}" && ./gradlew clean "$@" --console plain ${TOOLCHAIN_ARGS[@]+"${TOOLCHAIN_ARGS[@]}"} \
      -Dorg.gradle.java.installations.auto-download=false \
      -Pignition.signing.keystoreFile="${KEYSTORE_FILE}" \
      -Pignition.signing.keystorePassword="${SIGNING_PASS}" \
      -Pignition.signing.certFile="${CERT_FILE}" \
      -Pignition.signing.certAlias="${CERT_ALIAS}" \
      -Pignition.signing.certPassword="${SIGNING_PASS}" )

  # Select the SIGNED module, not the `.unsigned.modl` signing intermediate.
  local modl
  modl="$(find "${PROJECT_ROOT}/build" -maxdepth 1 -name '*.modl' ! -name '*.unsigned.modl' | head -1)"
  if [[ -z "${modl}" ]]; then
    err "No signed .modl found under build/ after the build. Aborting."
    exit 1
  fi

  mkdir -p "${MODULES_DIR}"
  # Clear old copies so only the current build is staged (the TimescaleDB historian stays).
  rm -f "${MODULES_DIR}"/PowerChart*.modl 2>/dev/null || true
  cp "${modl}" "${MODULES_DIR}/"
  ok "Staged $(basename "${modl}") -> ${MODULES_REL}/"
}

# --- the Mustry TimescaleDB historian (second demo historian) ------------------------
# Stages the historian's unsigned .modl from its own checkout (TSDB_MODULE_DIR, default
# ../timescaledb-historian-module), building it once if it has no build yet. Without the
# checkout the stack runs with the Core historian only and the Timescale demo stays empty.
TSDB_MODULE_DIR="${TSDB_MODULE_DIR:-${PROJECT_ROOT}/../timescaledb-historian-module}"

stage_tsdb_module() {
  local modl
  rm -f "${MODULES_DIR}"/TimescaleDB*.modl 2>/dev/null || true
  # A ready unsigned .modl of the historian (TSDB_MODL), such as its build for Ignition 2027, is
  # staged as it is, over PCU_TIMESCALE=off (ops/ignition-2027.env's default) and the checkout.
  if [[ -n "${TSDB_MODL:-}" ]]; then
    check_tsdb_modl "${TSDB_MODL}" || exit 1
    cp "${TSDB_MODL}" "${MODULES_DIR}/TimescaleDB-Historian.modl"
    ok "Staged the TimescaleDB historian (TSDB_MODL=${TSDB_MODL}) -> ${MODULES_REL}/"
    return 0
  fi
  # (ops/ignition-2027.env: the historian's 8.3 build, which 2027 refuses, is not staged there.)
  if [[ "${PCU_TIMESCALE:-}" == "off" ]]; then
    warn "PCU_TIMESCALE=off: the TimescaleDB historian is not staged and the Timescale demo is skipped."
    return 0
  fi
  if [[ ! -d "${TSDB_MODULE_DIR}" ]]; then
    warn "No TimescaleDB historian checkout at ${TSDB_MODULE_DIR}: the Timescale demo is skipped."
    return 0
  fi
  # (No build/ folder yet is no error: under pipefail a failing find would end the script.)
  modl="$(find "${TSDB_MODULE_DIR}/build" -maxdepth 1 -name '*.unsigned.modl' 2>/dev/null | head -1 || true)"
  if [[ -z "${modl}" || -n "${TSDB_REBUILD:-}" ]]; then
    info "Building the TimescaleDB historian (unsigned, without its tests)..."
    ( cd "${TSDB_MODULE_DIR}" && ./gradlew build -x test -PskipSigning=true --console plain \
        -Dorg.gradle.java.installations.auto-download=false ) || { warn "Its build failed: the Timescale demo is skipped."; return 0; }
    modl="$(find "${TSDB_MODULE_DIR}/build" -maxdepth 1 -name '*.unsigned.modl' | head -1)"
  fi
  mkdir -p "${MODULES_DIR}"
  cp "${modl}" "${MODULES_DIR}/TimescaleDB-Historian.modl"
  ok "Staged the TimescaleDB historian ($(basename "${modl}")) -> ${MODULES_REL}/"
}

# Refuses a TSDB_MODL the stack cannot load: a missing file, one that is not the historian, a signed
# one (accept_staged_module accepts only the dev certificate) or one built for another Ignition line
# than the gateway's (IGNITION_VERSION, 8.3.6 unless set: its first field, 8 or the year).
check_tsdb_modl() {
  [[ -f "$1" ]] || { err "TSDB_MODL=$1: no such file."; return 1; }
  python3 - "$1" "${IGNITION_VERSION:-8.3.6}" <<'PY' || return 1
import re, sys, zipfile
path, gateway = sys.argv[1], sys.argv[2]
def fail(text):
    print(f"✗ TSDB_MODL={path}: {text}", file=sys.stderr)
    sys.exit(1)
try:
    with zipfile.ZipFile(path) as z:
        xml = z.read("module.xml").decode()
        signed = any(n.lower() == "signatures.properties" for n in z.namelist())
except (zipfile.BadZipFile, KeyError) as e:
    fail(f"not an Ignition module ({e}).")
module_id = re.search(r"<id>\s*([^<\s]+)\s*</id>", xml)
if not module_id or module_id.group(1) != "com.mustrysolutions.timescaledb":
    fail("not the Mustry TimescaleDB historian (module id com.mustrysolutions.timescaledb).")
if signed:
    fail("a signed build; give its unsigned build (*.unsigned.modl), which this stack accepts.")
required = re.search(r"<requiredIgnitionVersion>\s*([^<\s]+)\s*</requiredIgnitionVersion>", xml)
if required and re.match(r"\d", gateway) and required.group(1).split(".")[0] != gateway.split(".")[0]:
    fail(f"built for Ignition {required.group(1)}, which a {gateway} gateway refuses.")
PY
}

# --- wait for gateway -----------------------------------------------------
# Poll the gateway's StatusPing endpoint until it reports RUNNING (or time out).
wait_for_gateway() {
  local tries="${1:-60}"
  info "Waiting for the gateway to come up at ${GATEWAY_URL} ..."
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS "${GATEWAY_URL}/StatusPing" 2>/dev/null | grep -q '"state"'; then
      ok "Gateway is responding."
      return 0
    fi
    sleep 5
  done
  warn "Gateway did not report ready after $((tries * 5))s. Check 'ops/logs.sh'."
  return 1
}

# Stricter: wait until the gateway is RUNNING with no COMMISSIONING/FAULTED
# detail, i.e. fully commissioned and serving.
wait_for_commissioned() {
  local tries="${1:-60}"
  info "Waiting for the gateway to be commissioned and RUNNING ..."
  for ((i = 1; i <= tries; i++)); do
    if [[ "$(curl -fsS "${GATEWAY_URL}/StatusPing" 2>/dev/null)" == '{"state":"RUNNING"}' ]]; then
      ok "Gateway is commissioned and running."
      return 0
    fi
    sleep 5
  done
  err "Gateway did not reach a clean RUNNING state after $((tries * 5))s. Check 'ops/logs.sh'."
  return 1
}

# Wait until the gateway has written its module registry (data/modules.json
# with the built-ins' cert fingerprints). On a fresh volume this happens while
# the gateway parks in COMMISSIONING over the staged-but-unaccepted module : 
# it's the point where accept_staged_module can safely merge.
wait_for_modules_registry() {
  local tries="${1:-60}"
  info "Waiting for the gateway to write its module registry ..."
  for ((i = 1; i <= tries; i++)); do
    if docker exec "${CONTAINER_NAME}" \
         grep -q certFingerprint /usr/local/bin/ignition/data/modules.json 2>/dev/null; then
      ok "Module registry present."
      return 0
    fi
    sleep 5
  done
  err "Gateway never wrote data/modules.json after $((tries * 5))s. Check 'ops/logs.sh'."
  return 1
}

# --- unattended module acceptance ------------------------------------------
# Pre-accept the staged module's signing certificate on an already-commissioned
# gateway, with no browser wizard. Ignition 8.3 records third-party acceptance
# in data/modules.json as {filename, onStartup, certFingerprint(sha1 of the
# signing cert)}; the gateway treats that file as authoritative, so we merge our
# entry into the gateway-written file (never replace it: it also carries every
# built-in module). Requires python3 (same dependency as ops/schema-guard.sh).
accept_staged_module() {
  local fingerprint tmp
  [[ -n "$(find "${MODULES_DIR}" -maxdepth 1 -name '*.modl' | head -1)" ]] || { err "No staged .modl in ${MODULES_REL}."; return 1; }
  fingerprint="$(openssl x509 -in "${CERT_FILE}" -noout -fingerprint -sha1 \
                   | cut -d= -f2 | tr -d ':' | tr '[:upper:]' '[:lower:]')"
  [[ -n "${fingerprint}" ]] || { err "Could not fingerprint ${CERT_FILE}."; return 1; }

  # Each staged module ships an EULA (license.html inside the .modl); acceptance persists
  # as the CRC32 of that file (matches the platform's ModuleUtil.calculateLicenseCrc: trick
  # ported back from the observability module's ops). Without it every fresh boot parks in
  # commissioning. The dev-signed PowerChart Ultra also gets its certificate accepted; the
  # TimescaleDB historian is unsigned (the dev gateway allows unsigned modules).
  info "Pre-accepting the staged modules (dev certificate ${fingerprint}) and their licences..."
  "${COMPOSE[@]}" stop gateway
  tmp="$(mktemp -d)"
  docker cp "${CONTAINER_NAME}:/usr/local/bin/ignition/data/modules.json" "${tmp}/modules.json"
  FINGERPRINT="${fingerprint}" python3 - "${tmp}/modules.json" "${MODULES_DIR}" <<'PY'
import json, os, re, sys, zipfile, zlib
path, staged = sys.argv[1], sys.argv[2]
with open(path) as f:
    modules = json.load(f)
for name in sorted(os.listdir(staged)):
    if not name.endswith(".modl"):
        continue
    with zipfile.ZipFile(os.path.join(staged, name)) as z:
        module_id = re.search(r"<id>\s*([^<\s]+)\s*</id>", z.read("module.xml").decode()).group(1)
        signed = any(n.lower() == "signatures.properties" for n in z.namelist())
        entry = {"filename": f"/external-modules/{name}", "onStartup": "enabled"}
        if "license.html" in z.namelist():
            entry["licenseAgreementHash"] = zlib.crc32(z.read("license.html"))
        if signed:
            entry["certFingerprint"] = os.environ["FINGERPRINT"]
    modules[module_id] = entry
    print(f"  {module_id}: {name}{' (signed)' if signed else ' (unsigned)'}")
with open(path, "w") as f:
    json.dump(modules, f, indent=2)
PY
  docker cp "${tmp}/modules.json" "${CONTAINER_NAME}:/usr/local/bin/ignition/data/modules.json"
  rm -rf "${tmp}"
  # docker cp writes the file as root; the gateway must be able to rewrite its
  # own registry (it spams AccessDeniedException otherwise). Chown via a helper
  # container against the same volume: the gateway itself is stopped here.
  "${COMPOSE[@]}" run --rm -u root --entrypoint sh gateway \
      -c 'chown ignition:ignition /usr/local/bin/ignition/data/modules.json'
  "${COMPOSE[@]}" start gateway
  ok "Module acceptance seeded; gateway restarting."
}

# --- dev config resources ----------------------------------------------------
# Whether the gateway has the file secret provider (8.3.6 has it; 8.3.0 to 8.3.4 do not).
gateway_has_file_secrets() {
  docker exec "${CONTAINER_NAME}" sh -c \
    'grep -qa FileSecretProvider /usr/local/bin/ignition/lib/core/gateway/gateway-*.jar'
}

# The e2e suite's Playwright, which ops/encrypt-secret.cjs signs in with.
ensure_e2e_deps() {
  if [[ ! -d "${PROJECT_ROOT}/e2e/node_modules/@playwright/test" ]]; then
    ( cd "${PROJECT_ROOT}/e2e" && npm ci )
  fi
  ( cd "${PROJECT_ROOT}/e2e" && npx playwright install chromium >/dev/null )
}

# Copy ops/config/core (file secret provider, the Postgres connection, the alarm
# journal and the PowerChart Ultra configurations) into the gateway's core config
# collection, then restart. Only possible once the gateway is commissioned: before
# that the folder does not exist.
seed_config_resources() {
  local core=/usr/local/bin/ignition/data/config/resources/core
  if [[ "$(tail -c1 "${OPS_DIR}/db/db-password" | od -An -c | tr -d ' ')" == '\n' ]]; then
    err "ops/db/db-password ends with a newline, which becomes part of the password. Remove it."
    return 1
  fi
  local seed="${OPS_DIR}/config/core" tmp=""
  # Without a file secret provider (8.3.0 to 8.3.4 at least) the password goes into the resources as an
  # embedded secret instead, encrypted by this gateway (ops/encrypt-secret.cjs), and the provider
  # that gateway cannot read is left out.
  if ! gateway_has_file_secrets; then
    info "No file secret provider on this gateway: embedding the dev database password, encrypted by the gateway..."
    ensure_e2e_deps
    tmp="$(mktemp -d)"
    cp -R "${seed}/." "${tmp}/"
    rm -rf "${tmp}/ignition/secret-provider"
    NODE_PATH="${PROJECT_ROOT}/e2e/node_modules" node "${OPS_DIR}/encrypt-secret.cjs" "${GATEWAY_URL}" \
        "${OPS_DIR}/db/db-password" > "${tmp}/.secret.json"
    python3 - "${tmp}" <<'PY2'
import json, os, sys
root = sys.argv[1]
with open(os.path.join(root, ".secret.json")) as f:
    embedded = {"type": "Embedded", "data": json.load(f)}
os.remove(os.path.join(root, ".secret.json"))
def swap(node):
    if isinstance(node, dict):
        if node.get("type") == "Referenced" and node.get("data", {}).get("providerName") == "dev-files":
            return embedded
        return {k: swap(v) for k, v in node.items()}
    if isinstance(node, list):
        return [swap(v) for v in node]
    return node
for folder, _, files in os.walk(root):
    if "config.json" in files:
        path = os.path.join(folder, "config.json")
        with open(path) as f:
            config = json.load(f)
        swapped = swap(config)
        if swapped != config:
            with open(path, "w") as f:
                json.dump(swapped, f, indent=2)
            print("  embedded secret in " + os.path.relpath(path, root))
PY2
    seed="${tmp}"
  fi
  info "Seeding dev config (database connection, alarm journal, PowerChart Ultra configurations)..."
  "${COMPOSE[@]}" stop gateway
  docker cp "${seed}/." "${CONTAINER_NAME}:${core}/"
  [[ -z "${tmp}" ]] || rm -rf "${tmp}"
  "${COMPOSE[@]}" run --rm -u root --entrypoint sh gateway \
      -c "chown -R ignition:ignition ${core}"
  "${COMPOSE[@]}" start gateway
  ok "Dev config seeded; gateway restarting."
}

# Wait until the sample project's setup script reports the demo users, tags and history
# are in place (it writes the memory tag [default]PowerChartDemo/_SetupDone). With the
# TimescaleDB historian staged, also its demo tags and history, which the script writes after.
wait_for_demo() {
  local tries="${1:-60}" ready="PowerChart demo ready"
  if [[ -f "${MODULES_DIR}/TimescaleDB-Historian.modl" ]]; then
    ready="PowerChart Timescale demo ready"
  fi
  info "Waiting for the sample project to create demo users, tags and history ..."
  for ((i = 1; i <= tries; i++)); do
    if docker logs "${CONTAINER_NAME}" 2>&1 | grep -q "${ready}"; then
      ok "Demo data ready."
      return 0
    fi
    sleep 5
  done
  warn "The demo setup did not report '${ready}' after $((tries * 5))s. Check 'ops/logs.sh'."
  return 1
}
