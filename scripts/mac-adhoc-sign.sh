#!/usr/bin/env bash
# macOS 未签名产物的 ad-hoc 签名：降低 Gatekeeper 拦截概率，不需要 Apple 开发者账号。
#
# 用法：
#   ./scripts/mac-adhoc-sign.sh                 # 默认处理 release 下最新的 PyStudy.app
#   ./scripts/mac-adhoc-sign.sh /path/to/PyStudy.app
#
# 说明：ad-hoc 签名（codesign -s -）不构成公证，无法完全消除“无法验证开发者”的提示。

set -euo pipefail

APP_PATH="${1:-}"

if [[ -z "${APP_PATH}" ]]; then
  APP_PATH="$(find release -maxdepth 4 -name 'PyStudy.app' -type d 2>/dev/null | sort | tail -n 1 || true)"
fi

if [[ -z "${APP_PATH}" || ! -d "${APP_PATH}" ]]; then
  echo "未找到 PyStudy.app。请先执行 npm run dist，或显式传入 .app 路径。" >&2
  exit 1
fi

if ! command -v codesign >/dev/null 2>&1; then
  echo "当前系统没有 codesign，请在 macOS 上运行本脚本。" >&2
  exit 1
fi

echo "==> 清理扩展属性：${APP_PATH}"
xattr -cr "${APP_PATH}"

echo "==> ad-hoc 签名：${APP_PATH}"
codesign --force --deep --sign - "${APP_PATH}"

echo "==> 校验签名"
codesign --verify --deep --strict --verbose=2 "${APP_PATH}"

cat <<'EOF'
完成。分发未签名 dmg 时，README 中的两种打开方式仍适用：
  1. 在“访达”中右键应用 → 打开；
  2. 终端执行 xattr -cr /Applications/PyStudy.app
EOF
