#!/usr/bin/env bash
# util-linux flock(1) 的替身。
#
# flock(1) 只有 util-linux 有，macOS 上没有。部署脚本与升级脚本都用它做
# 互斥锁（发布锁、升级锁），测试要跑在 macOS 上时就得有个等价物。
#
# 锁用「同 inode 的目录」表示：两个进程打开同一个锁文件 → 同一个锁目录 →
# mkdir 的原子性就是互斥。锁归「持有这个 fd 的进程」所有：它退出时释放。
#
# 只实现脚本实际用到的形态：flock -n <fd> / flock -w <秒> <fd> /
# flock -u <fd>（解锁）。
set -uo pipefail
mode="blocking"
wait_seconds="0"
while [ "$#" -gt 0 ]; do
  case "$1" in
    -n) mode="nonblock"; shift ;;
    -w) wait_seconds="${2:-0}"; shift 2 ;;
    -u) mode="unlock"; shift ;;
    -x|-s) mode="shared"; shift ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
fd="${1:-9}"
if stat -c '%d:%i' "/dev/fd/$fd" >/dev/null 2>&1; then
  key="$(stat -c '%d:%i' "/dev/fd/$fd")"
else
  key="$(stat -f '%d:%i' "/dev/fd/$fd" 2>/dev/null || true)"
fi
[ -n "$key" ] || { echo "flock: 认不出 fd $fd" >&2; exit 1; }
lockdir="${TMPDIR:-/tmp}/flock-standin-${key//:/_}"
if [ "$mode" = "unlock" ]; then rm -rf "$lockdir" 2>/dev/null || true; exit 0; fi
holder="$PPID"
release() { rm -rf "$lockdir" 2>/dev/null || true; }
deadline=$(( $(date +%s) + wait_seconds ))
while :; do
  if mkdir "$lockdir" 2>/dev/null; then
    ( while kill -0 "$holder" >/dev/null 2>&1; do /bin/sleep 0.2; done; release ) >/dev/null 2>&1 &
    exit 0
  fi
  if [ "$mode" = "nonblock" ]; then exit 1; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then exit 1; fi
  /bin/sleep 0.2
done
