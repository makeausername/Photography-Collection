# deploy.sh owns fd 9 for the whole operation, including recovery.
up_local(){
  dc up -d --no-build --pull never --wait --wait-timeout 180 "$@"
}

check_mounts(){
  local cid=$1 mounts
  mounts=$(docker_local inspect -f '{{range .Mounts}}{{println .Destination .Source}}{{end}}' "$cid")
  grep -Fxq "/app/data $KOSMO_DATA_PATH" <<< "$mounts" &&
    grep -Fxq "/app/backups $KOSMO_BACKUP_PATH" <<< "$mounts" ||
    die '实际容器挂载与已登记目录不一致，停止操作。请先核对私有 Compose 配置。'
}

archive_operation(){
  local cid image old
  was_running=false; work=""
  cid=$(dc ps -aq portfolio)
  [[ -n "$cid" && -s "$KOSMO_DATA_PATH/portfolio.sqlite" ]] || die '请先完成安装。'
  check_mounts "$cid"
  image=$(docker_local inspect -f '{{.Image}}' "$cid")
  if [[ -n $(dc ps -q --status running portfolio) ]]; then was_running=true; fi
  [[ $(docker_local image inspect -f '{{.Id}}' kosmoyonder-portfolio:local) == "$image" ]] ||
    die '镜像与运行版本不一致，请先完成更新或回退。'
  if [[ "$ACTION" == backup ]]; then
    trap 'resume_backup "$?" "$was_running"' EXIT
    if "$was_running"; then dc stop portfolio; fi
    dc run --rm --no-deps --pull never -T portfolio node scripts/backup-site.mjs
    echo "服务器目录 $KOSMO_BACKUP_PATH，请将归档和同名 .sha256 一起保存。"
    if "$was_running"; then up_local portfolio; fi
    trap - EXIT
    return
  fi

  [[ -f "$archive" && ! -L "$archive" ]] || die '找不到备份文件。'
  archive=$(realpath -e -- "$archive")
  if [[ -z "$checksum" && -f "$archive.sha256" ]]; then
    read -r checksum _ < "$archive.sha256" || [[ -n "$checksum" ]]
  fi
  [[ "$checksum" =~ ^[a-f0-9]{64}$ ]] || die '请提供备份原始 SHA-256 或同名 .sha256 校验文件。'
  [[ $(sha256sum < "$archive" | cut -d ' ' -f1) == "$checksum" ]] || die '备份校验值不符，原站未停止。'
  if mountpoint -q "$KOSMO_DATA_PATH"; then die '直接挂载的目录无法安全交换，请按手动恢复说明操作。'; fi
  # Only portable archives into local storage. Never attach cloud credentials,
  # the live site or the Docker socket to the archive validation container.
  docker_local inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid" |
    grep -Fx 'STORAGE_PROVIDER=local' >/dev/null || die '一键恢复仅适用于本地存储，OSS 站点请按迁移说明操作。'
  work=$(mktemp -d -- "$(dirname "$KOSMO_DATA_PATH")/.kosmo-restore.XXXXXXXX")
  old="$work/previous"
  echo "校验归档、数据库和图片，临时目录 $work"
  mkdir "$work/stage"
  chown 1000:1000 "$work/stage"
  install -m 400 -o 1000 -g 1000 -- "$archive" "$work/input.tar.gz"
  docker_local run --rm --pull never --network none --user 1000:1000 \
    -v "$work/input.tar.gz:/input.tar.gz:ro" -v "$work/stage:/stage" "$image" \
    node scripts/restore-backup.mjs /input.tar.gz /stage/new "$checksum"
  rm -f -- "$work/input.tar.gz"
  [[ -s "$work/stage/new/portfolio.sqlite" ]] || die '未得到可恢复的数据库。'
  if [[ "${KOSMO_CONFIRM_RESTORE:-}" != RESTORE ]]; then
    read -r -p '将替换当前作品库及网站设置，保留当前管理员、统计和备份计划。输入 RESTORE 继续：' answer
    [[ "$answer" == RESTORE ]] || die "已取消，原站未停服。校验副本保存在 $work"
  fi
  trap 'undo_restore "$?" "$was_running" "$work"' EXIT
  if "$was_running"; then dc stop portfolio; fi
  local file
  for file in admin.json backup-state.json backup-pins.json insights.sqlite insights.sqlite-wal insights.sqlite-shm; do
    if [[ -e "$KOSMO_DATA_PATH/$file" ]]; then
      [[ -f "$KOSMO_DATA_PATH/$file" && ! -L "$KOSMO_DATA_PATH/$file" ]] || die '原站管理资料类型异常。'
      cp -p -- "$KOSMO_DATA_PATH/$file" "$work/stage/new/$file"
    fi
  done
  [[ -s "$work/stage/new/admin.json" ]] || die '缺少原站管理员资料。'
  mv -T -- "$KOSMO_DATA_PATH" "$old"
  mv -T -- "$work/stage/new" "$KOSMO_DATA_PATH"
  if "$was_running"; then
    up_local --force-recreate portfolio
    verify_https
  fi
  trap - EXIT
  echo "作品库已恢复，管理员密码沿用目标站。恢复前的数据保存在 $old"
  if ! "$was_running"; then echo '原站已停止，未启动服务，请执行 start 验证。'; fi
}

resume_backup(){
  local rc=$1
  trap - EXIT ERR
  if [[ "$2" == true ]]; then dc start portfolio || echo '请检查网站启动状态。' >&2; fi
  exit "$rc"
}

undo_restore(){
  local rc=$1 running=$2 work=$3
  trap - EXIT ERR
  echo "恢复没有完成，正在保留现场并恢复旧目录。工作目录 $work" >&2
  if [[ -d "$work/previous" ]]; then
    if [[ -d "$KOSMO_DATA_PATH" ]]; then
      dc stop portfolio
      mv -T -- "$KOSMO_DATA_PATH" "$work/failed"
    fi
    mv -T -- "$work/previous" "$KOSMO_DATA_PATH"
  fi
  if "$running"; then up_local --force-recreate portfolio; fi
  exit "$rc"
}

# Record immutable image IDs *before* pulling or rebuilding mutable tags.
# The old containers keep them referenced until cutover.
capture_runtime(){
  local app edge
  old_app='' old_edge='' old_revision=''
  app=$(dc ps -q --status running portfolio)
  edge=$(dc ps -q --status running caddy)
  if [[ -n "$app" && -n "$edge" ]]; then
    old_app=$(docker_local inspect -f '{{.Image}}' "$app")
    old_edge=$(docker_local inspect -f '{{.Image}}' "$edge")
    docker_local image tag "$old_app" kosmoyonder-portfolio:previous
    docker_local image tag "$old_edge" kosmoyonder-caddy:previous
    if [[ -s "$STATE/active-source-commit" ]]; then old_revision=$(cat "$STATE/active-source-commit")
    elif [[ -s "$STATE/previous-source-commit" ]]; then old_revision=$(cat "$STATE/previous-source-commit"); fi
    trap 'rollback_runtime "$?"' EXIT
  fi
}

rollback_runtime(){
  local rc=$1
  trap - EXIT ERR
  if (( rc == 0 )); then return; fi
  echo '更新失败，正在恢复上一次运行的应用和 Caddy 镜像。不会重置源码或覆盖数据库。' >&2
  docker_local image tag "$old_app" kosmoyonder-portfolio:local
  docker_local image tag "$old_edge" "$KOSMO_CADDY_IMAGE"
  if [[ "$old_revision" =~ ^[a-f0-9]{40,64}$ ]]; then
    printf '%s\n' "$old_revision" > "$STATE/active-source-commit"
  fi
  if [[ "$cutover" == true ]]; then
    up_local portfolio caddy || { echo '自动回退失败，请检查容器日志及部署配置。' >&2; exit "$rc"; }
    gateway_call apply || { echo '旧镜像已启动，网关应用失败。' >&2; exit "$rc"; }
    echo '原镜像容器健康检查已通过，公网状态仍需核验。' >&2
  fi
  exit "$rc"
}
