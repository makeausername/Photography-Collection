#!/usr/bin/env bash
# Run only from the extracted, trusted build artifact on the target server.
set -Eeuo pipefail
umask 077
root=/opt/kosmoyonder
repo=https://github.com/makeausername/Photography-Collection.git
export KOSMO_OFFLINE_DIR
KOSMO_OFFLINE_DIR=$(cd -- "$(dirname -- "$0")" && pwd -P)
[[ $EUID == 0 && $(uname -s) == Linux ]] || { echo '请以 root 在 Linux 上执行。'; exit 1; }
for command in git docker flock curl openssl dpkg ss; do
  command -v "$command" >/dev/null || { echo "请先安装 $command"; exit 1; }
done
docker --context default compose version
docker --context default info >/dev/null
(
  cd "$KOSMO_OFFLINE_DIR"
  sha256sum arch revision install-offline.sh source.bundle images.tar.gz | cmp - SHA256SUMS || exit 1
  [[ $(cat arch) == "$(dpkg --print-architecture)" ]] || { echo '镜像架构与服务器不匹配。'; exit 1; }
  [[ $(git bundle list-heads source.bundle refs/heads/main) == "$(cat revision) refs/heads/main" ]]
) || { echo '请核对离线包来源、版本、架构及文件完整性。'; exit 1; }
exec 8>/opt/.kosmoyonder-install.lock
flock -n 8 || { echo '另一个安装正在运行。'; exit 1; }
[[ ! -L "$root" ]] || exit 1
if [[ ! -e "$root" ]]; then
  git clone --single-branch --branch main "$KOSMO_OFFLINE_DIR/source.bundle" "$root"
  git -C "$root" remote set-url origin "$repo"
fi
[[ -d "$root/.git" && $(git -C "$root" remote get-url origin) == "$repo" ]] || { echo '请检查安装目录及仓库。'; exit 1; }
if [[ -f "$root/.deployment/deploy.env" ]]; then
  [[ ! -e "$root/.deployment/site-mode" || $(cat "$root/.deployment/site-mode") == standalone ]] || { echo '共享部署请使用在线更新。'; exit 1; }
  [[ -f "$root/scripts/deploy-config.sh" ]] || { echo '旧版本请先在线升级到支持离线包的版本。'; exit 1; }
  exec bash "$root/deploy.sh" update
fi
[[ $(git -C "$root" rev-parse HEAD) == "$(cat "$KOSMO_OFFLINE_DIR/revision")" && -z $(git -C "$root" status --porcelain) ]] ||
  { echo '源码版本不符或有本地变更。'; exit 1; }
exec bash "$root/deploy.sh" install --cn "$@"
