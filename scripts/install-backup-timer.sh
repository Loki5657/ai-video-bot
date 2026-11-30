#!/usr/bin/env bash
# Installs the backup timer on this Mac: every 15 minutes (while the Mac is awake) scripts/backup-timer.mjs starts
# any of today's daily runs that GitHub's own timer did not start. Needs node and a logged-in gh.
# Remove:  launchctl bootout gui/$(id -u)/com.aivideobot.backup-timer; rm ~/Library/LaunchAgents/com.aivideobot.backup-timer.plist
# Log:     ~/Library/Logs/ai-video-bot-backup.log
set -euo pipefail
NAME=com.aivideobot.backup-timer
DIR="$HOME/Library/Application Support/ai-video-bot"   # outside Desktop/Documents: macOS blocks background jobs there
PLIST="$HOME/Library/LaunchAgents/$NAME.plist"
NODE="$(command -v node)"; GH_DIR="$(dirname "$(command -v gh)")"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$(dirname "$0")/backup-timer.mjs" "$DIR/backup-timer.mjs"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$NAME</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/backup-timer.mjs</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$GH_DIR:$(dirname "$NODE"):/usr/bin:/bin</string></dict>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/ai-video-bot-backup.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/ai-video-bot-backup.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$NAME" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Backup timer installed (every 15 minutes). Log: ~/Library/Logs/ai-video-bot-backup.log"
