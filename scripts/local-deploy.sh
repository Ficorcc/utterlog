#!/usr/bin/env bash
# 本地构建 → 提交推送 GitHub → 部署服务器 一体化脚本
#
# 用法:
#   UTTERLOG_SERVER=root@host UTTERLOG_KEY=~/.ssh/id_ed25519 \
#   UTTERLOG_REMOTE_DIR=/opt/utterlog-releases/xxx UTTERLOG_HEALTH_HOST=example.com \
#   ./scripts/local-deploy.sh -m "提交说明"
#
# 部署坐标**必须**由环境变量给出，脚本里不留任何默认值：
# 仓库里写死主机地址与密钥路径，等于把「用哪把钥匙敲哪扇门」公开出去。
# 缺变量直接退出，不猜。
#
# 顺序关键：必须先推送再 rsync。服务器收尾时的 git reset --hard
# origin/main 只做对齐——若推送晚于 rsync，reset 会把 rsync 过去的
# 已跟踪文件改动回退掉（服务直接跑源码，等于静默丢部署）。
# 任何一步失败即中止，构建不成功不会碰服务器。
set -euo pipefail

die() { echo "✗ $*" >&2; exit 1; }

[ -n "${UTTERLOG_SERVER:-}" ] || die "缺少 UTTERLOG_SERVER（例如 root@host）"
[ -n "${UTTERLOG_KEY:-}" ] || die "缺少 UTTERLOG_KEY（SSH 私钥路径）"
[ -n "${UTTERLOG_REMOTE_DIR:-}" ] || die "缺少 UTTERLOG_REMOTE_DIR（远端发布目录）"
[ -f "${UTTERLOG_KEY}" ] || die "SSH 私钥不存在: ${UTTERLOG_KEY}"

SERVER="$UTTERLOG_SERVER"
KEY="$UTTERLOG_KEY"
REMOTE_DIR="$UTTERLOG_REMOTE_DIR"
# 健康检查用的域名：回源到服务器自己的 127.0.0.1，绕开 CDN 与本机 DNS 隧道。
HEALTH_HOST="${UTTERLOG_HEALTH_HOST:-}"
REMOTE_BUN="${UTTERLOG_REMOTE_BUN:-/opt/bun/bin/bun}"
# SSH_CMD / RSYNC_SSH 是「命令字符串」，靠 shell 再拆词执行。变量展开发生在
# 引号解析之后，所以这里不能直接写 "ssh -i \"$KEY\"" —— 展开后那些引号会变成
# 路径里的字面字符。printf %q 才是字符串形态下的正确转义（带空格的路径也能用）。
KEY_ESCAPED=$(printf '%q' "$KEY")
SSH_CMD="ssh -i $KEY_ESCAPED -o BatchMode=yes"
RSYNC_SSH="ssh -i $KEY_ESCAPED -o BatchMode=yes"

MSG=""
while getopts "m:" opt; do
  case $opt in m) MSG="$OPTARG";; *) exit 1;; esac
done
cd "$(git rev-parse --show-toplevel)"

echo "── 1/4 本地构建 ──"
(cd app/start && bun run build >/dev/null)   || { echo "✗ start 构建失败"; exit 1; }
(cd app/admin && bun run build >/dev/null)   || { echo "✗ admin 构建失败"; exit 1; }
echo "✓ 构建成功"

echo "── 2/4 提交推送 GitHub ──"
if [ -n "$(git status --porcelain)" ]; then
  if [ -z "$MSG" ]; then
    echo "✗ 有未提交改动但未提供 -m 说明（拒绝部署未入库的代码）"
    git status --porcelain | head -5
    exit 1
  fi
  git add -A
  git commit -q -m "$MSG"
  echo "✓ 已提交: $(git log --oneline -1)"
else
  echo "✓ 无文件改动，跳过提交"
fi
# 推送要无条件做：本地可能已经提交好了（改动在 HEAD 里而不在工作区），
# 此时工作区是干净的，但 origin/main 还停在旧提交 —— 2026-12-06 踩过：
# 服务器 git reset --hard origin/main 会把代码回退到旧版本，
# 随后「防回退校验」报工作区与 HEAD 不一致，部署直接失败。
BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ "$BRANCH" != "main" ]; then
  echo "✗ 当前分支是 $BRANCH，部署脚本只支持 main"
  exit 1
fi
git push origin main
echo "✓ 已推送: $(git rev-parse --short HEAD)"

echo "── 3/4 同步到服务器 ──"
# 依赖指纹：**必须比对本地与远端两个文件**，而不是本地文件的前后 md5。
# 2026-12-06 踩坑：原来比的是本地 bun.lock 在 rsync 前后的 md5，而 rsync 并不
# 改本地文件 —— 两边永远相等，于是服务器永远不执行 bun install。升级到
# utterlog 3.0.0 时依赖从 postgres 3.4.9 换成 4.1.1、又新增了 motion，
# 服务器 node_modules 还是旧的，服务起来直接 500（TanStack Start 的
# router.latestLocation 解构失败）。现在改成：先记下远端旧 bun.lock 的
# md5，rsync 之后再跟本地的新 bun.lock 比，不同才装。
LOCK_LOCAL=$(md5 -q bun.lock 2>/dev/null || echo none)
# REMOTE_DIR 是指向发布目录的符号链接（/opt/utterlog-v1.6.0 -> /opt/utterlog-releases/<sha>）。
# rsync 3.5 起默认拒绝跟随「非调用者拥有」的符号链接，会报
# "refusing to follow a symlink owned by an untrusted user" 并以 ELOOP 收场，
# 所以这里先解析出真实路径再同步（服务端步骤仍用 REMOTE_DIR，等价）。
REMOTE_REAL=$($SSH_CMD "$SERVER" "readlink -f '$REMOTE_DIR'")
[ -n "$REMOTE_REAL" ] || { echo "✗ 无法解析远端部署目录"; exit 1; }
echo "  远端目标: $REMOTE_REAL"
LOCK_REMOTE_BEFORE=$($SSH_CMD "$SERVER" "md5sum '$REMOTE_REAL/bun.lock' 2>/dev/null | cut -d' ' -f1" || echo none)
[ -n "$LOCK_REMOTE_BEFORE" ] || LOCK_REMOTE_BEFORE=none
# --delete 的排除与保护清单：
#   .env / .runtime —— 服务器专属文件（符号链接与运行时目录），本地仓库没有，
#                      不加排除会被 --delete 删掉导致服务起不来。
#   uploads / content / backups —— 用户上传与内容目录。当前生产的 UPLOAD_DIR
#                      指向发布目录之外，所以今天还没出事；一旦有人把它指回
#                      发布目录内，下一次部署就会静默删掉全部上传。
#   assets/** protect —— 站点是 SPA：读者此刻打开着的页面引用的是上一版那批
#                      带 hash 的 chunk，删掉的话他们下一次点导航就是
#                      "Failed to fetch dynamically imported module"。
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude .bun --exclude backups \
  --exclude .env --exclude .runtime \
  --exclude uploads --exclude content \
  --filter='protect /app/start/dist/client/assets/**' \
  --filter='protect /app/admin/dist/client/assets/**' \
  -e "$RSYNC_SSH" ./ "$SERVER:$REMOTE_REAL/"
echo "✓ 文件已同步"

echo "── 4/4 服务器收尾 ──"
$SSH_CMD "$SERVER" bash -s "$REMOTE_DIR" "$LOCK_REMOTE_BEFORE" "$LOCK_LOCAL" "$REMOTE_BUN" "$HEALTH_HOST" <<'EOF'
set -e
DIR="$1"; BEFORE="$2"; AFTER="$3"; BUN="$4"; HEALTH_HOST="$5"
cd "$DIR"
# 自愈：.env 符号链接若缺失（历史部署事故）立即恢复
[ -e .env ] || ln -sfn /opt/utterlog-shared/.env .env
# 对齐到刚推送的提交（rsync 内容应与之一致，reset 只是防漂移）
git fetch origin main -q 2>/dev/null || true
LOCAL_HEAD=$(git rev-parse HEAD)
REMOTE_HEAD=$(git rev-parse origin/main 2>/dev/null || echo "$LOCAL_HEAD")
if [ "$LOCAL_HEAD" != "$REMOTE_HEAD" ]; then
  git reset --hard origin/main -q
  echo "（git 已对齐 $REMOTE_HEAD）"
fi
# 依赖指纹：BEFORE 是同步前远端 bun.lock 的 md5，AFTER 是本地新 bun.lock 的
# md5（rsync 已把新 lock 送过去）。两者不同才装依赖。
#
# 只认 --frozen-lockfile。之前这里是「frozen 失败就退回普通 install」，
# 把「lockfile 与 package.json 不一致」这个硬错误降级成了「自动改锁文件」，
# 而且两次输出都被 >/dev/null 2>&1 吞掉 —— 装失败也看不出来。
if [ "$BEFORE" != "$AFTER" ]; then
  echo "依赖变化（远端 $BEFORE → 本地 $AFTER），服务器 bun install…"
  if ! sudo -u utterlog "$BUN" install --frozen-lockfile; then
    echo "✗ 依赖安装失败（lockfile 与 package.json 不一致？）"
    echo "  排查：本地跑 bun install 后提交 bun.lock 再部署"
    exit 1
  fi
  echo "  依赖已更新"
fi
chown -R utterlog:utterlog "$DIR"
# 防回退校验：部署后源码必须与 HEAD 一致（曾发生工作区被静默回退的事故）
if ! git diff --quiet; then
  echo "⚠ 警告：服务器工作区与 HEAD 不一致，可能被回退！"
  git status --porcelain | head -5
  exit 1
fi
systemctl restart utterlog-app.service
sleep 3
systemctl is-active --quiet utterlog-app.service || {
  echo "✗ 服务未启动"; journalctl -u utterlog-app.service --no-pager -n 30 | tail -20; exit 1; }
if [ -n "$HEALTH_HOST" ]; then
  code=$(curl -sk -o /dev/null --resolve "$HEALTH_HOST:443:127.0.0.1" -w "%{http_code}" "https://$HEALTH_HOST/" --max-time 8)
  if [ "$code" != "200" ]; then
    echo "✗ 健康检查失败 ($code)"
    echo "  排查线索："
    echo "  · 服务器依赖：cd $DIR && sudo -u utterlog $BUN install"
    echo "  · 应用日志：journalctl -u utterlog-app.service --no-pager -n 40 | tail -30"
    journalctl -u utterlog-app.service --no-pager -n 40 2>/dev/null | tail -25
    exit 1
  fi
fi
echo "✓ 服务重启且站点 200"
EOF
echo "── 全部完成 ──"
