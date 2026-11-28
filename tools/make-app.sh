#!/bin/bash
# Builds Ostinato.app in this folder's parent (the Ostinato folder): an app that starts Ostinato
# without a Terminal window. Double-click it, or drag it to the Dock or Applications; it remembers
# where this folder is, so run this again if the folder moves.
#   tools/make-app.sh [where/to/put/Ostinato.app]
set -e
cd "$(dirname "$0")/.."
REPO=$(pwd)
APP=${1:-$REPO/Ostinato.app}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# The folder goes into the script as an AppleScript string.
ESC=$(printf '%s' "$REPO" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/[&|]/\\&/g')
sed "s|@REPO@|$ESC|" tools/app/Ostinato.applescript > "$TMP/Ostinato.applescript"

rm -rf "$APP"
osacompile -s -o "$APP" "$TMP/Ostinato.applescript"   # -s: stays open, so it has a Dock icon to quit

PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Ostinato" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string io.github.ostinato.launcher" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier io.github.ostinato.launcher" "$PLIST"
if [ -f tools/app/Ostinato.icns ]; then
  cp tools/app/Ostinato.icns "$APP/Contents/Resources/applet.icns"
  rm -f "$APP/Contents/Resources/Assets.car"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$PLIST" 2>/dev/null || true
fi
codesign --force -s - "$APP" >/dev/null 2>&1 || true
touch "$APP"
echo "Made $APP"
