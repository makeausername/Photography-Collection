#!/usr/bin/env bash
# No daemon, credentials, or installer execution.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/mode.sh"
state=$(mktemp -d)
trap 'rm -f -- "$state/mode" "$state/config" "$state/access"; rmdir -- "$state"' EXIT
gateway_access "$state/access" "$state/config" cloudflare certs "" yes </dev/null
[[ "$SITE_ACCESS" == direct && -z "$SITE_ORIGIN" ]]
gateway_access "$state/access" "$state/config" cloudflare certs
[[ "$SITE_ACCESS" == direct ]]
if gateway_access "$state/access" "$state/config" cloudflare certs cloudflare yes 2>/dev/null; then exit 1; fi
rm -f -- "$state/access"
gateway_access "$state/access" "$state/config" direct certs cloudflare yes
gateway_access "$state/access" "$state/config" direct certs
[[ "$SITE_ACCESS" == cloudflare && "$SITE_ORIGIN" == certs ]]
printf 'broken\n' > "$state/access"
if gateway_access "$state/access" "$state/config" direct certs 2>/dev/null; then exit 1; fi
rm -f -- "$state/access"
gateway_mode "$state/mode" "$state/config" standalone yes
[[ "$SITE_MODE" == standalone ]]
gateway_mode "$state/mode" "$state/config"
[[ "$SITE_MODE" == standalone ]]
if gateway_mode "$state/mode" "$state/config" shared 2>/dev/null; then exit 1; fi
rm -f -- "$state/mode"
touch "$state/config"
gateway_access "$state/access" "$state/config" cloudflare certs
[[ "$SITE_ACCESS" == cloudflare && "$SITE_ORIGIN" == certs ]]
gateway_access "$state/access" "$state/config" direct certs
[[ "$SITE_ACCESS" == direct && -z "$SITE_ORIGIN" ]]
gateway_mode "$state/mode" "$state/config"
[[ "$SITE_MODE" == standalone ]]
if gateway_mode "$state/mode" "$state/config" shared 2>/dev/null; then exit 1; fi
rm -f -- "$state/config"
gateway_mode "$state/mode" "$state/config" shared yes
[[ "$SITE_MODE" == shared ]]
gateway_mode "$state/mode" "$state/config"
[[ "$SITE_MODE" == shared ]]
SITE_ID=blog
GATEWAY_DIR="$here"
SITE_COMPOSE_FN=model
model() { printf '%s\n' '{"services":{"caddy":{"ports":[{"published":"443"}]}}}'; }
if gateway_call prepare 2>/dev/null; then exit 1; fi
printf 'corrupt\n' > "$state/mode"
if gateway_mode "$state/mode" "$state/config" 2>/dev/null; then exit 1; fi
echo 'Deployment mode persistence, legacy detection and conflict guards passed.'
