#!/usr/bin/env bash
# ============================================================
# Utterlog 远程部署（Bun + systemd）
# ------------------------------------------------------------
#   本地构建 dist → rsync 源码+dist 到服务器 → 服务器 bun install
#   → 重启 systemd 服务 → 健康检查。
#
#   运行时（示例拓扑）：
#     - app  = systemd `utterlog-app`，host Bun 跑 app/start/src/backend/index.ts
#              监听 .env 里的 HOST/PORT（默认 127.0.0.1:9260）
#     - db   = host PostgreSQL 19（.env 里 DB_HOST=127.0.0.1 DB_PORT=5432）
#     - 对外 = 反代（如 Caddy/Nginx）→ 本机 Bun 端口
#
#   用法：
#     bash scripts/deploy-utterlog-bun.sh                # 构建+部署
#     bash scripts/deploy-utterlog-bun.sh --skip-tests   # 跳过 server tests
#     bash scripts/deploy-utterlog-bun.sh --no-build     # 只 rsync+重启（复用已有 dist）
#                                                      # 仅限「源码没动」时用；源码改过会被构建戳拦下
#     bash scripts/deploy-utterlog-bun.sh --dry-run      # 只做本地校验
#
#   环境变量（必填 / 可覆盖）：
#     UTTERLOG_DEPLOY_HOST  必填，无默认值（部署服务器 IP/域名）
#     UTTERLOG_DEPLOY_USER  默认 root
#     UTTERLOG_DEPLOY_PATH  必填，无默认值（服务器上的部署目录）
#     UTTERLOG_SERVICE      默认 utterlog-app
#     UTTERLOG_REMOTE_BUN   默认 /opt/bun/bin/bun
#     UTTERLOG_REMOTE_PORT  可选；默认读取服务器 .env 的 PORT
#     UTTERLOG_SSH_KEY      必填，无默认值（SSH 私钥路径）
#     UTTERLOG_APP_URL      必填，无默认值（如 https://your-domain.com，用于部署完成提示）
# ============================================================
set -euo pipefail

SKIP_TESTS=0
BUILD=1
DRY_RUN=0
usage() {
  sed -n '3,34p' "$0" | sed 's/^# \{0,1\}//'
}
for arg in "$@"; do
  case "$arg" in
    --skip-tests) SKIP_TESTS=1 ;;
    --no-build)   BUILD=0 ;;
    --dry-run)    DRY_RUN=1 ;;
    --no-push|--allow-dirty) : ;; # 兼容旧入口；此流程不执行 git push
    -h|--help)    usage; exit 0 ;;
    *) echo "未知参数: $arg（-h 看帮助）"; exit 1 ;;
  esac
done

HOST="${UTTERLOG_DEPLOY_HOST:?请设置 UTTERLOG_DEPLOY_HOST（部署服务器 IP/域名）}"
USER="${UTTERLOG_DEPLOY_USER:-root}"
REMOTE_PATH="${UTTERLOG_DEPLOY_PATH:?请设置 UTTERLOG_DEPLOY_PATH（服务器上的部署目录）}"
SERVICE="${UTTERLOG_SERVICE:-utterlog-app}"
REMOTE_BUN="${UTTERLOG_REMOTE_BUN:-/opt/bun/bin/bun}"
APP_URL="${UTTERLOG_APP_URL:?请设置 UTTERLOG_APP_URL（如 https://your-domain.com）}"

case "$USER" in (*[!a-zA-Z0-9_.-]*|'') echo "UTTERLOG_DEPLOY_USER 无效: $USER" >&2; exit 1 ;; esac
case "$HOST" in (*[!a-zA-Z0-9_.:-]*|'') echo "UTTERLOG_DEPLOY_HOST 无效: $HOST" >&2; exit 1 ;; esac
case "$REMOTE_PATH" in (/*) ;; (*) echo 'UTTERLOG_DEPLOY_PATH 必须是绝对路径' >&2; exit 1 ;; esac
case "$REMOTE_PATH" in (*[!a-zA-Z0-9_./-]*) echo "UTTERLOG_DEPLOY_PATH 含不支持的字符: $REMOTE_PATH" >&2; exit 1 ;; esac
case "$SERVICE" in (*[!a-zA-Z0-9_.@-]*|'') echo "UTTERLOG_SERVICE 无效: $SERVICE" >&2; exit 1 ;; esac
case "$REMOTE_BUN" in (/*) ;; (*) echo 'UTTERLOG_REMOTE_BUN 必须是绝对路径' >&2; exit 1 ;; esac
case "$REMOTE_BUN" in (*[!a-zA-Z0-9_./-]*) echo "UTTERLOG_REMOTE_BUN 含不支持的字符: $REMOTE_BUN" >&2; exit 1 ;; esac

C_B=$'\e[34;1m'; C_G=$'\e[32;1m'; C_Y=$'\e[33;1m'; C_R=$'\e[31;1m'; C_0=$'\e[0m'
log()  { printf "%s==>%s %s\n" "$C_B" "$C_0" "$*"; }
ok()   { printf "%s✓%s %s\n"  "$C_G" "$C_0" "$*"; }
warn() { printf "%s!%s %s\n"  "$C_Y" "$C_0" "$*"; }
err()  { printf "%s✗%s %s\n"  "$C_R" "$C_0" "$*" >&2; exit 1; }

resolve_ssh_key() {
  if [ -n "${UTTERLOG_SSH_KEY:-}" ] && [ -f "$UTTERLOG_SSH_KEY" ]; then echo "$UTTERLOG_SSH_KEY"; return; fi
  for c in "$HOME/.ssh/id_ed25519" "$HOME/.ssh/id_rsa"; do
    [ -f "$c" ] && { echo "$c"; return; }
  done
  err "找不到 SSH 私钥。设置 UTTERLOG_SSH_KEY 指向部署私钥"
}
SSH_KEY="$(resolve_ssh_key)"; chmod 600 "$SSH_KEY" 2>/dev/null || true
SSH=(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new "${USER}@${HOST}")
RSYNC_SSH="ssh -i $SSH_KEY -o StrictHostKeyChecking=accept-new"

# ============================================================
# 与后台「一键升级」共用一把发布锁
# ------------------------------------------------------------
# 两条发布路径动的是同一棵树（rsync 部署直接写发布目录，一键升级在同一个
# 目录里做 git fetch / merge / 切产物）。以前它们之间没有任何互斥，
# 实测出现过 5 分钟内先后动同一棵树的情况，后写的那次把前一次的状态搅乱。
#
# 这里让部署脚本持有一把与 update-bun.sh 同源的 flock
# （<发布目录>/.runtime/update.lock）：谁先拿到锁谁先做，另一边只能等。
#
# 持锁的办法是在服务器上起一个后台进程占着 fd 9，本地这边靠一个 FIFO
# 把它的标准输入吊住 —— 本地脚本结束时杀掉 ssh，远端那个 cat 立刻读到
# EOF、退出、锁随之释放。靠 sleep + SIGHUP 释放锁不可靠（远端进程不一定
# 收得到 SIGHUP），锁就会在服务器上挂到超时为止，把一键升级全挡住。
# ============================================================
LOCK_REL=".runtime/update.lock"
# 等锁的最长秒数：后台一键升级正在动同一棵树时要等它做完，
# 但不能无限等下去 —— 超过这个时间就当「有人卡住了」，本次部署中止。
LOCK_WAIT="${UTTERLOG_DEPLOY_LOCK_WAIT:-1800}"
LOCK_FIFO=""
LOCK_FIFO_PID=""
LOCK_HOLDER_PID=""
LOCK_OUT=""

release_lock() {
  if [ -n "$LOCK_HOLDER_PID" ]; then
    kill "$LOCK_HOLDER_PID" 2>/dev/null || true
    wait "$LOCK_HOLDER_PID" 2>/dev/null || true
    LOCK_HOLDER_PID=""
  fi
  if [ -n "$LOCK_FIFO_PID" ]; then
    kill "$LOCK_FIFO_PID" 2>/dev/null || true
    LOCK_FIFO_PID=""
  fi
  if [ -n "$LOCK_FIFO" ]; then
    rm -f "$LOCK_FIFO" 2>/dev/null || true
    LOCK_FIFO=""
  fi
  if [ -n "$LOCK_OUT" ]; then
    rm -f "$LOCK_OUT" 2>/dev/null || true
    LOCK_OUT=""
  fi
  return 0
}
trap release_lock EXIT INT TERM

acquire_lock() {
  LOCK_FIFO="$(mktemp -u "${TMPDIR:-/tmp}/utterlog-lock.XXXXXX")"
  mkfifo "$LOCK_FIFO" || { err "建锁用的 FIFO 失败"; }
  LOCK_OUT="$(mktemp "${TMPDIR:-/tmp}/utterlog-lock-out.XXXXXX")"
  # FIFO 的写端一直开着，ssh 的标准输入就不会 EOF。
  # `exec sleep` 是必须的：否则 bash 会把 sleep 派生成子进程，
  # 结束时 kill 掉的是外层 shell，sleep 变成孤儿继续跑着 —— 它还攥着
  # 脚本的 stdout 管道，于是调用方永远等不到 EOF（脚本早就退出了，
  # 管道却没关）。这里让它替换掉 shell 自己，并且不继承 stdout。
  ( exec 3>"$LOCK_FIFO"; exec sleep 86400 ) >/dev/null 2>&1 &
  LOCK_FIFO_PID=$!
  "${SSH[@]}" "mkdir -p '${REMOTE_PATH}/.runtime' && exec 9>'${REMOTE_PATH}/${LOCK_REL}' && \
    flock -w '${LOCK_WAIT}' 9 || { echo LOCK_BUSY; exit 3; }; echo LOCK_OK; cat >/dev/null" \
    < "$LOCK_FIFO" > "$LOCK_OUT" 2>&1 &
  LOCK_HOLDER_PID=$!
  local waited=0
  while [ "$waited" -lt 120 ]; do
    if grep -q LOCK_OK "$LOCK_OUT" 2>/dev/null; then
      ok '已持有发布锁（与后台一键升级互斥）'
      return 0
    fi
    if grep -q LOCK_BUSY "$LOCK_OUT" 2>/dev/null; then
      err '另一个发布任务正在进行（后台一键升级？），本次部署中止'
    fi
    if ! kill -0 "$LOCK_HOLDER_PID" 2>/dev/null; then
      err "拿不到发布锁：$(cat "$LOCK_OUT" 2>/dev/null)"
    fi
    sleep 2
    waited=$((waited + 2))
  done
  err '等待发布锁超时，本次部署中止'
}

ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
log "部署目标: ${USER}@${HOST}:${REMOTE_PATH}  服务: ${SERVICE}"

# ---- 1. 本地构建 ----
#
# **dist 不是可选产物，它就是线上的请求处理入口。**
# TanStack Start 的路由 loader、src/server/public-pages.ts、src/backend/services/*
# 全被打进 app/start/dist/server/server.js；服务器上 `bun run src/backend/index.ts`
# 只是入口壳（它 import 的是 dist 里的 server.js，见 src/backend/paths.ts 的
# startServerEntry），真正处理 HTTP 的是那份编译产物。
#
# 所以「改了 src 却没重建 dist」= 改动根本没上线，而且**从服务器上看不出来**：
# 磁盘上的源码是新的、进程是新的、只有输出还是旧的 —— 排查时极容易误判成
# 「代码写错了」。2026-12-14 就这么把「朋友圈摘要剥 HTML」漏在门外：
# 那次部署带了 --no-build，复用了上一个 commit 的旧 bundle。
#
# 下面给 dist 打一个构建戳：构建时记下参与打包的源码指纹，--no-build 时对不上
# 就直接报错 —— 不让旧 bundle 再上一次线。
STAMP_FILE="app/start/dist/.build-stamp"

# 指纹算法单独成文件：它既被部署脚本用，也被测试直接调用，
# 放在一处才不会出现「脚本改了一版、测试还按旧口径断言」。
source "$ROOT/scripts/bundle-fingerprint.sh"

if [ "$BUILD" -eq 1 ]; then
  log "本地: bun install --frozen-lockfile"; bun install --frozen-lockfile
  log "本地: 类型检查";                      bun run check
  log "本地: 构建前台与后台";                bun run build
  if [ "$SKIP_TESTS" -eq 0 ]; then
    log "本地: 服务端测试"; bun run test:server
    log "本地: 静态守卫";   bun run test:lint
  else warn "跳过 server tests（--skip-tests）"; fi
  # 指纹在构建**之后**算：prebuild 的 sync:themes 会改 src/web/public。
  fingerprint="$(bundle_fingerprint)"
  [ -n "$fingerprint" ] || err "算不出源码指纹，拒绝部署"
  printf '%s\n' "$fingerprint" > "$STAMP_FILE"
  ok "已写入 dist 构建戳 ${fingerprint:0:12}"
else
  warn "跳过本地构建（--no-build），复用现有 dist"
  [ -f "$STAMP_FILE" ] || err "现有 dist 没有构建戳，无法确认它与当前源码一致：去掉 --no-build 完整构建一次"
  stamped="$(cat "$STAMP_FILE" 2>/dev/null || true)"
  fingerprint="$(bundle_fingerprint)"
  if [ "$stamped" != "$fingerprint" ]; then
    err "源码在上次构建之后改过（指纹 ${stamped:0:12} → ${fingerprint:0:12}）。--no-build 会把旧 bundle 一起发上去，改动不会生效：去掉 --no-build 重新构建"
  fi
  ok "dist 构建戳与当前源码一致（${fingerprint:0:12}）"
fi
[ -f app/admin/dist/client/index.html ] || err "缺少 app/admin/dist（先构建，别带 --no-build）"
[ -d app/start/dist ]                   || err "缺少 app/start/dist（先构建）"
ok "构建产物就绪"

if [ "$DRY_RUN" -eq 1 ]; then
  ok "Dry run 完成，未同步或重启远程服务"
  exit 0
fi

# 服务器端跑命令的公共前奏：查出服务以哪个用户运行，并提供 run_app。
# 下面两个 ssh 段各是独立的 shell，函数带不过去，只能各注入一次。
REMOTE_PRELUDE='set -euo pipefail
cd REMOTE_PATH_PLACEHOLDER
export PATH=/opt/bun/bin:$PATH
app_user=$(systemctl show -p User --value SERVICE_PLACEHOLDER)
[ -n "$app_user" ] || app_user=root
app_group=$(id -gn "$app_user")
app_home=$(getent passwd "$app_user" | cut -d: -f6)
run_app() {
  if [ "$app_user" = root ]; then
    env HOME="$app_home" PATH=/opt/bun/bin:/usr/local/bin:/usr/bin:/bin "$@"
  else
    runuser -u "$app_user" -- env HOME="$app_home" PATH=/opt/bun/bin:/usr/local/bin:/usr/bin:/bin "$@"
  fi
}'
REMOTE_PRELUDE="${REMOTE_PRELUDE//REMOTE_PATH_PLACEHOLDER/${REMOTE_PATH}}"
REMOTE_PRELUDE="${REMOTE_PRELUDE//SERVICE_PLACEHOLDER/${SERVICE}}"

# ---- 2. 先传依赖清单并装依赖 ----
#
# **顺序很重要，别改回去。** bun install 要跑几十秒，而 rsync --delete 一旦
# 换掉带 hash 的 dist，老进程引用的旧 chunk 就没了 —— 这期间任何未预热的
# 路由都是 ENOENT → SSR 500 白页。日志里有过 15 条实证。
#
# 所以把「慢且不依赖 app/」的 bun install 放在换代码之前：它只需要
# package.json 和 bun.lock。等它跑完，换代码到重启之间只剩 rsync + 一次
# 主题样式同步，窗口从几十秒压到秒级。

# 从这里开始动线上，先拿发布锁 —— 一键升级可能正在同一棵树上操作。
acquire_lock

"${SSH[@]}" "mkdir -p '${REMOTE_PATH}/app' '${REMOTE_PATH}/scripts' '${REMOTE_PATH}/deploy/systemd'"
log "rsync 根依赖清单文件"
# CHANGELOG.md 一起带上：服务器上那份以前不跟着更新，会一直落后于仓库。
rsync -az --no-owner --no-group -e "$RSYNC_SSH" package.json bun.lock bunfig.toml CHANGELOG.md "${USER}@${HOST}:${REMOTE_PATH}/"
rsync -az --no-owner --no-group -e "$RSYNC_SSH" scripts/update-bun.sh "${USER}@${HOST}:${REMOTE_PATH}/scripts/"
# systemd 单元模板也带上：后台「一键升级」靠 utterlog-update.path 监听升级请求
# 文件，模板改了不在服务器上重渲染，单元就会和仓库对不上。
rsync -az --no-owner --no-group -e "$RSYNC_SSH" deploy/systemd/ "${USER}@${HOST}:${REMOTE_PATH}/deploy/systemd/"

# workspace 成员的 package.json 也要在 install 之前就位。
#
# 这是个 bun workspace（根 package.json 的 workspaces 指向 app/*），
# --frozen-lockfile 会校验 **每个成员**的 package.json 与 bun.lock 是否一致。
# 上面只传了根清单，而 app/ 要等第 3 步才同步 —— 于是改动任何一个
# app/*/package.json（加减依赖）都会让服务器在 install 那一刻拿到
# 「新 bun.lock + 旧成员 package.json」，直接报：
#     error: lockfile had changes, but lockfile is frozen
# 2026-08-17 摘掉 app/admin 的 motion 依赖时踩到，部署在这里中断
# （好在这一步在换代码之前，线上仍是旧版本、服务正常）。
#
# 只传 package.json，不传其余源码 —— 第 3 步「换代码」的窗口该多短还是多短。
log "rsync workspace 成员的 package.json"
for wsdir in app/*/; do
  [ -f "${wsdir}package.json" ] || continue
  "${SSH[@]}" "mkdir -p '${REMOTE_PATH}/${wsdir}'"
  rsync -az --no-owner --no-group -e "$RSYNC_SSH" "${wsdir}package.json" "${USER}@${HOST}:${REMOTE_PATH}/${wsdir}"
done

log "服务器: bun install --frozen-lockfile（此时线上仍是旧版本，服务正常）"
"${SSH[@]}" bash -s <<EOF
${REMOTE_PRELUDE}
chown "\$app_user:\$app_group" package.json bun.lock bunfig.toml CHANGELOG.md
chown -R "\$app_user:\$app_group" scripts
run_app ${REMOTE_BUN} install --frozen-lockfile
EOF
ok "依赖就绪"

# ---- 3. 换代码（从这里开始进入新旧不一致窗口，到重启为止，要尽量短）----
#
# **assets/ 不参与 --delete。** 站点是 SPA：读者此刻打开着的页面，引用的是
# 上一版那批带 hash 的 chunk，之后的每次导航都会按需去取。把旧 chunk 删掉，
# 他们下一次点导航就是
#   Failed to fetch dynamically imported module: /assets/Layout-xxx.js
# 页面直接卡住。文件名带 hash，留着不会冲突，只是占点磁盘。
#
# 换代码之前先留一份回滚点：脚本原来只会在健康检查失败时打一句提示，
# 没有任何恢复旧版本的逻辑（同仓库的 update-bun.sh 有一整套自动回滚）。
# 这里把线上当前的 app/ 与 bun.lock 快照到 .rollback/，失败时整份换回去。
ROLLBACK_STAMP="$(date +%Y%m%d-%H%M%S)"
log "留回滚点（${ROLLBACK_STAMP}）"
"${SSH[@]}" bash -s <<EOF
set -euo pipefail
cd '${REMOTE_PATH}'
mkdir -p .rollback
cp -a app ".rollback/app-prev-${ROLLBACK_STAMP}"
cp -f bun.lock ".rollback/bun.lock-prev-${ROLLBACK_STAMP}"
# 只留最近 3 份回滚点，别把磁盘吃满
find .rollback -maxdepth 1 -name 'app-prev-*' -mtime +3 -exec rm -rf -- {} + 2>/dev/null || true
find .rollback -maxdepth 1 -name 'bun.lock-prev-*' -mtime +3 -delete 2>/dev/null || true
# 回滚失败时留下的 app-failed-* 同样要清理 —— 它和 app-prev-* 一样占着
# 整个 app/ 的体积（几百 MB），以前只清 app-prev-*，这些永远留在盘上。
find .rollback -maxdepth 1 -name 'app-failed-*' -mtime +3 -exec rm -rf -- {} + 2>/dev/null || true
EOF

log "rsync app/（含 dist，排除 node_modules）"
rsync -az --no-owner --no-group --delete -e "$RSYNC_SSH" --exclude node_modules --exclude .DS_Store \
  --filter='protect /start/dist/client/assets/**' \
  --filter='protect /admin/dist/client/assets/**' \
  app/ "${USER}@${HOST}:${REMOTE_PATH}/app/"

# ---- 服务器上的 git 账本也要跟上 ----
#
# 部署走的是 rsync 同步本地工作树，服务器上从不执行 git —— 于是它的 HEAD
# 一直停在很早的提交，工作树却是新的。这份账本不准，服务器上的「一键升级」
# 就会算错起点：那个脚本先把工作树还原到 HEAD 记着的提交，再快进到新版本 ——
# 起点错了，中间那一步等于把线上代码退回旧版。
#
# 只有本地受跟踪的内容与 HEAD 一致时才同步：脏树没有对应的提交，同步过去
# 只是把账本写成另一份假账。
DEPLOY_COMMIT=""
DEPLOY_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
if [ -z "$(git status --porcelain --untracked-files=no 2>/dev/null)" ] && [ -n "$DEPLOY_BRANCH" ]; then
  DEPLOY_COMMIT="$(git rev-parse HEAD)"
else
  warn "本地受跟踪内容与 HEAD 不一致，服务器账本不同步（没有对应的提交）"
fi

"${SSH[@]}" bash -s <<EOF
${REMOTE_PRELUDE}
# 账本对齐到这次部署的提交。远端还没推上去就跳过 —— 账本落后于工作树，
# 总好过写成一份指向不存在的提交的假账。
if [ -n "${DEPLOY_COMMIT}" ]; then
  if git fetch --quiet origin "${DEPLOY_BRANCH}" 2>/dev/null; then
    if git cat-file -e "${DEPLOY_COMMIT}^{commit}" 2>/dev/null; then
      git reset --hard "${DEPLOY_COMMIT}" >/dev/null
      echo "git 账本已对齐 ${DEPLOY_COMMIT}"
    else
      echo "远端还没有这个提交（先推送再部署），账本保持原样"
    fi
  else
    echo "拉不到远端，账本保持原样"
  fi
fi
# 属主整回来：一键升级那侧是 systemd 以 root 跑 git，git 改写工作树文件时
# 会把文件变成 root:root，服务用户 utterlog 随即失去对 package.json /
# bun.lock 的写权限 —— 而下一步的 bun install 正是以 utterlog 跑的。
chown "\$app_user:\$app_group" package.json bun.lock bunfig.toml CHANGELOG.md 2>/dev/null || true
# .git 不进 chown 列表：服务用户能写 .git 就等于能往 .git/hooks 里塞东西，
# 下一次以 root 跑的 git 操作会把它当钩子执行。
chown -R root:root .git 2>/dev/null || true
chown -R "\$app_user:\$app_group" app scripts deploy .runtime 2>/dev/null || true
# 「这份代码对应哪个提交」写进 .runtime/release.commit，应用启动时读它。
#
# 应用自己跑 git rev-parse 在生产上读不到（.git 归 root:root，git 会报
# dubious ownership），提交号就一直是空串 —— 而升级脚本的健康检查要拿这个
# 值跟目标提交比对，比对不上就判失败，升级这条路等于不通。
# 本地工作树是脏的（部署的不是任何一个提交）时写空串：宁可报「不知道」，
# 也不报一个对不上的提交号。
mkdir -p .runtime
printf '%s\n' "${DEPLOY_COMMIT}" > .runtime/release.commit
chmod 644 .runtime/release.commit
run_app ${REMOTE_BUN} app/start/src/web/scripts/sync-theme-styles.mjs
# 顺手清掉 macOS 留下的 .DS_Store：它在发布目录里跟业务无关，
# 每次同步都可能被带回去（rsync 只排除了 app/ 里的那几个）。
find . -maxdepth 2 -name '.DS_Store' -delete 2>/dev/null || true
# 旧 chunk 留 3 天再清：足够覆盖长会话的读者，也不会无限堆积。
# 按 mtime 而不是版本数 —— 一天发十次和十天发一次，要保的都是「最近这几天」。
find app/start/dist/client/assets app/admin/dist/client/assets \\
  -type f -mtime +3 -delete 2>/dev/null || true
EOF
ok "源码+dist 已同步（旧 chunk 保留 3 天）"

# ---- 3.5 同步后台一键升级的 systemd 单元 ----
#
# utterlog-update.path 监听升级请求文件；后台的「一键升级」写这个文件，
# systemd 拉起对应的 .service 去跑 scripts/update-bun.sh。
# 单元内容跟着仓库模板走，请求文件路径取服务器 .env 里配的那个 ——
# 路径改了要跟着改，否则按钮点了没反应。
#
# 这一步的写法有三个硬要求（都是踩过的坑）：
#
#   1. 单元名不能写死。同一台机器上可能跑着多套实例（主站 + blog），
#      写死 utterlog-update.* 会把另一套实例的单元覆盖掉 —— 主站的
#      一键升级会静默失效。单元名从服务器 .env 取（可被部署时的环境
#      变量覆盖），取不到才按 $SERVICE 推导。
#   2. 路径必须做字符白名单校验。sed 拼路径有注入与转义缺陷（`&` 会被
#      展开成匹配文本、`|` 会把替换表达式拆断），空格会让 systemd 按
#      空白切分 PathExists 的值、`%` 会触发 systemd 说明符展开。
#   3. 先渲染到临时文件 → systemd-analyze verify 通过 → 才 install 覆盖。
#      直接重定向到 /etc/systemd/system/xxx 会**先创建并截断目标文件**，
#      渲染失败的话已装好的单元被清空，而部署照样报「成功」。
#
# 渲染 .path 的同时也渲染 .service —— 模板改了不到线上的话，模板就是摆设。
#
# 单元同步失败不打断部署（代码已经换上去了，这时候中断只会让服务停在
# 新旧不一致的状态），但整个脚本最后会以非零退出，把失败暴露给调用方。
log "同步后台升级单元"
UNIT_SYNC_FAILED=0
if "${SSH[@]}" env \
      REMOTE_PATH="${REMOTE_PATH}" \
      REMOTE_BUN="${REMOTE_BUN}" \
      APP_SERVICE="${SERVICE}" \
      DEPLOY_PATH_UNIT="${UTTERLOG_UPDATE_PATH_UNIT:-}" \
      DEPLOY_SERVICE_UNIT="${UTTERLOG_UPDATE_SERVICE_UNIT:-}" \
      bash -s <<'EOF'
set -euo pipefail
cd "$REMOTE_PATH"

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# 读 .env 里的一个键（去掉行尾空白与常见引号）。
env_value() {
  sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d '\r' \
    | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

# systemd 单元名：字母数字 . _ @ -
valid_unit() {
  case "$1" in
    ''|*[!a-zA-Z0-9_.@-]*) return 1 ;;
    *) return 0 ;;
  esac
}
# 绝对路径，且只含字母数字 . _ / -（拒绝空格、% 说明符、& | 等）
valid_path() {
  case "$1" in
    /*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *[!a-zA-Z0-9._/-]*) return 1 ;;
    *) return 0 ;;
  esac
}

# 单元名：部署时显式传入 > 服务器 .env > 按 $SERVICE 推导
path_unit="${DEPLOY_PATH_UNIT:-}"
[ -n "$path_unit" ] || path_unit="$(env_value UTTERLOG_UPDATE_PATH_UNIT)"
[ -n "$path_unit" ] || path_unit="${APP_SERVICE}-update.path"
service_unit="${DEPLOY_SERVICE_UNIT:-}"
[ -n "$service_unit" ] || service_unit="$(env_value UTTERLOG_UPDATE_SERVICE_UNIT)"
if [ -z "$service_unit" ]; then
  case "$path_unit" in
    *.path) service_unit="${path_unit%.path}.service" ;;
    *) service_unit="${APP_SERVICE}-update.service" ;;
  esac
fi
valid_unit "$path_unit" || fail "路径单元名含非法字符: $path_unit"
valid_unit "$service_unit" || fail "服务单元名含非法字符: $service_unit"

# 单元的其它取值
req="$(env_value UTTERLOG_UPDATE_REQUEST_FILE)"
[ -n "$req" ] || req="${REMOTE_PATH}/.runtime/update.request"
install_dir="$(env_value UTTERLOG_INSTALL_DIR)"
[ -n "$install_dir" ] || install_dir="$REMOTE_PATH"
app_service="$(env_value UTTERLOG_SERVICE)"
[ -n "$app_service" ] || app_service="$APP_SERVICE"
app_user="$(env_value UTTERLOG_SERVICE_USER)"
[ -n "$app_user" ] || app_user=root
bun_bin="$(env_value UTTERLOG_BUN_BIN)"
[ -n "$bun_bin" ] || bun_bin="$REMOTE_BUN"
valid_path "$req" || fail "升级请求文件路径不合法: $req"
valid_path "$install_dir" || fail "安装目录不合法: $install_dir"
valid_unit "$app_service" || fail "服务名含非法字符: $app_service"
case "$app_user" in (''|*[!a-zA-Z0-9_-]*) fail "服务用户含非法字符: $app_user" ;; esac
valid_path "$bun_bin" || fail "Bun 路径不合法: $bun_bin"

# 模板不在就别硬塞：说明这台机器没启用这条链路。
[ -f deploy/systemd/utterlog-update.path ] || { echo "SKIP: 没有 .path 模板"; exit 0; }
[ -f deploy/systemd/utterlog-update.service ] || { echo "SKIP: 没有 .service 模板"; exit 0; }
# 只同步「这套单元本来就装了」的机器 —— 别给没启用一键升级的机器凭空装一套。
[ -f "/etc/systemd/system/${service_unit}" ] || { echo "SKIP: ${service_unit} 未安装"; exit 0; }

tmpdir="$(mktemp -d)"
trap 'find "$tmpdir" -depth -delete 2>/dev/null || true' EXIT

# 渲染到临时文件。用 python 做字面量替换 —— sed 的 & | \ 语义会咬人。
python3 -c 'import os, sys
outdir, path_unit, service_unit = sys.argv[1:4]
subs = {}
for pair in sys.argv[4:]:
    key, _, value = pair.partition("=")
    subs[key] = value
src = os.path.join(os.environ["REMOTE_PATH"], "deploy", "systemd")
for tpl, outname in (("utterlog-update.path", path_unit), ("utterlog-update.service", service_unit)):
    with open(os.path.join(src, tpl), "r", encoding="utf-8") as fh:
        text = fh.read()
    for key in sorted(subs, key=len, reverse=True):
        text = text.replace(key, subs[key])
    with open(os.path.join(outdir, outname), "w", encoding="utf-8") as fh:
        fh.write(text)
' "$tmpdir" "$path_unit" "$service_unit" \
  "__UPDATE_REQUEST_FILE__=$req" \
  "__UPDATE_SERVICE_UNIT__=$service_unit" \
  "__INSTALL_DIR__=$install_dir" \
  "__SERVICE__=$app_service" \
  "__APP_USER__=$app_user" \
  "__BUN_BIN__=$bun_bin"

# 校验通过才覆盖线上单元：verify 不过就保留旧单元不动。
systemd-analyze verify "$tmpdir/$path_unit" "$tmpdir/$service_unit" \
  || fail "单元校验未通过，保留原有单元不动"

# 先落到同目录的临时名再改名：直接 install 覆盖会在中途失败时留下半个文件。
install -m 644 "$tmpdir/$path_unit" "/etc/systemd/system/.$path_unit.new"
install -m 644 "$tmpdir/$service_unit" "/etc/systemd/system/.$service_unit.new"
mv -f "/etc/systemd/system/.$path_unit.new" "/etc/systemd/system/$path_unit"
mv -f "/etc/systemd/system/.$service_unit.new" "/etc/systemd/system/$service_unit"

systemctl daemon-reload
systemctl enable --now "$path_unit"
systemctl is-active --quiet "$path_unit" || fail "$path_unit 没有起来"
echo "OK: $path_unit / $service_unit 已同步"
EOF
then
  ok '后台升级单元已就绪'
else
  UNIT_SYNC_FAILED=1
  warn '后台升级单元同步失败（不影响本次部署，但后台一键升级可能不可用）'
fi

# ---- 4. 重启服务 + 健康检查 ----
log "重启 ${SERVICE}"
"${SSH[@]}" "systemctl restart ${SERVICE}"
REMOTE_PORT="${UTTERLOG_REMOTE_PORT:-}"
if [ -z "$REMOTE_PORT" ]; then
  REMOTE_PORT="$("${SSH[@]}" "sed -n 's/^PORT=//p' '${REMOTE_PATH}/.env' | tail -n 1 | tr -d '\"\047\r'" || true)"
fi
REMOTE_PORT="${REMOTE_PORT:-9260}"
case "$REMOTE_PORT" in (*[!0-9]*|'') err "服务器 PORT 无效: $REMOTE_PORT" ;; esac
log "检查数据库和 schema（本机 127.0.0.1:${REMOTE_PORT}）"
health_ok=0
for i in $(seq 1 20); do
  if "${SSH[@]}" "bash '${REMOTE_PATH}/scripts/check-host.sh' 'http://127.0.0.1:${REMOTE_PORT}' '${REMOTE_BUN}' '' setup"; then
    ok '健康检查通过'
    health_ok=1
    break
  fi
  [ "$i" = "20" ] && break
  sleep 3
done

if [ "$health_ok" -ne 1 ]; then
  # 健康检查没过：把代码与依赖换回部署前的那一份，再重启一次。
  # 只提示不恢复等于「部署失败 = 线上停摆」，这里必须自己把服务救回来。
  warn "健康检查未通过，回滚到 ${ROLLBACK_STAMP} 之前的版本"
  rollback_ok=0
  if "${SSH[@]}" bash -s <<EOF
set -euo pipefail
cd '${REMOTE_PATH}'
[ -d ".rollback/app-prev-${ROLLBACK_STAMP}" ] || { echo "没有回滚点"; exit 1; }
# 回滚用 mv 而不是 cp -a：app/ 里带着 node_modules（几百 MB），
# cp -a 要整份复制一遍，回滚窗口被拉长十几倍；mv 是瞬时的。
mv app ".rollback/app-failed-${ROLLBACK_STAMP}"
mv ".rollback/app-prev-${ROLLBACK_STAMP}" app
cp -f ".rollback/bun.lock-prev-${ROLLBACK_STAMP}" bun.lock
app_user=\$(systemctl show -p User --value ${SERVICE})
[ -n "\$app_user" ] || app_user=root
chown -R "\$app_user:\$(id -gn "\$app_user")" app
runuser -u "\$app_user" -- env HOME="\$(getent passwd "\$app_user" | cut -d: -f6)" PATH=/opt/bun/bin:/usr/local/bin:/usr/bin:/bin ${REMOTE_BUN} install --frozen-lockfile
EOF
  then
    "${SSH[@]}" "systemctl restart ${SERVICE}"
    sleep 3
    if "${SSH[@]}" "systemctl is-active --quiet ${SERVICE}"; then
      rollback_ok=1
      ok "已回滚到上一版本，服务恢复"
    else
      warn "回滚后服务仍未起来，请人工介入：journalctl -u ${SERVICE} -n 80"
    fi
  else
    warn "回滚时依赖安装失败，请人工介入"
  fi
  if [ "$rollback_ok" -eq 1 ]; then
    err "部署失败（健康检查未通过，已回滚到上一版本）"
  fi
  err "部署失败（健康检查未通过，且回滚未成功，请人工介入）"
fi

REV="$("${SSH[@]}" "cd ${REMOTE_PATH} && ${REMOTE_BUN} -e 'console.log(require(\"./package.json\").version)'" 2>/dev/null || true)"
if [ -n "${REV:-}" ]; then
  ok "部署完成（app 版本 ${REV}）"
else
  ok "部署完成"
fi
printf "  站点: %s/\n  日志: ssh -i %s %s@%s 'journalctl -u %s -f'\n" "$APP_URL" "$SSH_KEY" "$USER" "$HOST" "$SERVICE"

# 单元同步失败要显式反映在退出码上：调用方（CI / 另一个会话）只看得到
# 退出码，"部署成功"和"一键升级链路已断"混在一起就没人知道出事了。
if [ "$UNIT_SYNC_FAILED" -ne 0 ]; then
  err "部署完成，但后台一键升级单元同步失败（线上服务本身是新的，一键升级链路不可用）"
fi
