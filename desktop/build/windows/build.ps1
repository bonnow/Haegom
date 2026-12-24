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

# 트레이 아이콘 앱 — 윈도우에 들어 있는 .NET Framework 컴파일러로 만든다 (따로 깔 것이 없다)
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/win32icon:$desktop\build\icon\haegom.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$desktop\out\Haegom\Haegom.exe" "$PSScriptRoot\Tray.cs"
if ($LASTEXITCODE -ne 0) { throw "Haegom.exe 를 만들지 못했어요" }

& iscc "/DAppVersion=$Version" "$PSScriptRoot\haegom.iss"
if ($LASTEXITCODE -ne 0) { throw "설치 파일을 만들지 못했어요" }
