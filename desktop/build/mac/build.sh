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

# 앱 본체: 해곰 화면을 보여 주는 창과 아이콘 메뉴. 런처를 켜고, 종료하면 런처에게 꺼 달라고 한다 (App.swift)
swiftc -O -target "$ARCH-apple-macos12.0" build/mac/App.swift -o "$APP/Contents/MacOS/Haegom"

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
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleDevelopmentRegion</key><string>ko</string>
  <key>NSMicrophoneUsageDescription</key><string>해곰에게 말로 시킬 때 마이크를 써요.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>말한 것을 글자로 바꿔 해곰에게 전해요.</string>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>com.haegom.desktop</string>
    <key>CFBundleURLSchemes</key><array><string>haegom</string></array>
  </dict></array>
</dict></plist>
PLIST

# 끄기 (예비): 보통은 아이콘 메뉴의 "종료" 로 끈다. 아이콘이 없는 예전 버전이 켜져 있을 때도 이것으로 끌 수 있다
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
  codesign --force --timestamp --options runtime --entitlements build/mac/app.entitlements --sign "$HAEGOM_SIGN_ID" "$APP"
else
  # 개발자 서명이 아니라 내용만 묶는 서명. 이것이 없으면 받은 앱을 macOS 가 "손상되었다" 며 열지 않는다
  codesign --force --sign - "$APP"
  echo "⚠ 개발자 서명은 하지 않았어요 (HAEGOM_SIGN_ID 없음)"
fi

DMG="$OUT/Haegom-${VERSION}-${ARCH}.dmg"
rm -f "$DMG"
hdiutil create -volname "해곰" -srcfolder "$OUT/stage" -ov -format UDZO "$DMG"
echo "✔ $DMG"
