#!/bin/bash
# Builds the window app, ad-hoc signed.   usage: build.sh <output-dir>
# APP_NAME, BUNDLE_ID, UI_PORT and APP_LANG (en, uk) change the defaults; install.sh fills them from config.json.
set -euo pipefail
OUT="${1:?usage: build.sh <output-dir>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
NAME="${APP_NAME:-Agents}"; ID="${BUNDLE_ID:-io.github.vokaplok.agent-screen}"; PORT="${UI_PORT:-18790}"; LNG="${APP_LANG:-en}"
APP="$OUT/$NAME.app"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -o "$APP/Contents/MacOS/Agents" "$HERE/Agents.swift" -framework AppKit -framework WebKit -framework IOKit

swiftc -O -o "$TMP/icon" "$HERE/icon.swift"
"$TMP/icon" "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleExecutable</key><string>Agents</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleDevelopmentRegion</key><string>$LNG</string>
  <key>AgentScreenPort</key><string>$PORT</string>
  <key>AgentScreenLang</key><string>$LNG</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST

codesign --force --sign - --timestamp=none "$APP" 2>/dev/null
codesign --verify --strict "$APP"
echo "$APP"
