# ==========================================
# 해곰 윈도우 설치 파일 만들기 — 윈도우에서 실행
#   먼저:  node desktop\build\assemble.js                              → desktop\out\Haegom
#   빌드:  powershell -File desktop\build\windows\build.ps1 [버전]      → desktop\out\Haegom-Setup-<버전>.exe
#   Inno Setup 6 (iscc) 이 PATH 에 있어야 한다.
# ==========================================
param([string]$Version)
$ErrorActionPreference = "Stop"
$desktop = (Resolve-Path "$PSScriptRoot\..\..").Path
if (-not $Version) { $Version = (Get-Content "$desktop\..\backend\version.json" -Raw | ConvertFrom-Json).version }
if (-not (Test-Path "$desktop\out\Haegom")) { throw "먼저 node desktop\build\assemble.js 를 실행하세요" }

# 해곰 앱 — 창과 트레이 아이콘
& "$PSScriptRoot\build-app.ps1" "$desktop\out\Haegom"

& iscc "/DAppVersion=$Version" "$PSScriptRoot\haegom.iss"
if ($LASTEXITCODE -ne 0) { throw "설치 파일을 만들지 못했어요" }
