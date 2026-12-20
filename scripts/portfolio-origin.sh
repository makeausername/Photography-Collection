#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
dir=$1
domain=$2
[[ -n "$dir" && ! -L "$dir" ]] || exit 1
mkdir -p -- "$dir"
chmod 700 "$dir"
verify() {
  local cert="$1" key="$2" pub priv
  [[ -s "$cert" && -s "$key" ]] || return 1
  openssl x509 -in "$cert" -noout -checkend 604800 >/dev/null || return 1
  openssl verify -partial_chain -trusted "$cert" -verify_hostname "$domain" "$cert" >/dev/null || return 1
  pub=$(openssl x509 -in "$cert" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256) || return 1
  priv=$(openssl pkey -in "$key" -passin pass: -pubout -outform DER | openssl dgst -sha256) || return 1
  [[ "$pub" == "$priv" ]]
}
[[ ! -L "$dir/origin.pem" && ! -L "$dir/origin.key" ]] || exit 1
if ! verify "$dir/origin.pem" "$dir/origin.key"; then
  printf '%s\n' '请开启 Cloudflare 橙云和 Full (strict)，对 /admin 和 /api/* 绕过缓存。需提供匹配域名的 PEM 证书与无密码私钥。' >&2
  read -r -p '源站证书文件路径：' cert
  read -r -p '源站私钥文件路径：' key
  [[ -f "$cert" && -f "$key" ]] || exit 1
  temp=$(mktemp -d "$dir/.import.XXXXXX")
  trap 'rm -f -- "$temp/origin.pem" "$temp/origin.key"; rmdir -- "$temp"' EXIT
  cat -- "$cert" > "$temp/origin.pem"
  cat -- "$key" > "$temp/origin.key"
  verify "$temp/origin.pem" "$temp/origin.key" || { echo '证书与域名、有效期或私钥不匹配。' >&2; exit 1; }
  mv -- "$temp/origin.pem" "$dir/origin.pem"
  mv -- "$temp/origin.key" "$dir/origin.key"
fi
chmod 600 "$dir/origin.pem" "$dir/origin.key"
