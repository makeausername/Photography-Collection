#!/usr/bin/env bash
# Only exercise the disposable CI project, never a live deployment.
set -Eeuo pipefail
ROOT=$PWD
STATE="$ROOT/.deployment"
grep -Fxq DOMAIN=photos.example.com "$STATE/deploy.env"
grep -Fxq DEPLOYMENT_ID=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa "$STATE/deploy.env"
export KOSMO_DATA_PATH="$STATE/data" KOSMO_BACKUP_PATH="$STATE/backups"
dc(){ docker compose -p kosmoyonder-ci --env-file "$STATE/deploy.env" -f "$ROOT/deploy/compose.yaml" "$@"; }
docker_local(){ docker "$@"; }
die(){ echo "$*" >&2; exit 1; }
verify_https(){
  dc exec -T portfolio node -e "fetch('http://127.0.0.1:4173/api/session').then(r=>r.json()).then(d=>{if(d.setupRequired)process.exit(1)})"
}
. scripts/site-maintenance.sh
[[ -n $(dc ps -q --status running portfolio) ]]
before=$(sha256sum "$KOSMO_DATA_PATH/admin.json")
ACTION=backup
archive_operation
set -- "$KOSMO_BACKUP_PATH"/manual-*.tar.gz
[[ $# == 1 && -s "$1" && -s "$1.sha256" ]]
ACTION=restore
archive=$1
checksum=''
KOSMO_CONFIRM_RESTORE=RESTORE
touch "$KOSMO_DATA_PATH/before-restore"
archive_operation
[[ ! -e "$KOSMO_DATA_PATH/before-restore" && -f "$work/previous/before-restore" ]]
[[ $(sha256sum "$KOSMO_DATA_PATH/admin.json") == "$before" ]]
touch "$KOSMO_DATA_PATH/before-failure"
set +e
( set -e; verify_https(){ return 23; }; archive_operation )
rc=$?
set -e
[[ $rc == 23 && -f "$KOSMO_DATA_PATH/before-failure" ]]
verify_https
