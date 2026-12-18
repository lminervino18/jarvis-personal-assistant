#!/usr/bin/env bash
# Usage: infra/scripts/push-images.sh <commit>    build every image the server runs and push it as <registry>/<name>:<commit>
set -euo pipefail

commit=${1:?usage: push-images.sh <commit>}
registry=${JARVIS_REGISTRY:-ghcr.io/lminervino18}
registry=${registry,,}

docker buildx create --use --driver docker-container >/dev/null

# Each image keeps its layers in the registry, so an unchanged layer keeps its digest and the server
# downloads only what changed.
push() {
  local attempt wait
  for attempt in 1 2 3; do
    if build_image "$@"; then
      return 0
    fi
    if [ "$attempt" -eq 3 ]; then
      return 1
    fi
    wait=$((attempt * 10))
    echo "Retrying build and push for $1 in ${wait}s" >&2
    sleep "$wait"
  done
}

build_image() {
  local name=$1 context=$2 target=${3:-}
  docker buildx build ${target:+--target "$target"} \
    --cache-from "type=registry,ref=$registry/jarvis-cache:$name" \
    --cache-to "type=registry,ref=$registry/jarvis-cache:$name,mode=max" \
    --provenance=false \
    --label "org.opencontainers.image.revision=$commit" \
    --tag "$registry/$name:$commit" --push "$context"
}

push jarvis . runtime
push jarvis-video . video
push jarvis-agent-runner . agent-runner
push jarvis-warp . warp
push jarvis-backup infra/backup
