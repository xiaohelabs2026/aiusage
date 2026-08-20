#!/bin/bash
# 把监控台注册成 launchd 用户级服务：开机自启，崩溃自动拉起。
# 路径全部按当前仓库位置生成，不写死——仓库挪了地方重跑一次即可。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LABEL="com.aiusage.dashboard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/aiusage-dashboard.log"

if [ ! -d "$REPO_ROOT/.next" ]; then
  echo "还没有生产构建。先跑 npm run build，再执行本脚本。" >&2
  exit 1
fi

mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"

cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$LABEL</string>

    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>$REPO_ROOT/scripts/run-dashboard.sh</string>
    </array>

    <key>WorkingDirectory</key>
    <string>$REPO_ROOT</string>

    <key>RunAtLoad</key>
    <true/>

    <key>KeepAlive</key>
    <true/>

    <key>StandardOutPath</key>
    <string>$LOG</string>

    <key>StandardErrorPath</key>
    <string>$LOG</string>
</dict>
</plist>
PLIST_EOF

plutil -lint "$PLIST" >/dev/null

# bootout 允许失败：首次安装时本来就没加载过
launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$PLIST"

echo "已安装并启动：$LABEL"
echo "  配置  $PLIST"
echo "  日志  $LOG"
echo "  访问  http://127.0.0.1:3789"
echo
echo "卸载：launchctl bootout gui/\$UID/$LABEL && rm $PLIST"
