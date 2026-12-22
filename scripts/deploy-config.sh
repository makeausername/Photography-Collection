# Sourced by deploy.sh. Never evaluate the contents of private configuration.
retry(){
  local i
  for i in 1 2 3; do
    if "$@"; then return 0; fi
    if (( i < 3 )); then printf '操作未完成，准备重试 (%s/3)…\n' "$i" >&2; sleep "$((i*2))"; fi
  done
  return 1
}
deploy_options(){
  profile='' data_root='' backup_root='' cert='' key='' archive='' checksum=''
  if [[ "$ACTION" == restore ]]; then
    [[ $# == 1 || $# == 2 ]] || die '用法：deploy.sh restore 备份.tar.gz [SHA256]'
    archive=$1; checksum=${2:-}
    return
  fi
  while (( $# )); do
    [[ "$ACTION" == install ]] || die '仅首次安装可指定部署选项。'
    case "$1" in
      --shared|--standalone) KOSMO_SITE_CHOICE="${1#--}" ;;
      --direct|--cloudflare) KOSMO_ACCESS_CHOICE="${1#--}" ;;
      --cn) profile=cn ;;
      --data-root|--backup-root|--cert|--key)
        [[ $# -ge 2 && -n "$2" ]] || die "缺少 $1 参数"
        case "$1" in
          --data-root) data_root=$2 ;;
          --backup-root) backup_root=$2 ;;
          --cert) cert=$2 ;;
          --key) key=$2 ;;
        esac
        shift ;;
      *) die "未知参数 $1" ;;
    esac
    shift
  done
  if [[ "$profile" == cn ]]; then
    KOSMO_SITE_CHOICE=${KOSMO_SITE_CHOICE:-standalone}
    KOSMO_ACCESS_CHOICE=${KOSMO_ACCESS_CHOICE:-direct}
  fi
  if [[ -n "$cert$key" ]]; then
    [[ "${KOSMO_SITE_CHOICE:-standalone}:${KOSMO_ACCESS_CHOICE:-direct}" == standalone:direct ]] || die '自带证书仅支持独立直连。'
    KOSMO_SITE_CHOICE=standalone; KOSMO_ACCESS_CHOICE=direct
    [[ -f "$cert" && -f "$key" ]] || die '请同时指定 --cert 完整证书链文件和 --key 私钥文件'
  fi
}

storage_dir(){
  local parent=$1 name=$2
  [[ "$parent" =~ ^/[a-zA-Z0-9_./-]+$ && -d "$parent" && "$parent" == "$(realpath -e "$parent")" ]] ||
    die '存储根目录须已存在，使用不含空格、符号链接或尾部斜线的绝对路径。'
  [[ "$parent/" != "$ROOT/"* ]] || die '外部存储不能在源码目录内。'
  [[ ! -e "$parent/$name" && ! -L "$parent/$name" ]] || die "请使用空闲位置，$name 已存在。"
  printf '%s/%s' "$parent" "$name"
}

layout(){
  local config="$STATE/locations" tmp="$STATE/locations.new"
  KOSMO_DATA_PATH="$STATE/data"
  KOSMO_BACKUP_PATH="$STATE/backups"
  if [[ -e "$config" ]]; then
    [[ ! -L "$config" && -f "$config" ]] || die '存储配置异常。'
    KOSMO_DATA_PATH=$(sed -n '1p' "$config")
    KOSMO_BACKUP_PATH=$(sed -n '2p' "$config")
    [[ -z "$data_root" || "$data_root/kosmoyonder-data" == "$KOSMO_DATA_PATH" ]] || die '已有数据路径不能自动变更。'
    [[ -z "$backup_root" || "$backup_root/kosmoyonder-backups" == "$KOSMO_BACKUP_PATH" ]] || die '已有备份路径不能自动变更。'
  elif [[ -n "$data_root$backup_root" ]]; then
    [[ ! -e "$STATE/deploy.env" && ! -e "$STATE/data" && ! -e "$STATE/backups" ]] || die '仅可为新站选择存储目录。'
    if [[ -n "$data_root" ]]; then KOSMO_DATA_PATH=$(storage_dir "$data_root" kosmoyonder-data); fi
    if [[ -n "$backup_root" ]]; then KOSMO_BACKUP_PATH=$(storage_dir "$backup_root" kosmoyonder-backups); fi
    [[ "$KOSMO_DATA_PATH/" != "$KOSMO_BACKUP_PATH/"* && "$KOSMO_BACKUP_PATH/" != "$KOSMO_DATA_PATH/"* ]] || die '数据与备份不能嵌套。'
    printf '%s\n%s\n' "$KOSMO_DATA_PATH" "$KOSMO_BACKUP_PATH" > "$tmp"
    mv -- "$tmp" "$config"
  fi
  local dir
  for dir in "$KOSMO_DATA_PATH" "$KOSMO_BACKUP_PATH"; do
    [[ "$dir" == /* && "$(realpath -m -- "$dir")" == "$dir" && ! -L "$dir" ]] || die '存储路径无效。'
    if [[ -f "$STATE/deployment.json" && "$ACTION" != stop && "$ACTION" != logs && "$ACTION" != status ]]; then
      [[ -d "$dir" ]] || die "找不到已配置的目录 $dir，请检查数据盘挂载。"
    fi
  done
  if [[ -e "$STATE/deployment.json" && "$ACTION" =~ ^(start|install|update|backup|restore)$ ]]; then
    [[ -s "$KOSMO_DATA_PATH/portfolio.sqlite" && -s "$KOSMO_DATA_PATH/admin.json" ]] || die '原数据库或登录资料缺失，请检查挂载，拒绝初始化空站。'
  fi
  export KOSMO_DATA_PATH KOSMO_BACKUP_PATH
}

# Explicit profile for new machines. No global daemon.json or host distro changes.
load_profile(){
  local path="$STATE/network" tmp="$STATE/network.new"
  if [[ -f "$path" ]]; then
    profile=$(sed -n '1p' "$path")
    docker_repo=$(sed -n '2p' "$path")
    debian_repo=$(sed -n '3p' "$path")
    npm_repo=$(sed -n '4p' "$path")
    image_prefix=$(sed -n '5p' "$path")
  else
    profile=${profile:-global}
    local docker_default=https://download.docker.com debian_default=http://deb.debian.org npm_default=https://registry.npmjs.org
    if [[ "$profile" == cn ]]; then
      docker_default=https://mirrors.aliyun.com/docker-ce
      debian_default=https://mirrors.aliyun.com
      npm_default=https://registry.npmmirror.com
    fi
    docker_repo=${KOSMO_DOCKER_REPO:-$docker_default}
    debian_repo=${KOSMO_DEBIAN_REPO:-$debian_default}
    npm_repo=${KOSMO_NPM_REPO:-$npm_default}
    image_prefix=${KOSMO_IMAGE_PREFIX:-}
  fi
  [[ "$profile" == cn || "$profile" == global ]] || die '网络配置无效。'
  [[ "$debian_repo" == http://deb.debian.org || "$debian_repo" =~ ^https://[a-zA-Z0-9._/-]+$ ]] || die 'Debian 软件源无效。'
  local repo
  for repo in "$docker_repo" "$npm_repo"; do
    [[ "$repo" =~ ^https://[a-zA-Z0-9._/-]+$ ]] || die '请使用不含账号或参数的 HTTPS 软件源。'
  done
  [[ -z "$image_prefix" || "$image_prefix" =~ ^[A-Za-z0-9][a-zA-Z0-9.:-]*/([a-zA-Z0-9._-]+/)*$ ]] || die '镜像前缀需使用 registry.example.com/library/ 格式。'
  if [[ ! -e "$path" && "$ACTION" == install ]]; then
    printf '%s\n' "$profile" "$docker_repo" "$debian_repo" "$npm_repo" "$image_prefix" > "$tmp"
    mv -- "$tmp" "$path"
  fi
  caddy_source="${image_prefix}caddy:2-alpine"
  export KOSMO_CADDY_IMAGE=kosmoyonder-caddy:local
  export KOSMO_NODE_IMAGE="${image_prefix}node:22-bookworm-slim"
  export KOSMO_DEBIAN_REPO="$debian_repo" KOSMO_NPM_REPO="$npm_repo"
}

manual_tls(){
  [[ "$SITE_MODE:$SITE_ACCESS" == standalone:direct ]] || die '自带证书仅支持独立直连。'
  if [[ -n "$cert" ]]; then
    [[ ! -e "$STATE/deployment.json" ]] || die '已有站点请按说明续期证书。'
    openssl x509 -in "$cert" -noout -checkend 0 || die '证书已过期。'
    openssl x509 -in "$cert" -noout -checkhost "$DOMAIN" | grep -q 'does match' || die '证书域名不符。'
    cmp -s <(openssl x509 -in "$cert" -noout -pubkey) <(openssl pkey -in "$key" -passin pass: -pubout) || die '私钥和证书不匹配。'
    install -d -m 700 "$STATE/tls"
    install -m 600 -- "$cert" "$STATE/tls/fullchain.pem"
    install -m 600 -- "$key" "$STATE/tls/key.pem"
  fi
  [[ -s "$STATE/tls/fullchain.pem" && -s "$STATE/tls/key.pem" ]] || die '缺少自备证书。'
  site_overlay="$ROOT/deploy/compose.tls.yaml"
}
