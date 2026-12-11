#!/usr/bin/env bash
# Usage: infra/scripts/prune-registry.sh <owner>    keep the newest images of each package and only the current build cache
set -euo pipefail

owner=${1:?usage: prune-registry.sh <owner>}
owner=${owner,,}
keep=${JARVIS_REGISTRY_KEEP:-20}

# Version ids of a package, newest first; nothing when the package does not exist yet.
versions() {
  gh api --paginate "/users/$owner/packages/container/$1/versions?per_page=100" --jq ".[] | select($2) | [.created_at, .id] | @tsv" 2>/dev/null | sort -r | cut -f2 || true
}

remove() {
  gh api --method DELETE "/users/$owner/packages/container/$1/versions/$2" >/dev/null
}

for name in jarvis jarvis-video jarvis-agent-runner jarvis-warp jarvis-backup; do
  versions "$name" true | tail -n +"$((keep + 1))" | while read -r id; do remove "$name" "$id"; done
done
versions jarvis-cache '.metadata.container.tags | length == 0' | while read -r id; do remove jarvis-cache "$id"; done
