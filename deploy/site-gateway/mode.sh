# Source with Bash. Legacy installations without a mode file stay standalone.
gateway_mode() {
  local file="$1" config="$2" choice="${3:-}" fresh="${4:-no}" stored=''
  if [[ -e "$file" || -L "$file" ]]; then
    [[ -f "$file" && ! -L "$file" ]] || { echo '部署模式文件无效。' >&2; return 1; }
    stored=$(cat "$file") || return 1
    [[ "$stored" == shared || "$stored" == standalone ]] || { echo '部署模式文件损坏。' >&2; return 1; }
  elif [[ -e "$config" ]]; then
    stored=standalone
  fi
  if [[ -n "$stored" && -n "$choice" && "$stored" != "$choice" ]]; then
    echo '已有部署使用其他模式。请先备份并安排迁移，不会自动切换或停止其他网站。' >&2
    return 1
  fi
  SITE_MODE="${stored:-$choice}"
  if [[ -z "$SITE_MODE" && "$fresh" == yes && -t 0 ]]; then
    printf '部署方式\n  1. 独立网站（独占公网 80/443）\n  2. 多网站共享网关（推荐）\n' >&2
    read -r -p '请选择部署方式 [2]：' choice || return 1
    case "$choice" in
      1) SITE_MODE=standalone ;;
      2|'') SITE_MODE=shared ;;
      *) echo '无效的部署方式。' >&2; return 1 ;;
    esac
  fi
  SITE_MODE="${SITE_MODE:-standalone}"
  [[ "$SITE_MODE" == standalone || "$SITE_MODE" == shared ]] || return 1
  if [[ "$SITE_MODE" == shared ]]; then
    unset DOCKER_HOST DOCKER_CONTEXT COMPOSE_PROFILES
    export DOCKER_CONTEXT=default
  fi
  if [[ "$fresh" == yes && -z "$stored" ]]; then
    (umask 077; set -C; printf '%s\n' "$SITE_MODE" > "$file") || return 1
  fi
}

# Access policy is independent of who owns ports 80/443. Keep existing sites
# on the policy they used before access selection was available.
gateway_access() {
  local file="$1" config="$2" legacy="$3" origin="$4" choice="${5:-}" fresh="${6:-no}" stored='' answer
  if [[ -e "$file" || -L "$file" ]]; then
    [[ -f "$file" && ! -L "$file" ]] || { echo '访问方式文件无效。' >&2; return 1; }
    stored=$(cat "$file") || return 1
    [[ "$stored" == direct || "$stored" == cloudflare ]] || { echo '访问方式文件损坏。' >&2; return 1; }
  elif [[ -e "$config" ]]; then
    stored="$legacy"
  fi
  if [[ -n "$stored" && -n "$choice" && "$stored" != "$choice" ]]; then
    echo "本站已使用 $stored，更新不会自动切换证书或访问限制。" >&2
    return 1
  fi
  if [[ -z "$stored$choice" && "$fresh" == yes && -t 0 ]]; then
    printf '网站访问方式\n  1. 域名直连，自动申请和续期 HTTPS 证书（默认）\n  2. Cloudflare 代理，使用源站证书\n' >&2
    read -r -p '请选择访问方式 [1]：' answer || return 1
    case "$answer" in
      1|'') choice=direct ;;
      2) choice=cloudflare ;;
      *) echo '无效的访问方式。' >&2; return 1 ;;
    esac
  fi
  SITE_ACCESS="${stored:-${choice:-direct}}"
  SITE_ORIGIN=''
  case "$SITE_ACCESS" in
    direct) ;;
    cloudflare) [[ -n "$origin" ]] || return 1; SITE_ORIGIN="$origin" ;;
    *) return 1 ;;
  esac
  if [[ "$fresh" == yes && -z "$stored" ]]; then
    (umask 077; set -C; printf '%s\n' "$SITE_ACCESS" > "$file") || return 1
  fi
}

gateway_call() {
  [[ "$SITE_MODE" == shared ]] || return 0
  if [[ "$1" == prepare ]]; then
    "$SITE_COMPOSE_FN" config --format json | python3 "$GATEWAY_DIR/gateway.py" check-compose "$SITE_ID" || return 1
  fi
  local command=(python3 "$GATEWAY_DIR/gateway.py" "$1")
  if [[ "$1" != status && "$1" != sync ]]; then
    command+=("$SITE_ID" "$DOMAIN")
    if [[ "$1" != remove && -n "${SITE_ORIGIN:-}" ]]; then
      command+=(--origin "$SITE_ORIGIN")
    fi
  fi
  if [[ $EUID == 0 ]]; then "${command[@]}"; else sudo "${command[@]}"; fi
}
