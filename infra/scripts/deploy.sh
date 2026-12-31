#!/usr/bin/env bash
# Usage: infra/scripts/deploy.sh <tag>    snapshot, pull (or build) the tag and start it
#        infra/scripts/deploy.sh rollback restart the previous tag (see docs/runbook.md for the database)
set -euo pipefail

dir=${JARVIS_DIR:-/opt/jarvis}
env_file=$dir/.env
cd "$dir"
touch "$env_file"

die() { printf 'deploy: %s\n' "$*" >&2; exit 1; }

read_var() { grep -E "^$1=" "$env_file" | tail -1 | cut -d= -f2- || true; }

write_var() {
  if grep -qE "^$1=" "$env_file"; then sed -i "s|^$1=.*|$1=$2|" "$env_file"; else echo "$1=$2" >> "$env_file"; fi
}

host_runner_installer=/usr/local/sbin/jarvis-agent-runner-install
workspace_caddy=/opt/workspace/attach-caddy.sh
build_cache_limit=${JARVIS_BUILD_CACHE_LIMIT:-10GB}
registry=${JARVIS_REGISTRY:-ghcr.io/lminervino18}
ci_images=(jarvis jarvis-video jarvis-agent-runner jarvis-warp jarvis-backup)

# A hash of the WhatsApp bridge code and library in an image; empty when they cannot be read.
bridge_fingerprint() {
  local content
  content=$(docker run --rm --entrypoint sh "$1" -c 'cat /app/dist/whatsapp-bridge.js /app/node_modules/baileys/package.json' 2>/dev/null) || return 0
  if [ -n "$content" ]; then printf '%s' "$content" | sha256sum | cut -d' ' -f1; fi
}

# The workspace (its own installation, see docs/deploy.md) shares this Caddy and starts it with one more
# site. When that fails Caddy starts with the sites of JARVIS alone, so a deploy never depends on it.
start_services() {
  local services=("$@")
  if [ ! -x "$workspace_caddy" ]; then
    docker compose up -d --wait "${services[@]}"
    return
  fi
  mapfile -t services < <(printf '%s\n' "${services[@]}" | grep -vx caddy)
  docker compose up -d --wait "${services[@]}"
  if ! "$workspace_caddy"; then
    printf 'deploy: could not add the workspace to Caddy; starting it without that site\n' >&2
    docker compose up -d --wait caddy
  fi
}

# Every reconnection is a new login for WhatsApp, and many in a day make it drop the session, so a
# deploy leaves the bridge running unless its code or library changed.
switch_tag() {
  local services=()
  write_var JARVIS_PREVIOUS_TAG "$(read_var JARVIS_TAG)"
  write_var JARVIS_TAG "$1"
  docker network inspect jarvis_apps >/dev/null 2>&1 || docker network create jarvis_apps >/dev/null
  mapfile -t services < <(docker compose config --services)
  local running before="" after=""
  running=$(docker inspect --format '{{.Config.Image}}' jarvis-whatsapp-bridge 2>/dev/null || true)
  if [ -n "$running" ] && docker ps --format '{{.Names}}' | grep -qx jarvis-whatsapp-bridge; then
    before=$(bridge_fingerprint "$running")
    after=$(bridge_fingerprint "jarvis:$1")
  fi
  if [ -n "$before" ] && [ "$before" = "$after" ]; then
    mapfile -t services < <(printf '%s\n' "${services[@]}" | grep -vx whatsapp-bridge)
    printf 'deploy: WhatsApp bridge unchanged, left running\n'
  fi
  start_services "${services[@]}"
  if [ -x "$host_runner_installer" ]; then sudo -n "$host_runner_installer" "$1"; fi
}

# "working" while any Construir session answers or works, read from work.db (sessions since work
# migration 011, the single build_state row before); empty when the server or the database is not there.
construir_status() {
  docker compose exec -T server node -e '
    const Database = require("better-sqlite3");
    const db = new Database(require("node:path").join(process.env.WORK_DIR ?? "/work", "work.db"), { readonly: true, fileMustExist: true });
    const sessions = db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get("table", "build_sessions");
    const busy = sessions
      ? db.prepare("SELECT 1 FROM build_sessions WHERE archived_at IS NULL AND status IN (?, ?) LIMIT 1").get("thinking", "working")
      : db.prepare("SELECT 1 FROM build_state WHERE id = 1 AND status = ?").get("working");
    process.stdout.write(busy ? "working" : "");
  ' 2>/dev/null || true
}

# Chat turns the running server still has open. Turns older than the server were cut by an earlier
# restart and never close, so they do not count. Empty when the server or the database is not there.
open_chat_turns() {
  local server started
  server=$(docker compose ps -q server 2>/dev/null) || return 0
  [ -n "$server" ] || return 0
  started=$(docker inspect --format '{{.State.StartedAt}}' "$server" 2>/dev/null) || return 0
  docker compose exec -T -e SERVER_STARTED="$started" server node -e '
    const Database = require("better-sqlite3");
    const db = new Database(require("node:path").join(process.env.DATA_DIR ?? "/data", "jarvis.db"), { readonly: true, fileMustExist: true });
    const since = new Date(process.env.SERVER_STARTED).toISOString();
    process.stdout.write(String(db.prepare("SELECT count(*) AS open FROM turns WHERE ended_at IS NULL AND started_at > ?").get(since).open));
  ' 2>/dev/null || true
}

# A deploy restarts the server, which would cut an answer JARVIS is still giving, and a cut chat turn
# is never answered. Waits for the chat to go quiet up to JARVIS_CHAT_WAIT_SECONDS, then deploys anyway.
wait_for_chat() {
  local limit=${JARVIS_CHAT_WAIT_SECONDS:-300} waited=0 open
  while open=$(open_chat_turns) && [ -n "$open" ] && [ "$open" != 0 ]; do
    if [ "$waited" -ge "$limit" ]; then
      printf 'deploy: the chat still has %s open turns after %s s; deploying anyway\n' "$open" "$waited" >&2
      return
    fi
    if [ "$waited" -eq 0 ]; then printf 'deploy: waiting for JARVIS to finish answering in the chat\n'; fi
    sleep 5
    waited=$((waited + 5))
  done
}

# A deploy restarts the agent runner, which would cut Construir in the middle of a turn. Waits for
# it up to JARVIS_BUILD_WAIT_MINUTES, then deploys anyway: Construir resumes the turn on restart.
wait_for_construir() {
  local limit=$(( ${JARVIS_BUILD_WAIT_MINUTES:-30} * 60 )) waited=0
  while [ "$(construir_status)" = working ]; do
    if [ "$waited" -ge "$limit" ]; then
      printf 'deploy: Construir still working after %s s; deploying anyway\n' "$waited" >&2
      return
    fi
    if [ "$waited" -eq 0 ]; then printf 'deploy: waiting for Construir to finish its turn\n'; fi
    sleep 15
    waited=$((waited + 15))
  done
}

# Takes the images CI built and checked for the tag's commit and names them as compose expects.
# Fails when any is missing (CI still running, or no registry login), so the caller builds instead.
pull_images() {
  local tag=$1 commit name remote
  commit=$(git rev-parse --verify --quiet "$tag^{commit}") || return 1
  for name in "${ci_images[@]}"; do
    remote=$registry/$name:$commit
    docker pull --quiet "$remote" >/dev/null || return 1
    docker tag "$remote" "$name:$tag"
    docker image rm "$remote" >/dev/null
  done
}

build_images() {
  JARVIS_TAG=$1 docker compose build
  if [ -x "$host_runner_installer" ]; then JARVIS_TAG=$1 docker compose --profile agents build agent-runner; fi
}

prune() {
  local current previous image
  current=$(read_var JARVIS_TAG)
  previous=$(read_var JARVIS_PREVIOUS_TAG)
  for image in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^jarvis(-[a-z-]+)?:' || true); do
    case "${image##*:}" in "$current" | "$previous") continue ;; esac
    docker image rm "$image" >/dev/null 2>&1 || printf 'deploy: kept %s (in use)\n' "$image" >&2
  done
  docker image prune -f >/dev/null || printf 'deploy: could not prune dangling images\n' >&2
  docker builder prune -f --max-used-space "$build_cache_limit" >/dev/null || printf 'deploy: could not trim the build cache\n' >&2
}

deploy() {
  local tag=$1
  if [ -n "$(read_var JARVIS_TAG)" ]; then docker compose run --rm backup backup.sh; fi
  if pull_images "$tag"; then
    printf 'deploy: images for %s pulled from %s\n' "$tag" "$registry"
    docker builder prune -af >/dev/null || printf 'deploy: could not drop the build cache\n' >&2
  else
    printf 'deploy: no CI images for %s; building them here\n' "$tag" >&2
    build_images "$tag"
  fi
  wait_for_construir
  wait_for_chat
  switch_tag "$tag"
  prune
}

rollback() {
  local previous
  previous=$(read_var JARVIS_PREVIOUS_TAG)
  [ -n "$previous" ] || die "no previous tag recorded"
  switch_tag "$previous"
}

# Two deploys at once remove each other's containers and leave everything stopped, so the second waits its turn.
wait_for_turn() {
  exec 9<"$dir"
  flock -n 9 && return
  printf 'deploy: another deploy is running; waiting for it to finish\n'
  flock -w 5400 9 || die "the other deploy did not finish in 90 minutes"
  if [ -n "${1:-}" ] && git merge-base --is-ancestor "$1" "$(read_var JARVIS_TAG)" 2>/dev/null; then
    printf 'deploy: %s is already part of the running version\n' "$1"
    exit 0
  fi
}

case "${1:-}" in
  "") die "usage: deploy.sh <tag> | rollback" ;;
  rollback) wait_for_turn && rollback ;;
  *) wait_for_turn "$1" && deploy "$1" ;;
esac
