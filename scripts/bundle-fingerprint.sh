#!/usr/bin/env bash
# 计算「会被打进生产产物的那份源码」的指纹。
#
# 部署脚本用它给 app/start/dist 打构建戳：构建时算一次存进
# app/start/dist/.build-stamp，之后用 --no-build 复用旧 dist 时再算一次，
# 对不上就拒绝部署。否则「改了源码却带着旧 bundle 上线」会被静默发布出去 ——
# 线上表现是「代码写错了」，而磁盘上的源码明明是新的，极难排查。
#
# 两种用法：
#   bash scripts/bundle-fingerprint.sh [目录]   # 直接执行，打印一行指纹
#   source scripts/bundle-fingerprint.sh        # 引入 bundle_fingerprint 函数
#
# 指纹只取决于参与打包的文件内容，与文件所在目录无关 —— 两棵内容相同的
# 源码树必须算出同一个指纹，否则构建戳就没法跨目录比对。
#
# 注意：本文件可能被 `source` 进部署脚本，所以这里**不设** set 选项 ——
# 被 source 时改调用方的 shell 选项是副作用。

# 计算指纹。参数是源码树根目录，默认当前目录。
# 找不到任何参与打包的源码时输出空串（调用方据此拒绝部署）。
bundle_fingerprint() {
  local root="${1:-.}"
  local hash_bin="shasum"
  command -v sha256sum >/dev/null 2>&1 && hash_bin="sha256sum"
  (
    cd "$root" || exit 0
    local dirs=()
    for d in app/start/src app/admin/src; do
      [ -d "$d" ] && dirs+=("$d")
    done
    [ "${#dirs[@]}" -gt 0 ] || { printf '\n'; exit 0; }
    # app/start/src/web/public 是 sync:themes 的产物（prebuild 每次都会重新生成
    # 它），算进指纹会让每次构建的指纹都不同 —— 所以排除掉。
    find "${dirs[@]}" -type f \
      \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' \
         -o -name '*.css' -o -name '*.json' -o -name '*.mjs' \) \
      -not -path '*/node_modules/*' \
      -not -path 'app/start/src/web/public/*' \
      -exec "$hash_bin" {} + \
      | LC_ALL=C sort \
      | "$hash_bin" \
      | cut -d ' ' -f 1
  )
}

# 直接执行时打印指纹；被 source 时只定义函数。
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -Eeuo pipefail
  target="$(dirname "$0")/.."
  [ "$#" -eq 0 ] || target="$1"
  cd "$target" || exit 1
  bundle_fingerprint
fi
