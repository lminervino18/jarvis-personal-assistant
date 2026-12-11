#!/usr/bin/env bash
# Usage: infra/scripts/prune-registry.sh <owner>    keep the newest images of each package and only the current build cache
set -euo pipefail

owner=${1:?usage: prune-registry.sh <owner>}
owner=${owner,,}
keep=${JARVIS_REGISTRY_KEEP:-20}

# Version ids of a package that match a jq condition, newest first.
versions() {
  local listed
  listed=$(gh api --paginate "/users/$owner/packages/container/$1/versions?per_page=100" --jq ".[] | select($2) | [.created_at, .id] | @tsv") || return 1
  if [ -n "$listed" ]; then printf '%s\n' "$listed" | sort -r | cut -f2; fi
}

# Deletes the given version ids of a package and reports how many.
remove() {
  local name=$1 count=0 id
  while read -r id; do
    gh api --method DELETE "/users/$owner/packages/container/$name/versions/$id" >/dev/null
    count=$((count + 1))
  done
  printf 'prune: %s, %s removed\n' "$name" "$count"
}

for name in jarvis jarvis-video jarvis-agent-runner jarvis-warp jarvis-backup; do
  ids=$(versions "$name" true) || { printf 'prune: could not list %s\n' "$name" >&2; continue; }
  printf '%s\n' "$ids" | tail -n +"$((keep + 1))" | grep . | remove "$name" || true
done
ids=$(versions jarvis-cache '.metadata.container.tags | length == 0') || { printf 'prune: could not list jarvis-cache\n' >&2; exit 0; }
printf '%s\n' "$ids" | grep . | remove jarvis-cache || true
