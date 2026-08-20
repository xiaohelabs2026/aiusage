#!/bin/bash
# 生产模式启动 AI 用量监控台，供 launchd 托管（开机自启 + 崩溃自动拉起）。
# 用生产 next start 而非 next dev：不热更新、更稳定。改代码后需重新 npm run build。
set -uo pipefail

# 仓库根目录由脚本自身位置推出，不写死。写死的话仓库一挪位置就会去读错的地方，
# 而且不会报错——见下面 AIUSAGE_DB_PATH 那段说的静默建空库。
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# launchd 给的 PATH 极简，不含 nvm/homebrew 装的 node。按常见位置补一遍。
# 用 AIUSAGE_NODE_BIN 可以显式指定，优先级最高。
if [ -n "${AIUSAGE_NODE_BIN:-}" ]; then
  export PATH="$AIUSAGE_NODE_BIN:$PATH"
elif [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
else
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node。用 AIUSAGE_NODE_BIN 指定它所在的目录，例如：" >&2
  echo "  export AIUSAGE_NODE_BIN=\"\$HOME/.nvm/versions/node/v22.19.0/bin\"" >&2
  exit 1
fi

export NODE_ENV=production
# 显式指定库位置。不指的话就只能靠 process.cwd() 推，而 cwd 一旦不是仓库根目录
# （改 WorkingDirectory、换启动方式），程序不会报错，只会安静地新建一个空库——
# 页面上表现为「历史数据全没了」，日志里一行异常都没有。
export AIUSAGE_DB_PATH="${AIUSAGE_DB_PATH:-$REPO_ROOT/data/usage.db}"

cd "$REPO_ROOT" || exit 1
exec npm run start
