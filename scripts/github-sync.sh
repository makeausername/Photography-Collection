#!/usr/bin/env bash
# Functions are also exercised against disposable local Git remotes in tests.
github_sync(){
  local root=$1 expected=$2 branch=${3:-main} origin current target previous dirty tracked
  [[ -d "$root/.git" ]] || { printf '%s\n' '此目录不是 Git 克隆，不能自动更新。请使用 GitHub 安装方式，并按文档迁移旧数据。' >&2; return 1; }
  origin=$(git -C "$root" remote get-url origin) || return 1
  [[ "$origin" == "$expected" ]] || { printf '%s\n' 'origin 与预期仓库不一致，已停止更新。' >&2; return 1; }
  current=$(git -C "$root" symbolic-ref --quiet --short HEAD) || { printf '%s\n' '当前不是分支检出，已停止更新。' >&2; return 1; }
  [[ "$current" == "$branch" ]] || { printf '请在 %s 分支更新，当前分支未被修改。\n' "$branch" >&2; return 1; }
  dirty=$(git -C "$root" status --porcelain --untracked-files=normal) || return 1
  [[ -z "$dirty" ]] || { printf '%s\n' '服务器源码存在本地修改或未跟踪文件，已停止更新。请先备份并处理修改；不会强制覆盖。' >&2; return 1; }
  tracked=$(git -C "$root" ls-files -- .deployment .env) || return 1
  [[ -z "$tracked" ]] || { printf '%s\n' '私密配置目录被 Git 跟踪，已停止更新。' >&2; return 1; }
  previous=$(git -C "$root" rev-parse HEAD) || return 1
  local upstream=origin attempt
  if [[ -n "${KOSMO_OFFLINE_DIR:-}" ]]; then
    upstream="$KOSMO_OFFLINE_DIR/source.bundle"
    git -C "$root" bundle verify "$upstream" >/dev/null || return 1
  fi
  for attempt in 1 2 3; do
    if GIT_TERMINAL_PROMPT=0 git -C "$root" -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=45 fetch --no-tags "$upstream" "refs/heads/$branch:refs/remotes/origin/$branch"; then break; fi
    [[ "$upstream" == origin && $attempt -lt 3 ]] || { echo '无法获取源码，保留原站。可检查 GitHub 网络或使用离线包。' >&2; return 1; }
    sleep 3
  done
  target=$(git -C "$root" rev-parse "refs/remotes/origin/$branch") || return 1
  if [[ -n "${KOSMO_OFFLINE_DIR:-}" && "$target" != "$(cat "$KOSMO_OFFLINE_DIR/revision")" ]]; then
    echo '离线源码与镜像版本不一致，停止更新。' >&2; return 1
  fi
  git -C "$root" merge-base --is-ancestor "$previous" "$target" || { printf '%s\n' '本地与 GitHub 历史分叉或本地有额外提交，未合并、未重置。' >&2; return 1; }
  # Do not allow a remote commit to overwrite ignored server data.
  tracked=$(git -C "$root" ls-tree -r --name-only "$target" -- .deployment .env) || return 1
  [[ -z "$tracked" ]] || { printf '%s\n' '远端提交包含私密运行目录，拒绝更新。' >&2; return 1; }
  printf '源码版本：%s → %s\n' "$previous" "$target"
  git -C "$root" merge --ff-only "$target" || return 1
  printf '%s\n' "$previous" > "$root/.deployment/previous-source-commit"
  printf '%s\n' "$target" > "$root/.deployment/current-source-commit"
}
