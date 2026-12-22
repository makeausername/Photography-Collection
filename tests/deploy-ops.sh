#!/usr/bin/env bash
set -Eeuo pipefail
export PATH=/usr/bin:/bin:/mingw64/bin:$PATH
die(){ echo "$*" >&2; exit 1; }
. scripts/deploy-config.sh
. scripts/site-maintenance.sh
. deploy/site-gateway/mode.sh
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
ROOT="$tmp/root"
STATE="$ROOT/.deployment"
mkdir -p "$STATE" "$tmp/photos" "$tmp/copies"
unset KOSMO_SITE_CHOICE KOSMO_ACCESS_CHOICE KOSMO_DOCKER_REPO KOSMO_IMAGE_PREFIX KOSMO_NPM_REPO KOSMO_DEBIAN_REPO
ACTION=install
deploy_options --cn --data-root "$tmp/photos" --backup-root "$tmp/copies"
[[ $KOSMO_SITE_CHOICE:$KOSMO_ACCESS_CHOICE == standalone:direct ]]
layout
load_profile
[[ $KOSMO_DATA_PATH == "$tmp/photos/kosmoyonder-data" && $KOSMO_BACKUP_PATH == "$tmp/copies/kosmoyonder-backups" ]]
[[ $docker_repo == https://mirrors.aliyun.com/docker-ce && $npm_repo == https://registry.npmmirror.com ]]
[[ "$caddy_source" == caddy:2-alpine && "$KOSMO_CADDY_IMAGE" == kosmoyonder-caddy:local ]]
ACTION=update
deploy_options
layout
load_profile
[[ $profile == cn && $KOSMO_BACKUP_PATH == "$tmp/copies/kosmoyonder-backups" ]]
touch "$STATE/deployment.json"
if (layout) 2>/dev/null; then die 'missing disk accepted'; fi
mkdir "$KOSMO_DATA_PATH" "$KOSMO_BACKUP_PATH"
if (layout) 2>/dev/null; then die 'empty data accepted'; fi
echo old > "$KOSMO_DATA_PATH/portfolio.sqlite"
echo auth > "$KOSMO_DATA_PATH/admin.json"
layout
if (deploy_options --cn) 2>/dev/null; then die 'update accepted mode change'; fi
if (storage_dir "$tmp/photos" kosmoyonder-data) 2>/dev/null; then die 'existing data accepted'; fi
(
  STATE="$tmp/overseas"; mkdir "$STATE"
  ACTION=install
  deploy_options --shared --cloudflare
  load_profile
  [[ $profile == global && $docker_repo == https://download.docker.com ]]
  [[ $KOSMO_SITE_CHOICE:$KOSMO_ACCESS_CHOICE == shared:cloudflare ]]
  if (deploy_options --cert foo) 2>/dev/null; then exit 1; fi
  if (manual_tls) 2>/dev/null; then exit 1; fi
)
(
  STATE="$tmp/certs"; mkdir "$STATE"
  SITE_MODE=standalone SITE_ACCESS=direct DOMAIN=example.org
  cert="$tmp/chain" key="$tmp/key"
  MSYS2_ARG_CONV_EXCL='*' openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=example.org -keyout "$key" -out "$cert" 2>/dev/null
  # Git for Windows cannot apply POSIX ACLs with install(1); the Linux
  # runner uses real install and checks both private files.
  if [[ $(uname -s) != Linux ]]; then
    install(){ if [[ "$1" == -d ]]; then mkdir -p "$4"; else cp -- "$4" "$5"; fi; }
  fi
  if (deploy_options --shared --cert "$cert" --key "$key") 2>/dev/null; then exit 1; fi
  manual_tls
  if [[ "$OSTYPE" == linux* ]]; then [[ $(stat -c %a "$STATE/tls/key.pem") == 600 ]]; fi
  [[ -s "$STATE/tls/key.pem" && $site_overlay == */compose.tls.yaml ]]
  DOMAIN=invalid.example.org
  if (manual_tls) 2>/dev/null; then exit 1; fi
)
# Exercise the EXIT traps as a real process with failed commands. Bash
# disables errexit inside the condition of 'if', so inspect status separately.
trace="$tmp/trace"
dc(){
  echo "$*" >> "$trace"
  case "$1" in
    ps) echo "$@";;
    run) return 12;;
  esac
}
docker_local(){
  echo "docker $*" >> "$trace"
  case "$*" in
    *'.Mounts'*) printf '/app/data %s\n/app/backups %s\n' "$KOSMO_DATA_PATH" "$KOSMO_BACKUP_PATH" ;;
    *'inspect'*) echo sha256:active ;;
  esac
}
gateway_call(){ echo "gateway $*" >> "$trace"; }
set +e
( set -e; ACTION=backup; archive_operation )
rc=$?
set -e
[[ $rc == 12 ]]
grep -qx 'stop portfolio' "$trace"
grep -qx 'start portfolio' "$trace"
: > "$trace"
set +e
( set -e; cutover=true; capture_runtime; exit 37 )
rc=$?
set -e
[[ $rc == 37 ]]
grep -q 'image tag sha256:active kosmoyonder-portfolio:local' "$trace"
grep -q 'up .*--no-build .*portfolio caddy' "$trace"
grep -q 'gateway apply' "$trace"
: > "$trace"
ACTION=restore
deploy_options "$tmp/chain" "$(printf '%064d' 0)"
if (archive_operation) 2>/dev/null; then die 'bad checksum accepted'; fi
if grep -q '^stop' "$trace"; then die 'invalid archive stopped site'; fi
echo 'deployment operations passed'
