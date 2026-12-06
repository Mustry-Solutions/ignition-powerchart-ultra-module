#!/usr/bin/env bash
# Gate for every release (.github/workflows/release.yml): normal releases and beta builds share one
# rising sequence of version numbers (a beta build is stamped plain X.Y.Z, RELEASING.md), so the
# version must be higher than every published release's, normal or beta. Two different builds
# never carry the same number.
#
# Usage: ops/check-release-version.sh <x.y.z> <publish: true|false>
# A dry run only warns. Needs GH_TOKEN and GITHUB_REPOSITORY. Fails closed: a gh error ends the
# script (set -e) even on a dry run.
set -euo pipefail

version="$1"
publish="$2"

# Published releases only: a tag a gate refused never became a build anyone has.
highest="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/releases" --jq '.[] | select(.draft | not) | .tag_name' \
  | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)(-ignition.*)?$/\1/p' \
  | sort -V | tail -n 1)"
if [[ -n "${highest}" ]]; then
  if [[ "${version}" == "${highest}" \
        || "$(printf '%s\n%s\n' "${version}" "${highest}" | sort -V | tail -n 1)" != "${version}" ]]; then
    msg="Version ${version} is not higher than the latest published release, normal or beta (${highest}). Use the next patch after it (RELEASING.md)."
    if [[ "${publish}" == "true" ]]; then echo "::error::${msg}"; exit 1; fi
    echo "::warning::${msg} A real tag would stop here."
    exit 0
  fi
fi
echo "Version ${version} is above every published release (${highest:-none yet})."
