#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
REPOSITORY='https://github.com/makeausername/Photography-Collection.git'
DESTINATION=/opt/kosmoyonder
# install.sh also runs as a standalone download, before the checkout exists.
args=("$@")
export KOSMO_SITE_CHOICE="" KOSMO_ACCESS_CHOICE=""
while (( $# )); do
  case "$1" in
    --shared|--standalone) KOSMO_SITE_CHOICE="${1#--}" ;;
    --direct|--cloudflare) KOSMO_ACCESS_CHOICE="${1#--}" ;;
    --cn) ;;
    --data-root|--backup-root|--cert|--key)
      [[ $# -gt 1 && -n "$2" ]] || { echo "缺少 $1 参数"; exit 1; }; shift ;;
    *) echo "未知参数 $1"; exit 1 ;;
  esac
  shift
done
[[ $(uname -s) == Linux && $EUID == 0 ]] || { printf '%s\n' '请在服务器使用 sudo bash install.sh。' >&2; exit 1; }
. /etc/os-release
case "$ID:$VERSION_ID" in ubuntu:22.04|ubuntu:24.04|debian:12|debian:13) ;; *) printf '%s\n' '支持 Ubuntu 22.04/24.04 或 Debian 12/13。' >&2; exit 1;; esac
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 update
apt-get -o Acquire::Retries=3 install -y ca-certificates git util-linux openssl
[[ ! -L "$DESTINATION" ]] || { printf '%s\n' '/opt/kosmoyonder 不能是符号链接。' >&2; exit 1; }
exec 8>/opt/.kosmoyonder-install.lock
flock -n 8 || { printf '%s\n' '另一项安装仍在运行。' >&2; exit 1; }
if [[ -e "$DESTINATION" ]]; then
  [[ -d "$DESTINATION/.git" ]] || { printf '%s\n' '安装目录已存在且不是 Git 仓库，未覆盖。请先保留其中的数据，再按部署说明迁移。' >&2; exit 1; }
  [[ $(git -C "$DESTINATION" remote get-url origin) == "$REPOSITORY" ]] || { printf '%s\n' '安装目录属于其他仓库，未修改。' >&2; exit 1; }
  if [[ -f "$DESTINATION/.deployment/deploy.env" ]]; then
    existing=standalone
    if [[ -f "$DESTINATION/.deployment/site-mode" ]]; then existing=$(cat "$DESTINATION/.deployment/site-mode"); fi
    [[ -z "${KOSMO_SITE_CHOICE:-}" || "$KOSMO_SITE_CHOICE" == "$existing" ]] || { echo '现有站点部署模式不同，已停止。' >&2; exit 1; }
    access=direct
    if [[ -f "$DESTINATION/.deployment/site-access" ]]; then access=$(cat "$DESTINATION/.deployment/site-access"); fi
    [[ -z "${KOSMO_ACCESS_CHOICE:-}" || "$KOSMO_ACCESS_CHOICE" == "$access" ]] || { echo '已有站点访问方式不同，已停止。' >&2; exit 1; }
    exec bash "$DESTINATION/update.sh"
  fi
  [[ -f "$DESTINATION/deploy.sh" ]] || { printf '%s\n' '源码克隆未完成，请检查目录和 GitHub 网络连接，未删除已有文件。' >&2; exit 1; }
else
  for attempt in 1 2 3; do
    if GIT_TERMINAL_PROMPT=0 git -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=45 clone --branch main --single-branch "$REPOSITORY" "$DESTINATION"; then break; fi
    [[ $attempt -lt 3 && ! -e "$DESTINATION" ]] || { echo '无法克隆 GitHub，请检查网络或使用离线镜像包。'; exit 1; }
    sleep 3
  done
fi
export KOSMO_SITE_CHOICE="${KOSMO_SITE_CHOICE:-standalone}" KOSMO_ACCESS_CHOICE="${KOSMO_ACCESS_CHOICE:-direct}"
exec bash "$DESTINATION/deploy.sh" install "${args[@]}"
