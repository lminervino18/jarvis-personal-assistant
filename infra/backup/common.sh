DATA_DIR=${DATA_DIR:-/data}
WORK_DATA_DIR=${WORK_DATA_DIR:-/work}
APP_ARCHIVE_DIR=${APP_ARCHIVE_DIR:-/app-archives}
CACHE_DIR=${CACHE_DIR:-/cache}
STAGE_DIR=$CACHE_DIR/stage
BACKUP_HOST=${BACKUP_HOST:-jarvis}
BACKUP_TAG=jarvis
LAST_SUCCESS_FILE=$CACHE_DIR/last-success

log() {
  printf '%s %s: %s\n' "$(date -u +%FT%TZ)" "${0##*/}" "$*"
}
