#!/usr/bin/env bash
# Run from a trusted source checkout on an Ubuntu/Debian host.
set -Eeuo pipefail
umask 077
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
STATE="$ROOT/.deployment"
ACTION=${1:-install}
if [[ "$ACTION" == --help || "$ACTION" == -h ]]; then
  printf '%s\n' '用法：sudo bash deploy.sh [install|update|backup|restore|verify|status|logs|stop|start|uninstall] [--cn] [--shared|--standalone] [--direct|--cloudflare] [--data-root 路径] [--backup-root 路径] [--cert 证书 --key 私钥]' '默认域名直连并自动申请 HTTPS，Cloudflare 模式另需源站证书。' '要求：Ubuntu 22.04/24.04 或 Debian 12/13；域名已解析；公网 TCP 80/443 可达。'
  exit 0
fi
die(){ printf '未完成：%s\n' "$*" >&2; exit 1; }
[[ "$ACTION" =~ ^(install|update|backup|restore|verify|status|logs|stop|start|uninstall)$ ]] || die '未知操作，请运行 bash deploy.sh --help。'
[[ $(uname -s) == Linux ]] || die '此脚本应在 Ubuntu / Debian 服务器上运行。'
[[ $EUID == 0 ]] || die '请使用 sudo bash deploy.sh。'
[[ "$ROOT" != *$'\n'* && "$ROOT" != *'$'* && "$ROOT" != *'`'* && "$ROOT" != *'"'* && "$ROOT" != *'\'* ]] || die '安装目录不能包含换行、美元符号、反引号、双引号或反斜线。'
[[ -f "$ROOT/server.mjs" && -f "$ROOT/deploy/compose.yaml" ]] || die '源码不完整，请通过 GitHub 克隆完整项目。'
[[ ! -L "$STATE" ]] || die '.deployment 不能是符号链接。'
mkdir -p -- "$STATE"
chmod 700 -- "$STATE"
command -v flock >/dev/null || die '缺少 flock，请安装 util-linux。'
if [[ ${KOSMO_DEPLOY_LOCK_HELD:-} != "$STATE/deploy.lock" || $(readlink /proc/$$/fd/9 2>/dev/null || true) != "$STATE/deploy.lock" ]]; then
  exec 9>"$STATE/deploy.lock"
fi
flock -n 9 || die '另一项部署操作尚未结束。'
export KOSMO_DEPLOY_LOCK_HELD="$STATE/deploy.lock"
if [[ "$ACTION" == update && $# -gt 1 ]]; then die '更新沿用安装时配置，不能在更新时切换参数。'; fi
if [[ "$ACTION" == update && ${KOSMO_SOURCE_READY:-} != 1 ]]; then
  exec bash "$ROOT/update.sh"
fi
SITE_ID=portfolio
SITE_COMPOSE_FN=dc
GATEWAY_DIR="$ROOT/deploy/site-gateway"
. "$GATEWAY_DIR/mode.sh"
fresh=no
if [[ "$ACTION" == install ]]; then fresh=yes; fi
if (( $# )); then shift; fi
. "$ROOT/scripts/deploy-config.sh"
. "$ROOT/scripts/site-maintenance.sh"
deploy_options "$@"
gateway_mode "$STATE/site-mode" "$STATE/deploy.env" "${KOSMO_SITE_CHOICE:-}" "$fresh"
gateway_access "$STATE/site-access" "$STATE/deploy.env" direct "$STATE/origin" "${KOSMO_ACCESS_CHOICE:-}" "$fresh"
printf '部署方式：%s，访问方式：%s\n' "$SITE_MODE" "$SITE_ACCESS"

trap 'printf "部署在第 %s 行停止，未宣告成功。已生成的数据和凭据会保留，可排除问题后重试。\n" "$LINENO" >&2' ERR

validate_domain(){
  DOMAIN=${DOMAIN,,}; DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN#http://}; DOMAIN=${DOMAIN%/}
  [[ ${#DOMAIN} -le 253 && "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$ ]] || die '域名格式无效。请只输入域名，如 photos.example.com，不要带路径、端口或通配符。'
  [[ ! "$DOMAIN" =~ \.(localhost|local|internal|test|invalid)$ ]] || die '需要公网域名。'
}
if [[ -f "$STATE/deploy.env" ]]; then
  # Never source an environment file as shell code.
  DOMAIN=$(sed -n 's/^DOMAIN=//p' "$STATE/deploy.env")
  DEPLOYMENT_ID=$(sed -n 's/^DEPLOYMENT_ID=//p' "$STATE/deploy.env")
  validate_domain
  [[ "$DEPLOYMENT_ID" =~ ^[a-f0-9]{32}$ ]] || die '部署标识损坏，请从备份恢复 deploy.env。'
else
  [[ "$ACTION" == install ]] || die '尚未初始化，请先执行 sudo bash deploy.sh。'
  [[ ! -e "$STATE/deployment.json" && ! -e "$STATE/data/portfolio.sqlite" && ! -e "$STATE/data/admin.json" ]] || die '发现已有数据但缺少 deploy.env，请恢复配置，避免创建第二套部署。'
  read -r -p '请输入网站域名（如 photos.example.com）：' DOMAIN
  validate_domain
  DEPLOYMENT_ID=''
fi
export DOMAIN
export DEPLOYMENT_SOURCE="$ROOT"
layout
load_profile
if [[ -n "${KOSMO_OFFLINE_DIR:-}" ]]; then
  [[ "$SITE_MODE" == standalone ]] || die '离线包用于独立站，已有共享站请使用在线更新。'
fi
# Prevent inherited Compose overrides from selecting another daemon/project/file.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES DOCKER_HOST DOCKER_CONTEXT
COMPOSE=(docker --context default compose --project-name kosmoyonder --env-file "$STATE/deploy.env" -f "$ROOT/deploy/compose.yaml")
if [[ -f "$STATE/compose.override.yaml" ]]; then
  [[ ! -L "$STATE/compose.override.yaml" ]] || die '私密 Compose 配置不能是符号链接。'
  chmod 600 "$STATE/compose.override.yaml"
  COMPOSE+=(-f "$STATE/compose.override.yaml")
fi
site_overlay=''
if [[ "$SITE_MODE" == shared ]]; then
  site_overlay="$ROOT/deploy/compose.shared.yaml"
elif [[ "$SITE_ACCESS" == cloudflare ]]; then
  site_overlay="$ROOT/deploy/compose.cloudflare.yaml"
elif [[ -n "$cert" || -d "$STATE/tls" ]]; then
  manual_tls
fi
if [[ -n "$site_overlay" ]]; then COMPOSE+=(-f "$site_overlay"); fi
dc(){ "${COMPOSE[@]}" "$@"; }
docker_local(){ docker --context default "$@"; }

install_docker(){
  . /etc/os-release
  case "$ID:$VERSION_ID" in ubuntu:22.04|ubuntu:24.04|debian:12|debian:13) ;; *) die '自动安装支持 Ubuntu 22.04/24.04 和 Debian 12/13。';; esac
  [[ $(dpkg --print-architecture) =~ ^(amd64|arm64)$ ]] || die '自动安装仅支持 amd64 / arm64。'
  [[ -d /run/systemd/system ]] || die '需要正常启动的 systemd 服务器。'
  if [[ -n "${KOSMO_OFFLINE_DIR:-}" ]]; then
    for tool in docker curl ss openssl; do command -v "$tool" >/dev/null || die "离线部署请事先安装 $tool"; done
  fi
  if command -v docker >/dev/null; then
    docker_local info >/dev/null 2>&1 || die '已有 Docker 无法连接。请先启动 Docker；脚本不会替换现有安装。'
    docker_local compose version >/dev/null 2>&1 || die '已有 Docker 缺少 Compose v2 插件，请先安装 docker-compose-plugin。'
    docker_local compose up --help | grep -q -- '--wait-timeout' || die '请更新 Docker Compose 插件，当前版本不支持健康等待。'
  else
    for package in docker.io docker-compose podman-docker containerd runc; do
      if dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed'; then die "发现冲突软件包 $package，未自动卸载。请先按 Docker 官方文档处理。"; fi
    done
    export DEBIAN_FRONTEND=noninteractive
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 update
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 install -y ca-certificates curl iproute2 openssl gnupg
    install -m 0755 -d /etc/apt/keyrings
    local signing="$STATE/docker-key.asc"
    retry curl --fail --silent --show-error --location --proto '=https' --connect-timeout 10 --max-time 60 "$docker_repo/linux/$ID/gpg" -o "$signing" || die '无法获取 Docker 签名公钥。请检查网络或预装 Docker Compose v2。'
    [[ $(gpg --batch --show-keys --with-colons "$signing" | awk -F: '$1=="pub"{n++} $1=="fpr" && !id{id=$10} END{if(n==1)print id}') == 9DC858229FC7DD38854AE2D88D81803C0EBFCD88 ]] || die 'Docker 软件源签名公钥不匹配，未安装。'
    install -m 644 "$signing" /etc/apt/keyrings/kosmoyonder-docker.asc
    chmod 644 /etc/apt/keyrings/kosmoyonder-docker.asc
    cat > /etc/apt/sources.list.d/kosmoyonder-docker.sources <<EOF
Types: deb
URIs: $docker_repo/linux/$ID
Suites: $VERSION_CODENAME
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/kosmoyonder-docker.asc
EOF
    chmod 644 /etc/apt/sources.list.d/kosmoyonder-docker.sources
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 update
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  if ! command -v curl >/dev/null || ! command -v ss >/dev/null || ! command -v openssl >/dev/null; then
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 update; DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 install -y ca-certificates curl iproute2 openssl
  fi
  if [[ "$SITE_MODE" == shared ]] && ! command -v python3 >/dev/null; then
    apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 update; DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::https::Timeout=30 install -y python3
  fi
  systemctl enable --now docker
}

check_project(){
  local container workdir expected="$ROOT/deploy/compose.yaml"
  if [[ -f "$STATE/compose.override.yaml" ]]; then expected+=",$STATE/compose.override.yaml"; fi
  local base="$ROOT/deploy/compose.yaml"
  if [[ -n "$site_overlay" ]]; then expected+=",$site_overlay"; base+=",$site_overlay"; fi
  while read -r container; do
    [[ -n "$container" ]] || continue
    workdir=$(docker_local inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container")
    [[ "$workdir" == "$expected" || "$workdir" == "$base" ]] || die '发现另一目录的 kosmoyonder 部署，未修改。请回到原目录操作。'
  done < <(docker_local ps -aq --filter label=com.docker.compose.project=kosmoyonder)
}
check_ports(){
  if [[ "$SITE_ACCESS" == cloudflare ]]; then
    bash "$ROOT/scripts/portfolio-origin.sh" "$SITE_ORIGIN" "$DOMAIN"
  fi
  if [[ "$SITE_MODE" == shared ]]; then gateway_call prepare; return; fi
  local container ports
  while read -r container; do
    [[ -n "$container" ]] || continue
    ports=$(docker_local port "$container")
    if grep -Eq ':(80|443)$' <<< "$ports"; then
      [[ $(docker_local inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container") == kosmoyonder ]] || die '80/443 已被其他容器使用，未停止或覆盖。'
    fi
  done < <(docker_local ps -q)
  if [[ -z $(dc ps -q --status running caddy) ]] && [[ -n $(ss -H -ltn '( sport = :80 or sport = :443 )') ]]; then
    die '80/443 已被其他服务占用。请使用独立服务器，或先自行调整已有网站。'
  fi
}
write_env(){
  [[ -n "$DEPLOYMENT_ID" ]] || DEPLOYMENT_ID=$(openssl rand -hex 16)
  local temporary="$STATE/deploy.env.new"
  printf 'DOMAIN=%s\nDEPLOYMENT_ID=%s\nDEPLOYMENT_SOURCE="%s"\n' "$DOMAIN" "$DEPLOYMENT_ID" "$ROOT" > "$temporary"
  chmod 600 "$temporary"; mv -- "$temporary" "$STATE/deploy.env"
}
verify_https(){
  local attempt headers="$STATE/https-check.headers" local_ok=false public_ok=false
  printf '等待可信 HTTPS 证书和网站响应（最多约 5 分钟）…\n'
  for attempt in $(seq 1 30); do
    # Cloudflare-only origins deliberately reject direct loopback requests.
    if [[ "$SITE_ACCESS" == cloudflare ]] || { curl --noproxy '*' --fail --silent --show-error --connect-timeout 3 --max-time 6 --resolve "$DOMAIN:443:127.0.0.1" -D "$headers" -o /dev/null "https://$DOMAIN/api/site" 2>/dev/null && grep -qi "^X-Kosmo-Instance: $DEPLOYMENT_ID" "$headers"; }; then
      local_ok=true
      if curl --noproxy '*' --fail --silent --show-error --connect-timeout 3 --max-time 6 -D "$headers" -o /dev/null "https://$DOMAIN/api/site" 2>/dev/null && grep -qi "^X-Kosmo-Instance: $DEPLOYMENT_ID" "$headers"; then public_ok=true; break; fi
    fi
    sleep 3
  done
  rm -f -- "$headers"
  if [[ "$local_ok" != true || "$public_ok" != true ]]; then
    printf '%s\n' '容器已保留，但 HTTPS 尚未验证，不能判定上线成功。' '请检查 A/AAAA 是否指向本机、云安全组 TCP 80/443、代理/CDN、CAA 和系统时间。' '查看日志：sudo bash deploy.sh logs；修复后运行：sudo bash deploy.sh verify。' "私密部署资料（若初始化完成）：$STATE/部署资料.md" >&2
    return 1
  fi
  dc run --rm --pull never --no-deps initialize node scripts/deploy-state.mjs verified
  printf '\n%s\n' "部署检查通过：https://$DOMAIN" "后台：https://$DOMAIN/admin" "请用 SFTP 下载并私下保存：$STATE/部署资料.md" '随机初始密码只保存在上述私密文件中，不会输出到终端。'
}

case "$ACTION" in
  backup|restore)
    check_project
    archive_operation
    exit 0;;
  status|logs|stop|start|verify|uninstall)
    command -v docker >/dev/null || die 'Docker 尚未安装。'
    check_project
    case "$ACTION" in
      status) dc ps; gateway_call status;;
      uninstall)
        read -r -p '输入 STOP 解绑并停止本站，保留照片、数据库与备份：' answer
        [[ "$answer" == STOP ]] || exit 0
        gateway_call remove
        dc down
        ;;
      logs) dc logs --tail=100 portfolio caddy;;
      stop) dc stop;;
      start) check_ports; up_local portfolio caddy; gateway_call apply; verify_https;;
      verify) verify_https;;
    esac
    exit 0;;
esac

getent ahosts "$DOMAIN" >/dev/null || die '域名还没有可解析的 A/AAAA 记录，请先解析到这台服务器。'
install_docker
write_env
check_project
check_ports
[[ $(df -Pk "$ROOT" | awk 'NR==2 {print $4}') -ge 2097152 ]] || die '安装目录所在磁盘至少需要 2 GiB 可用空间；照片和备份需另外预留。'
dc config --quiet
cutover=false
capture_runtime
if [[ -n "${KOSMO_OFFLINE_DIR:-}" ]]; then
  echo '从已校验的本地镜像包加载，不调用公共镜像仓库。'
  docker_local image load -i "$KOSMO_OFFLINE_DIR/images.tar.gz"
  docker_local image tag kosmoyonder-offline:portfolio kosmoyonder-portfolio:local
  docker_local image tag kosmoyonder-offline:caddy "$KOSMO_CADDY_IMAGE"
else
  echo "准备应用及 Caddy 镜像（$profile）。"
  retry docker_local image pull "$caddy_source" || die '拉取 Caddy 失败。请检查镜像源，或使用离线包。'
  docker_local image tag "$caddy_source" "$KOSMO_CADDY_IMAGE"
  retry dc build --pull portfolio || die '应用构建失败，请检查 Node 镜像、Debian 软件源及 npm 连接，或使用离线包。'
fi
if [[ -d "$ROOT/.git" ]]; then git -C "$ROOT" rev-parse HEAD > "$STATE/current-source-commit"; fi
# Reject invalid certificates and gateway config before stopping the writer.
dc run --rm --pull never --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
cutover=true
dc stop portfolio
dc run --rm --pull never --no-deps initialize
up_local portfolio caddy
gateway_call apply
verify_https
if [[ -f "$STATE/current-source-commit" ]]; then cp "$STATE/current-source-commit" "$STATE/active-source-commit"; fi
trap - EXIT
