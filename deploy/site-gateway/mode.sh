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
