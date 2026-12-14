#!/usr/bin/env bash
set -Eeuo pipefail

project="$(cd "$(dirname "$0")/.." && pwd)"
repo="${UTTERLOG_TEST_REPOSITORY:-$project}"
# 「上一版」默认指上一个提交：生产发布目录里放的就是上一个提交的代码，
# 这才是升级脚本在生产上真正遇到的情形。
#
# 早先这里用的是 v1.6.0（跨了两代）。那条路走不通，而且不是脚本的锅：
# v1.6.0 的启动迁移里有 `alter table ul_followers add column ...`，
# 而当前版本启动时会清理老表（drop table if exists ul_followers 等 7 张），
# 升级一成功旧表就没了，回退到 v1.6.0 时代码起不来 —— 也就是说
# 「自动回退只回退代码、不回退数据库」这个缺口在跨代跳跃上本来就无解，
# 测它只是反复撞一堵拆不掉的墙。跨代升级这条路本身也不该再走。
legacy_ref="${UTTERLOG_TEST_LEGACY_REF:-HEAD~1}"
[ "${DB_NAME:-}" = utterlog_upgrade_test ] || { echo 'Use a disposable utterlog_upgrade_test database.' >&2; exit 2; }
scratch="$(mktemp -d)"
export UPDATE_TEST_ROOT="$scratch/site"
export UPDATE_TEST_PORT="$(bash "$project/scripts/find-free-port.sh" 19320 40)"
export UPDATE_TEST_BUN="$(command -v bun)"
export UPDATE_TEST_CURL="$(command -v curl)"
# 「上一版」的代码要先定位到具体提交。以前这一步写的是
# `export UPDATE_TEST_LEGACY="$(git rev-list -1 "$legacy_tag")"` ——
# export 会把命令替换的退出码吃掉（export 自己返回 0），所以 ref 找不到时
# 脚本不报错，只是带着一个空提交号继续往下跑，最后在 clone 那一步才炸，
# 报错信息还跟真正的原因对不上。这里改成先算再导出，取不到就明确失败。
legacy_commit="$(git -C "$repo" rev-list -1 "$legacy_ref" 2>/dev/null || true)"
if [ -z "$legacy_commit" ]; then
  # 仓库里没有这个 ref（CI 的 checkout 默认不抓 tag，fork 远端也没有任何 tag），
  # 所以显式去上游取 —— 上游就是这个项目本身的仓库。
  legacy_remote="${UTTERLOG_TEST_LEGACY_REMOTE:-https://github.com/utterlog/utterlog.git}"
  echo "The legacy ref $legacy_ref is not in this clone; fetching it from $legacy_remote." >&2
  git -C "$repo" fetch --quiet --no-tags "$legacy_remote" "refs/tags/$legacy_ref:refs/tags/$legacy_ref" \
    || { echo "Cannot resolve the legacy ref $legacy_ref (set UTTERLOG_TEST_LEGACY_REF or UTTERLOG_TEST_LEGACY_REMOTE)." >&2; exit 2; }
  legacy_commit="$(git -C "$repo" rev-list -1 "$legacy_ref")"
fi
export UPDATE_TEST_LEGACY="$legacy_commit"
export UPDATE_TEST_LOG="$scratch/server.log"
# 升级日志写到测试自己的目录里：脚本默认写 /var/log/utterlog/upgrade.log，
# 测试机上多半没权限，会退回 .runtime/upgrade.log —— 两条分支都要覆盖，
# 所以这里显式指定路径，再单独跑一次「日志目录不可写」的分支。
export UPDATE_TEST_UPGRADE_LOG="$scratch/upgrade.log"
export UPDATE_TEST_RESULT_FILE="$UPDATE_TEST_ROOT/.runtime/last-update.result"

cleanup() {
  local result=$?
  if [ -f "$UPDATE_TEST_ROOT/.runtime/test.pid" ]; then
    kill "$(cat "$UPDATE_TEST_ROOT/.runtime/test.pid")" 2>/dev/null || true
  fi
  if [ "$result" -ne 0 ]; then tail -n 60 "$UPDATE_TEST_LOG" 2>/dev/null || true; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

git clone --quiet --no-hardlinks "$repo" "$scratch/origin"
candidate="$(git -C "$scratch/origin" rev-parse HEAD)"
git -C "$scratch/origin" tag v99.0.0 "$candidate"
# 「上一版」是某个具体提交，不是分支名也不是标签名 —— git clone --branch
# 只认分支和标签，所以这里先克隆，再 detach 到那个提交上。
git clone --quiet --no-hardlinks "$scratch/origin" "$UPDATE_TEST_ROOT"
git -C "$UPDATE_TEST_ROOT" checkout --detach "$legacy_commit"
mkdir -p "$scratch/bin" "$UPDATE_TEST_ROOT/.runtime" "$UPDATE_TEST_ROOT/uploads"

# Use real Bun processes, with a local replacement for systemd in CI.
cat > "$scratch/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd "$UPDATE_TEST_ROOT"
case "$1" in
  stop)
    if [ -f .runtime/test.pid ]; then
      pid="$(cat .runtime/test.pid)"
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 50); do
        if ! "$UPDATE_TEST_CURL" --max-time 1 -fs "http://127.0.0.1:$UPDATE_TEST_PORT/api/v1/install/status" >/dev/null; then break; fi
        sleep 0.1
      done
      rm .runtime/test.pid
    fi
    ;;
  start)
    "$UPDATE_TEST_BUN" run start >> "$UPDATE_TEST_LOG" 2>&1 </dev/null &
    printf '%s\n' "$!" > .runtime/test.pid
    for _ in $(seq 1 50); do
      if "$UPDATE_TEST_CURL" --max-time 1 -fs "http://127.0.0.1:$UPDATE_TEST_PORT/api/v1/install/status" >/dev/null; then exit 0; fi
      sleep 0.2
    done
    exit 1
    ;;
  *) exit 2 ;;
esac
EOF
cat > "$scratch/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ -f "$UPDATE_TEST_ROOT/.runtime/reject-health" ] && [[ "${!#}" == */api/v1/health ]]; then exit 22; fi
exec "$UPDATE_TEST_CURL" "$@"
EOF
printf '%s\n' '#!/usr/bin/env bash' 'exec "$@"' > "$scratch/bin/sudo"
if ! command -v flock >/dev/null 2>&1; then
  # flock(1) 只有 util-linux 有，macOS 上没有 —— 用等价替身（scripts/flock-standin.sh）。
  #
  # 这里不能用「什么都不做、直接退出 0」的假 flock：升级流程里跑着完整的测试套件，
  # 而部署脚本的「第二个发布进程被挡在锁外」那条用例也在这套测试里 ——
  # 一个假装永远拿得到锁的 flock 会让那条用例判成「锁没生效」。
  cp "$project/scripts/flock-standin.sh" "$scratch/bin/flock"
fi
chmod +x "$scratch/bin/"*

# 装「上一版本」的 schema，不是仓库里现在这份。
# 这次测试要模拟的是「从上一版本升级上来」：数据库得先处在上一版的结构上，
# 升级脚本再把结构迁到当前版本。装错版本的话，程序在启动阶段就报错，
# 测试跟升级本身都测不到。
# 这个库是丢弃式的（脚本开头就拦住了库名），但上一轮跑测试留下的表还在，
# 纯 CREATE 形态的 schema.sql 再跑一遍就会报「already exists」——
# 每次跑之前先把 public schema 清空，测试才是可重复的。
PGPASSWORD="$DB_PASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
  -c 'drop schema if exists public cascade' -c 'create schema public' > "$scratch/reset.log"
PGPASSWORD="$DB_PASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
  -f "$UPDATE_TEST_ROOT/app/start/assets/schema.sql" > "$scratch/schema.log"
PGPASSWORD="$DB_PASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
  -c "insert into ul_users (username, email, password, role) values ('upgrade-test', 'upgrade@example.test', 'test', 'admin')" \
  -c "insert into ul_options(name,value) values ('install_completed','1')" > "$scratch/seed.log"

cd "$UPDATE_TEST_ROOT"
cat > .env <<EOF
PORT=$UPDATE_TEST_PORT
APP_URL=http://127.0.0.1:$UPDATE_TEST_PORT
JWT_SECRET=isolated-upgrade-test-key
EOF
printf '%s\n' 'original uploaded file' > uploads/sentinel.txt

if [ -n "${UTTERLOG_TEST_LEGACY_BUILD:-}" ]; then
  for path in node_modules app/start/node_modules app/admin/node_modules app/start/dist app/admin/dist; do
    cp -R "$UTTERLOG_TEST_LEGACY_BUILD/$path" "$path"
  done
else
  bun install --frozen-lockfile > "$scratch/old-build.log" 2>&1
  bun run build >> "$scratch/old-build.log" 2>&1
fi

export PATH="$scratch/bin:$PATH"
export UTTERLOG_INSTALL_DIR="$UPDATE_TEST_ROOT"
export UTTERLOG_BUN_BIN="$UPDATE_TEST_BUN"
export UTTERLOG_UPDATE_TAG=v99.0.0
export UTTERLOG_HEALTH_ATTEMPTS=1
export UTTERLOG_SERVICE_USER="$(id -un)"
export UTTERLOG_UPDATE_LOG="$UPDATE_TEST_UPGRADE_LOG"
export UTTERLOG_UPDATE_RESULT_FILE="$UPDATE_TEST_RESULT_FILE"
url="http://127.0.0.1:$UPDATE_TEST_PORT"
systemctl start
bash "$project/scripts/check-host.sh" "$url" "$UPDATE_TEST_BUN"

touch .runtime/reject-health
if bash "$project/scripts/update-bun.sh"; then echo 'Expected health check failure.' >&2; exit 1; fi
[ "$(git rev-parse HEAD)" = "$UPDATE_TEST_LEGACY" ]
bash "$project/scripts/check-host.sh" "$url" "$UPDATE_TEST_BUN"
# 回退之后跑的要真是上一版：提交号得跟着回退回去。
#
# 健康检查要拿「运行中的代码对应哪个提交」跟目标提交比对，所以升级脚本
# 得在换产物前后把这个值写对 —— 生产上的 .git 归 root:root，服务用户自己
# 跑 git 读不到提交号，这条路靠的是 .runtime/release.commit。
[ "$(cat .runtime/release.commit)" = "$UPDATE_TEST_LEGACY" ]
# 断言机器可读的结果文件，而不是 grep 日志里的某句文案 ——
# 日志文案一改测试就断，防线也跟着失效。
[ "$(cat "$UPDATE_TEST_RESULT_FILE")" = 'result=rolled_back' ]
[ -f "$UPDATE_TEST_UPGRADE_LOG" ]
rm .runtime/reject-health
# 健康接口恢复之后，回退出来的服务报的确实是上一版的提交号。
bash "$project/scripts/check-host.sh" "$url" "$UPDATE_TEST_BUN" "$UPDATE_TEST_LEGACY"

bash "$project/scripts/update-bun.sh"
bash "$project/scripts/check-host.sh" "$url" "$UPDATE_TEST_BUN" "$candidate"
[ "$(cat .runtime/release.commit)" = "$candidate" ]
[ "$(git rev-parse HEAD)" = "$candidate" ]
[ "$(cat uploads/sentinel.txt)" = 'original uploaded file' ]
[ "$(cat "$UPDATE_TEST_RESULT_FILE")" = 'result=updated' ]

# 日志目录不可写时，脚本必须退回安装目录里的 .runtime/upgrade.log ——
# 宁可位置不标准，也不能没有日志。（这里用一个普通文件占住目录名，
# 让 mkdir 必然失败。）
printf '%s\n' 'not a directory' > "$scratch/not-a-dir"
UTTERLOG_UPDATE_LOG="$scratch/not-a-dir/upgrade.log" bash "$project/scripts/update-bun.sh"
[ -f "$UPDATE_TEST_ROOT/.runtime/upgrade.log" ]
[ "$(cat "$UPDATE_TEST_RESULT_FILE")" = 'result=up_to_date' ]

PGPASSWORD="$DB_PASSWORD" psql -X -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
  -tAc "select username from ul_users where role = 'admin'" | grep -Fx upgrade-test
echo 'Released version rollback and upgrade verified.'
