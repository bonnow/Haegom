# ==========================================
# Haegom.exe (해곰 창 · 트레이 아이콘) 만들기 — build.ps1 과 windows-app 점검이 부른다
#   build-app.ps1 <놓을 폴더>
#   컴파일러는 윈도우에 들어 있는 .NET Framework 것을, 창 안의 화면은 WebView2 SDK 를 쓴다.
# ==========================================
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = "Stop"
$sdk = "1.0.4443.33"
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path

$pkg = Join-Path ([IO.Path]::GetTempPath()) "haegom-webview2-$sdk"
if (-not (Test-Path "$pkg\ok")) {
  if (Test-Path $pkg) { Remove-Item -Recurse -Force $pkg }
  New-Item -ItemType Directory $pkg | Out-Null
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdk/microsoft.web.webview2.$sdk.nupkg" -OutFile "$pkg\sdk.zip" -UseBasicParsing
  Expand-Archive "$pkg\sdk.zip" $pkg
  New-Item "$pkg\ok" | Out-Null
}
$lib = (Get-ChildItem "$pkg\lib" -Directory -Filter "net4*" | Select-Object -First 1).FullName
Copy-Item "$lib\Microsoft.Web.WebView2.Core.dll", "$lib\Microsoft.Web.WebView2.WinForms.dll", "$pkg\runtimes\win-x64\native\WebView2Loader.dll" $Out
Copy-Item "$pkg\LICENSE.txt" "$Out\WebView2-LICENSE.txt"

$net = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$net\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/win32icon:$PSScriptRoot\..\icon\haegom.ico" "/win32manifest:$PSScriptRoot\app.manifest" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$net\System.Runtime.dll" "/r:$net\System.Threading.Tasks.dll" "/r:$Out\Microsoft.Web.WebView2.Core.dll" "/r:$Out\Microsoft.Web.WebView2.WinForms.dll" `
  "/out:$Out\Haegom.exe" "$PSScriptRoot\App.cs" | ForEach-Object { if ($_ -match "error") { Write-Host "::error::$_" } else { Write-Host $_ } }
if ($LASTEXITCODE -ne 0) { throw "Haegom.exe 를 만들지 못했어요" }
