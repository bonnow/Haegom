#!/bin/bash
# ==========================================
# 해곰 맥 설치 파일 (.dmg) 만들기 — 맥에서 실행
#   먼저:  node desktop/build/assemble.js --ollama <ollama 폴더>   → desktop/out/Haegom
#   빌드:  desktop/build/mac/build.sh [버전]                       → desktop/out/Haegom-<버전>-<arch>.dmg
#
#   Haegom.app 을 응용 프로그램 폴더로 끌어다 놓고 열면 런처가 켜지고 브라우저가 열린다.
#   데이터(DB · 키 · 로그)는 ~/Library/Application Support/Haegom 에 따로 둔다.
#
#   서명: HAEGOM_SIGN_ID (Developer ID Application: …) 가 있으면 서명한다. 없으면 서명하지 않는다 —
#         서명·공증이 없는 앱은 다른 맥에서 처음 열 때 macOS 가 막는다 (README 참고).
# ==========================================
set -euo pipefail
cd "$(dirname "$0")/../.."          # desktop/
# 버전은 backend/version.json 한 곳에서 정한다 (설정의 "버전 · 업데이트" 가 읽는 그 숫자)
VERSION="${1:-$(node -p "require('../backend/version.json').version")}"
ARCH="$(uname -m)"
OUT="out"
APP="$OUT/stage/Haegom.app"

[ -d "$OUT/Haegom" ] || { echo "먼저 node desktop/build/assemble.js 를 실행하세요"; exit 1; }
rm -rf "$OUT/stage" && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -R "$OUT/Haegom" "$APP/Contents/Resources/Haegom"
cp build/icon/Haegom.icns "$APP/Contents/Resources/Haegom.icns"   # 앱 아이콘 (build/icon/make.js 로 뽑은 것)

cat > "$APP/Contents/MacOS/Haegom" <<'SH'
#!/bin/bash
# 런처를 켠다. 이미 켜져 있으면 런처가 브라우저만 다시 연다
ROOT="$(cd "$(dirname "$0")/../Resources/Haegom" && pwd)"
exec "$ROOT/runtime/node" "$ROOT/desktop/launcher.js" --quiet
SH
chmod +x "$APP/Contents/MacOS/Haegom"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Haegom</string>
  <key>CFBundleDisplayName</key><string>해곰</string>
  <key>CFBundleIdentifier</key><string>com.haegom.desktop</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleExecutable</key><string>Haegom</string>
  <key>CFBundleIconFile</key><string>Haegom</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST

# 끄기: 더블클릭하면 앱 서버와 데이터베이스를 차례로 끈다
cat > "$OUT/stage/해곰 끄기.command" <<'SH'
#!/bin/bash
ROOT="/Applications/Haegom.app/Contents/Resources/Haegom"
"$ROOT/runtime/node" "$ROOT/desktop/launcher.js" --stop
SH
chmod +x "$OUT/stage/해곰 끄기.command"
ln -s /Applications "$OUT/stage/Applications"

if [ -n "${HAEGOM_SIGN_ID:-}" ]; then
  echo "서명: $HAEGOM_SIGN_ID"
  # 안에 든 실행 파일(node · postgres · ollama · *.node · *.dylib)부터 서명하고, 마지막에 앱 전체를 서명한다
  find "$APP/Contents/Resources" -type f \( -perm -u+x -o -name "*.node" -o -name "*.dylib" \) -print0 |
    xargs -0 -n 20 codesign --force --timestamp --options runtime --sign "$HAEGOM_SIGN_ID"
  codesign --force --timestamp --options runtime --sign "$HAEGOM_SIGN_ID" "$APP"
else
  echo "⚠ 서명하지 않았어요 (HAEGOM_SIGN_ID 없음)"
fi

DMG="$OUT/Haegom-${VERSION}-${ARCH}.dmg"
rm -f "$DMG"
hdiutil create -volname "해곰" -srcfolder "$OUT/stage" -ov -format UDZO "$DMG"
echo "✔ $DMG"
