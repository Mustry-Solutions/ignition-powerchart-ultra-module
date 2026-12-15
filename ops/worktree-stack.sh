#!/usr/bin/env bash
# Give a git worktree its own dev stack beside the main checkout's, and remove it again.
#
# docker-compose.yml names its containers after PCU_STACK and publishes fixed host ports, so a
# worktree that ran ops/setup.sh with the tracked .env would take over the main checkout's stack.
# `prepare` writes the worktree's .env.local (read after .env by ops/lib.sh and docker compose):
# a stack name and compose project of its own, free host ports, and the TimescaleDB historian
# checkout beside the main checkout (a worktree has no ../timescaledb-historian-module).
# T3 Code runs `prepare` when it creates a worktree for a thread (t3.json).
#
# Usage:
#   ops/worktree-stack.sh prepare   # write .env.local, unless it already names a stack
#   ops/worktree-stack.sh remove    # take this worktree's stack down with its volumes
#
# Both do nothing in the main checkout, and `remove` never touches the main stack (`pcu`).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"

if [[ "$(git rev-parse --path-format=absolute --git-dir)" == "$(git rev-parse --path-format=absolute --git-common-dir)" ]]; then
  echo "Not a linked worktree: the main checkout keeps the default stack. Nothing to do."
  exit 0
fi

local_value() {
  [[ -f .env.local ]] || return 0
  sed -n "s/^[[:space:]]*$1=//p" .env.local | tail -1
}

# A port is taken when something listens on it or another worktree's .env.local claims it (that
# stack may just be stopped).
port_taken() {
  local port="$1" wt
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    return 0
  fi
  while IFS= read -r wt; do
    [[ "${wt}" == "${ROOT}" ]] && continue
    grep -qE "^[[:space:]]*[A-Z_]*PORT=${port}[[:space:]]*$" "${wt}/.env.local" 2>/dev/null && return 0
  done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
  return 1
}

prepare() {
  local stack main hash slot gateway db tsdb locked
  stack="$(local_value PCU_STACK)"
  if [[ -n "${stack}" && "${stack}" != "pcu" ]]; then
    echo "Keeping .env.local (stack ${stack}, gateway http://localhost:$(local_value GATEWAY_HTTP_PORT))."
    return 0
  fi

  # The path hash keeps a new worktree off the volumes a removed one may have left behind.
  hash="$(printf '%s' "${ROOT}" | git hash-object --stdin | cut -c1-8)"
  stack="pcu-${hash}"

  # Two worktrees created at once must not pick the same ports.
  LOCK="$(git rev-parse --path-format=absolute --git-common-dir)/worktree-stack.lock"
  locked=""
  for _ in $(seq 1 60); do
    if mkdir "${LOCK}" 2>/dev/null; then locked=1; break; fi
    sleep 0.5
  done
  [[ -n "${locked}" ]] || { echo "Timed out waiting for ${LOCK} (remove it if no other prepare runs)." >&2; exit 1; }
  trap 'rmdir "${LOCK}"' EXIT

  # Slot n: gateway 19188+n and PostgreSQL 15437+n, clear of every Mustry stack in AGENTS.md.
  for slot in $(seq 1 99); do
    gateway=$((19188 + slot))
    db=$((15437 + slot))
    port_taken "${gateway}" || port_taken "${db}" || break
    gateway=""
  done
  [[ -n "${gateway}" ]] || { echo "No free port slot between 19189 and 19287." >&2; exit 1; }

  main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
  tsdb="$(cd "${main}/.." && pwd)/timescaledb-historian-module"

  {
    echo "# This worktree's own dev stack (ops/worktree-stack.sh); the main checkout's is on 9188."
    echo "PCU_STACK=${stack}"
    echo "COMPOSE_PROJECT_NAME=${stack}"
    echo "GATEWAY_HTTP_PORT=${gateway}"
    echo "DB_PORT=${db}"
    if [[ -d "${tsdb}" ]]; then echo "TSDB_MODULE_DIR=${tsdb}"; fi
  } >> .env.local
  echo "Wrote .env.local: stack ${stack}, gateway http://localhost:${gateway}, PostgreSQL ${db}."
  echo "Start it with ops/setup.sh."
}

remove() {
  local stack project
  stack="$(local_value PCU_STACK)"
  project="$(local_value COMPOSE_PROJECT_NAME)"
  if [[ -z "${stack}" || "${stack}" == "pcu" || -z "${project}" || "${project}" == "pcu" ]]; then
    echo "No stack of this worktree's own in .env.local. Nothing to remove."
    return 0
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Docker is not running. Nothing to remove."
    return 0
  fi
  docker compose -f docker-compose.yml --env-file .env --env-file .env.local down --volumes --remove-orphans
  echo "Removed stack ${stack} and its volumes."
}

case "${1:-}" in
  prepare) prepare ;;
  remove) remove ;;
  *) echo "Usage: ops/worktree-stack.sh prepare|remove" >&2; exit 2 ;;
esac
