#!/bin/bash
# macOS launcher: double-click in Finder. Closing this Terminal window stops the app.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  # Finder starts .command files without the login shell PATH; try the usual install locations.
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[启动失败] 未找到 Node.js。请安装 Node.js 24 或更新版本后重试。"
  read -n 1 -s -r -p "按任意键关闭…"
  exit 1
fi
node scripts/launch.mjs
status=$?
if [ $status -ne 0 ]; then read -n 1 -s -r -p "按任意键关闭…"; fi
exit $status
