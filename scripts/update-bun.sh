#!/usr/bin/env bash
# Update a host-installed Utterlog instance, rebuild it with Bun, and restart systemd.
set -Eeuo pipefail

RUNTIME_REQUEST=0
for arg in "$@"; do
  case "$arg" in
    --runtime) RUNTIME_REQUEST=1 ;;
    -h|--help)
      printf '%s\n' \
        'Usage: sudo bash scripts/update-bun.sh [--runtime]' \
        '' \
        'Builds the next version separately, verifies the running site, and rolls back on failure.' \
        'Set UTTERLOG_UPDATE_TAG to select a release when installed from a tag.'
      exit 0
      ;;
    *) printf 'Unknown argument: %s\n' "$arg" >&2; exit 2 ;;
  esac
done

ROOT="${UTTERLOG_INSTALL_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"

env_value() {
  local key="$1" fallback="$2" value=""
  if [ -f "$ROOT/.env" ]; then
    value="$(sed -n "s/^${key}=//p" "$ROOT/.env" | tail -1 | tr -d '\r' | sed 's/^['\"'\'']//;s/['\"'\'']$//')"
  fi
  printf '%s' "${value:-$fallback}"
}

SERVICE="${UTTERLOG_SERVICE:-$(env_value UTTERLOG_SERVICE utterlog-app)}"
APP_USER="${UTTERLOG_SERVICE_USER:-$(env_value UTTERLOG_SERVICE_USER utterlog)}"
# chown 要的是「用户:组」，组名取不到就退回同名组。
#
# 这行必须在任何 chown 之前定义：它原来定义在脚本后半段（切换产物之后），
# 而前半段建暂存目录时已经在 chown 了 —— 脚本开头是 `set -u`，用到一个
# 还没定义的变量就直接中断，整个升级失败。表现是日志里一句
# 「APP_GROUP: unbound variable」，然后升级看起来毫无动静。
APP_GROUP="${UTTERLOG_SERVICE_GROUP:-$(id -gn "$APP_USER" 2>/dev/null || echo "$APP_USER")}"
BUN_BIN="${UTTERLOG_BUN_BIN:-$(command -v bun || true)}"
REQUEST_FILE="${UTTERLOG_UPDATE_REQUEST_FILE:-$(env_value UTTERLOG_UPDATE_REQUEST_FILE "$ROOT/.runtime/update.request")}"
# 升级日志不写发布目录：那里是代码，不是日志的归宿；写进去的话，
# 它既不在 rsync 范围内、也不会被任何清理规则碰到，只会一直长。
LOG_FILE="${UTTERLOG_UPDATE_LOG:-/var/log/utterlog/upgrade.log}"
# 机器可读的结果文件：升级成功 / 版本没变 / 回滚成功 / 回滚失败。
# 日志是给人看的，文案一改就断；这个文件给脚本和测试读，
# 断言它而不是断言日志里的某句话。
RESULT_FILE="${UTTERLOG_UPDATE_RESULT_FILE:-$ROOT/.runtime/last-update.result}"
# 发布流程写下的提交号文件：应用启动时读它，就知道自己跑的是哪个提交。
#
# 应用不再自己去跑 git rev-parse —— 生产上的 .git 归 root:root，服务用户
# 读不了 git（git 会报 dubious ownership），提交号会一直是空串，
# 而健康检查正是拿这个字段跟目标提交比对（详见
# app/start/src/backend/release-commit.ts）。
RELEASE_COMMIT_FILE="${UTTERLOG_RELEASE_COMMIT_FILE:-$ROOT/.runtime/release.commit}"
LOCK_FILE="${UTTERLOG_UPDATE_LOCK:-$ROOT/.runtime/update.lock}"

case "$SERVICE" in (*[!a-zA-Z0-9_.@-]*|'') printf 'Invalid systemd service name: %s\n' "$SERVICE" >&2; exit 1 ;; esac
case "$APP_USER" in (*[!a-zA-Z0-9_-]*|'') printf 'Invalid service user: %s\n' "$APP_USER" >&2; exit 1 ;; esac

[ -n "$BUN_BIN" ] && [ -x "$BUN_BIN" ] || { printf 'Bun executable not found. Set UTTERLOG_BUN_BIN.\n' >&2; exit 1; }
[ -d "$ROOT/.git" ] || { printf 'Utterlog install is not a Git checkout: %s\n' "$ROOT" >&2; exit 1; }

mkdir -p "$ROOT/.runtime" "$(dirname "$REQUEST_FILE")" "$(dirname "$LOCK_FILE")"
mkdir -p "$(dirname "$RESULT_FILE")" 2>/dev/null || true
# 日志目录没权限就退回安装目录里的 .runtime —— 宁可位置不标准，也不能没有日志。
if ! mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || ! touch "$LOG_FILE" 2>/dev/null; then
  LOG_FILE="$ROOT/.runtime/upgrade.log"
  mkdir -p "$(dirname "$LOG_FILE")"
  touch "$LOG_FILE"
fi

exec 9>"$LOCK_FILE"
flock -n 9 || { printf 'Another Utterlog update is already running.\n' >&2; exit 1; }
# 退出时主动解锁。
#
# 锁本来是靠「持有 fd 的进程退出、fd 自动关闭」释放的，但脚本退出前还会
# 拉起后台进程（systemd 起的站点、以及测试里替身 systemctl 起的服务进程），
# 它们继承了这个 fd —— 同一个打开的文件描述被父子进程共用，锁就一直被
# 占着。紧接着的下一次升级会被自己的残留锁挡住，报
# 「Another Utterlog update is already running.」。
trap 'flock -u 9 2>/dev/null || true' EXIT
rm -f "$REQUEST_FILE"

exec > >(tee -a "$LOG_FILE") 2>&1

ts() { date '+%Y/%m/%d %H:%M:%S'; }
log() { printf '%s %s\n' "$(ts)" "$*"; }

# 写下机器可读的结果：result=updated|up_to_date|rolled_back|rollback_failed|failed
# 先写临时文件再改名，避免读到写了一半的内容。
write_result() {
  local state="$1" tmp=""
  tmp="$(mktemp "${RESULT_FILE}.XXXXXX" 2>/dev/null || true)"
  if [ -n "$tmp" ] && printf 'result=%s\n' "$state" > "$tmp" 2>/dev/null; then
    mv -f "$tmp" "$RESULT_FILE" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
  else
    rm -f "$tmp" 2>/dev/null || true
  fi
  return 0
}

app_home() {
  getent passwd "$APP_USER" 2>/dev/null | cut -d: -f6
}

# 写下「运行中的代码对应哪个提交」。应用启动时读这个文件，
# 升级脚本的健康检查再拿它跟目标提交比对 —— 两边对不上就是没换成新版本。
#
# 先写临时文件再改名：应用可能正在读它，半截内容会读出一个错提交号。
write_release_commit() {
  local rev="$1" tmp="" dir=""
  [ -n "$rev" ] || return 0
  dir="$(dirname "$RELEASE_COMMIT_FILE")"
  mkdir -p "$dir" 2>/dev/null || true
  tmp="$(mktemp "${RELEASE_COMMIT_FILE}.XXXXXX" 2>/dev/null || true)"
  if [ -n "$tmp" ] && printf '%s\n' "$rev" > "$tmp" 2>/dev/null; then
    mv -f "$tmp" "$RELEASE_COMMIT_FILE" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
    # 应用是以服务用户的身份读它：目录要能穿过、文件要能读。
    chown "$APP_USER:$APP_GROUP" "$dir" 2>/dev/null || chmod 755 "$dir" 2>/dev/null || true
    chmod 644 "$RELEASE_COMMIT_FILE" 2>/dev/null || true
    chown "$APP_USER:$APP_GROUP" "$RELEASE_COMMIT_FILE" 2>/dev/null || true
  else
    rm -f "$tmp" 2>/dev/null || true
  fi
  return 0
}

# 只留最新一份上一版快照：每次升级都把整份产物（node_modules 加 dist，
# 几百 MB）存一份，回退过的那些留在盘上只会越堆越多。
cleanup_previous_snapshots() {
  local keep="${1:-}"
  local old=""
  for old in "$ROOT"/.runtime/previous.*; do
    [ -d "$old" ] || continue
    [ "$old" = "$keep" ] && continue
    run_as_app rm -rf -- "$old" 2>/dev/null || true
  done
}

run_as_app() {
  if [ "$(id -u)" -eq 0 ] && [ "$APP_USER" != root ] && id "$APP_USER" >/dev/null 2>&1; then
    runuser -u "$APP_USER" -- env \
      HOME="$(app_home)" \
      PATH="$(dirname "$BUN_BIN"):/usr/local/bin:/usr/bin:/bin" \
      "$@"
  else
    "$@"
  fi
}

ARTIFACTS=(node_modules app/start/node_modules app/admin/node_modules app/start/dist app/admin/dist)
SWITCHED=()
STAGE=""
PREVIOUS=""
SWITCHING=0
OLD_REV=""
PORT_VALUE="$(env_value PORT 9260)"
HOST_URL="http://127.0.0.1:${PORT_VALUE}"
ATTEMPTS="${UTTERLOG_HEALTH_ATTEMPTS:-60}"

systemd() {
  if [ "$(id -u)" -eq 0 ]; then
    systemctl "$@" "$SERVICE" 9>&-
  else
    sudo systemctl "$@" "$SERVICE" 9>&-
  fi
}

cleanup_stage() {
  if [ -n "$STAGE" ]; then
    git worktree remove --force "$STAGE" >/dev/null 2>&1 || true
  fi
}

failed() {
  local code="$1" path rollback_ok=1
  trap - ERR
  trap '' INT TERM
  set +e
  if [ "$SWITCHING" -eq 1 ]; then
    log "恢复上一版本 [$OLD_REV]"
    if systemd stop; then
      # 先试 --keep（不丢本地改动），失败再退到 --hard。
      #
      # --keep 有一道额外检查：凡是「当前提交」与「目标提交」之间有差异的文件，
      # 工作树里的那份必须跟索引一致，否则它不敢动，直接报
      # 「Entry ... not uptodate. Cannot merge.」。发布目录是受管目录，
      # 里面的文件按 git 说的算就行 —— 回滚要是被这种记账问题卡住，
      # 线上就停在「升级了一半、也没退回去」的状态，比回滚本身更糟。
      git reset --keep "$OLD_REV" 2>/dev/null || git reset --hard "$OLD_REV" || rollback_ok=0
      # 回退后的代码对应上一版提交：先把提交号改回去，服务起来才报得出它。
      write_release_commit "$OLD_REV"
      for path in "${SWITCHED[@]}"; do
        if [ -e "$ROOT/$path" ] || [ -L "$ROOT/$path" ]; then
          run_as_app mkdir -p "$STAGE/$(dirname "$path")"
          run_as_app mv "$ROOT/$path" "$STAGE/$path" || rollback_ok=0
        fi
        if [ -e "$PREVIOUS/$path" ] || [ -L "$PREVIOUS/$path" ]; then
          run_as_app mv "$PREVIOUS/$path" "$ROOT/$path" || rollback_ok=0
        fi
      done
      systemd start || rollback_ok=0
      # 回退的校验分两层：先按提交号验（证明跑的是上一版），验不上再退回
      # 只验「站点是不是恢复了」。
      #
      # 之所以要有第二层：健康接口整个坏掉的时候，不能因为它就判「回退未完成」——
      # 线上明明已经回到上一版、站点也起来了，却报一个让人以为要手工救场的结论，
      # 比真实情况更糟。
      if ! bash "$CHECK_HOST" "$HOST_URL" "$BUN_BIN" "$OLD_REV"; then
        log '提交号没验上，退回只验站点是否恢复'
        for attempt in $(seq 1 "$ATTEMPTS"); do
          if bash "$CHECK_HOST" "$HOST_URL" "$BUN_BIN"; then break; fi
          if [ "$attempt" -eq "$ATTEMPTS" ]; then rollback_ok=0; else sleep 2; fi
        done
      fi
    else
      rollback_ok=0
    fi
    if [ "$rollback_ok" -eq 1 ]; then
      log '上一版本已恢复'
      write_result rolled_back
      cleanup_previous_snapshots "$PREVIOUS"
    else
      log "ERROR 自动回退未完成，上一版本产物保存在 $PREVIOUS"
      write_result rollback_failed
    fi
  else
    write_result failed
  fi
  if [ "$rollback_ok" -eq 1 ]; then cleanup_stage; fi
  rm -f "$REQUEST_FILE"
  log "ERROR 更新任务失败（exit=$code）"
  log '升级应用 [Utterlog] 失败 [TASK-END]'
  exit "$code"
}

cd "$ROOT"
trap 'failed $?' ERR
trap 'failed 130' INT
trap 'failed 143' TERM
log '升级应用 [Utterlog] 任务开始 [START]'
log "安装目录 [$ROOT]"
log "Bun [$($BUN_BIN --version)]"

case "$ATTEMPTS" in (*[!0-9]*|''|0) log 'ERROR invalid UTTERLOG_HEALTH_ATTEMPTS'; false ;; esac
OLD_REV="$(git rev-parse HEAD)"
BRANCH="$(git symbolic-ref --quiet --short HEAD || true)"

# 源码树可能带着另一条发布路径写进来的改动（rsync 部署把本地工作树的内容
# 同步进了同一个目录）。这条路径本来就是「以远端为准」的更新，所以这里
# 不再拒绝执行 —— 原来直接报错退出，等于 rsync 部署一次就废掉一次
# 一键升级，而且报错信息对使用者毫无意义（他没改任何东西）。
# 先把工作树还原到当前版本，后面的快进合并才有干净的起点。
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  log '工作树有另一条发布路径留下的改动，先还原到当前版本'
  git reset --hard "$OLD_REV"
fi

if [ -n "$BRANCH" ]; then
  git fetch origin "$BRANCH"
  NEW_REV="$(git rev-parse FETCH_HEAD)"
  git merge-base --is-ancestor "$OLD_REV" "$NEW_REV"
else
  TAG="${UTTERLOG_UPDATE_TAG:-}"
  if [ -z "$TAG" ]; then
    TAG="$(curl -fsS --max-time 20 https://api.github.com/repos/utterlog/utterlog/releases/latest | "$BUN_BIN" -e '
      const release = await Bun.stdin.json();
      if (!release.assets?.some((asset) => asset.name === "install.sh")) process.exit(1);
      console.log(release.tag_name);
    ')"
  fi
  [[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { log 'ERROR 无效的发布版本'; false; }
  git fetch origin "refs/tags/$TAG"
  NEW_REV="$(git rev-parse 'FETCH_HEAD^{commit}')"
fi

# 版本没变就别重跑一遍：装依赖 + 编译 + 验证 + 切产物 + 重启，
# 全套下来几分钟，最后产物和现在跑的一模一样，还留下一份几百 MB 的快照。
if [ "$NEW_REV" = "$OLD_REV" ]; then
  log "源码版本未变 [${OLD_REV:0:12}]，跳过构建与重启"
  trap - ERR INT TERM
  # 提交号文件补齐：装完就没再重启过服务，文件里是旧的提交号时，
  # 下一个读它的人（比如后台的版本显示）会拿到对不上的值。
  write_release_commit "$OLD_REV"
  write_result up_to_date
  log '升级应用 [Utterlog] 成功 [TASK-END]'
  if [ "$RUNTIME_REQUEST" -eq 0 ]; then
    printf 'Utterlog is already up to date.\n'
  fi
  exit 0
fi

log "源码版本 [${OLD_REV:0:12} -> ${NEW_REV:0:12}]"

STAGE="$(mktemp -d "$ROOT/.runtime/build.XXXXXX")"
# git 操作一律以 root 跑：.git 目录不再交给服务用户，
# 服务用户能写 .git 就等于能往 .git/hooks 里塞东西。
git worktree add --detach "$STAGE" "$NEW_REV"
# 构建目录交给服务用户 —— 装依赖、跑构建都以服务用户的身份进行。
chown -R "$APP_USER:$APP_GROUP" "$STAGE"
log '在独立目录安装依赖、构建和验证'
(cd "$STAGE" && run_as_app "$BUN_BIN" install --frozen-lockfile && \
  run_as_app env UTTERLOG_INTEGRATION_DB=0 UTTERLOG_RESTORE_INTEGRATION_DB=0 "$BUN_BIN" run verify) || failed $?
for path in "${ARTIFACTS[@]}"; do [ -d "$STAGE/$path" ]; done

PREVIOUS="$(mktemp -d "$ROOT/.runtime/previous.XXXXXX")"
chown -R "$APP_USER:$APP_GROUP" "$PREVIOUS"
CHECK_HOST="$PREVIOUS/check-host.sh"
run_as_app cp "$STAGE/scripts/check-host.sh" "$CHECK_HOST"
printf '%s\n' "$OLD_REV" > "$PREVIOUS/commit"
SWITCHING=1
systemd stop
if [ -n "$BRANCH" ]; then
  git merge --ff-only "$NEW_REV"
else
  git checkout --detach "$NEW_REV"
fi
for path in "${ARTIFACTS[@]}"; do
  run_as_app mkdir -p "$PREVIOUS/$(dirname "$path")"
  if [ -e "$ROOT/$path" ] || [ -L "$ROOT/$path" ]; then
    run_as_app mv "$ROOT/$path" "$PREVIOUS/$path"
  fi
  SWITCHED+=("$path")
  run_as_app mv "$STAGE/$path" "$ROOT/$path"
done

# git 的快进合并是以 root 身份改写工作树文件的（脚本本身由 systemd 以 root
# 跑），改完的文件就归 root 了 —— 服务用户 utterlog 随即失去对
# package.json / bun.lock 的写权限，而下一次部署的第 2 步正是以 utterlog
# 身份跑 bun install，写不进去就直接失败。这里把属主整回来。
#
# .git 与 .env 除外：服务用户能写 .git 就等于能往 .git/hooks 里塞东西，
# 下一次以 root 跑的 git 操作会把它当钩子执行。
# （APP_GROUP 在脚本开头就定义好了 —— 见那处的说明。）
find "$ROOT" -mindepth 1 -maxdepth 1 \
  ! -name '.git' ! -name '.env' \
  -exec chown -R "$APP_USER:$APP_GROUP" {} + 2>/dev/null || true

# 告诉应用「你现在跑的是哪个提交」：健康检查要拿这个值跟目标提交比对，
# 比对不上就一直判失败，最后每次升级都回退。
write_release_commit "$NEW_REV"

systemd start

log "等待数据库、运行版本、首页和后台通过检查 [$HOST_URL]"
for attempt in $(seq 1 "$ATTEMPTS"); do
  if bash "$CHECK_HOST" "$HOST_URL" "$BUN_BIN" "$NEW_REV"; then break; fi
  if [ "$attempt" -eq "$ATTEMPTS" ]; then
    log "ERROR 健康检查超时，请查看 journalctl -u $SERVICE -n 100"
    false
  fi
  sleep 2
done

SWITCHING=0
cleanup_stage
trap - ERR INT TERM
write_result updated
# 只留最近一份上一版快照，更早的那些删掉。
cleanup_previous_snapshots "$PREVIOUS"
log "当前源码 [$NEW_REV]"
log '升级应用 [Utterlog] 成功 [TASK-END]'

if [ "$RUNTIME_REQUEST" -eq 0 ]; then
  printf 'Utterlog updated successfully.\n'
fi
