#!/usr/bin/env bash
# Run in a trusted full checkout on a connected Docker host after testing.
set -Eeuo pipefail
cd -- "$(dirname -- "$0")/.."
[[ $(git rev-parse HEAD) == "$(git rev-parse refs/heads/main)" && $(git rev-parse --is-shallow-repository) == false ]] ||
  { echo '必须使用完整的 main 分支。'; exit 1; }
git diff --quiet HEAD --
[[ -z $(git ls-files -- .deployment .env) ]] || exit 1
out=${1:-release/kosmoyonder-offline}
mkdir -p "$out"
out=$(realpath "$out")
git bundle create "$out/source.bundle" refs/heads/main
git rev-parse HEAD > "$out/revision"
docker pull caddy:2-alpine
docker tag kosmoyonder-portfolio:local kosmoyonder-offline:portfolio
docker tag caddy:2-alpine kosmoyonder-offline:caddy
docker image inspect -f '{{.Architecture}}' kosmoyonder-offline:portfolio > "$out/arch"
[[ $(cat "$out/arch") == "$(docker image inspect -f '{{.Architecture}}' kosmoyonder-offline:caddy)" ]]
docker save kosmoyonder-offline:portfolio kosmoyonder-offline:caddy | gzip -1 > "$out/images.tar.gz"
cp scripts/install-offline.sh "$out/"
(cd "$out" && sha256sum arch revision install-offline.sh source.bundle images.tar.gz > SHA256SUMS)
echo "离线包目录 $out"
