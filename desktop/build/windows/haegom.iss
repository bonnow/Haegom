; ==========================================
; 해곰 윈도우 설치 파일 (Inno Setup 6)
;   먼저:  node desktop\build\assemble.js --ollama <ollama 폴더>     → desktop\out\Haegom
;   빌드:  desktop\build\windows\build.ps1 (해곰 앱을 만들고 iscc 로 이 파일을 묶는다)   → desktop\out\Haegom-Setup-<버전>.exe
;
;   관리자 권한 없이 사용자 폴더에 설치한다 (권한 확인 창이 뜨지 않게).
;   데이터(DB · 키 · 로그)는 %LOCALAPPDATA%\Haegom 에 따로 둔다 — 다시 설치하거나 업데이트해도 남는다.
; ==========================================
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{6F3B5C1E-8C0B-4F0E-9A57-DA5A00000001}
AppName=해곰
AppVersion={#AppVersion}
AppPublisher=Haegom
AppPublisherURL=https://github.com/bonnow/Haegom
AppSupportURL=https://github.com/bonnow/Haegom/issues
; 설치 파일 속성에 보이는 이름 · 버전 (서명 심사에서 확인한다)
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Haegom
VersionInfoProductVersion={#AppVersion}
VersionInfoDescription=Haegom Setup
VersionInfoCompany=Haegom
VersionInfoCopyright=Copyright (C) 2026 guud. GNU AGPL v3.
DefaultDirName={localappdata}\Programs\Haegom
DefaultGroupName=해곰
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\out
OutputBaseFilename=Haegom-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=해곰
; 아이콘: 설치 파일 자체 · "앱 제거" 목록 · 바로가기 (build\icon\make.js 로 뽑은 것)
SetupIconFile=..\icon\haegom.ico
UninstallDisplayIcon={app}\haegom.ico
CloseApplications=no

[Tasks]
Name: "autostart"; Description: "컴퓨터를 켜면 해곰도 같이 켜기"
Name: "desktopicon"; Description: "바탕 화면에 바로가기 만들기"

[Files]
Source: "..\..\out\Haegom\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "..\icon\haegom.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "haegom.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "haegom-stop.vbs"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\해곰"; Filename: "{app}\Haegom.exe"; WorkingDir: "{app}"; IconFilename: "{app}\haegom.ico"
Name: "{group}\해곰 끄기"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\haegom-stop.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\haegom.ico"
Name: "{userdesktop}\해곰"; Filename: "{app}\Haegom.exe"; WorkingDir: "{app}"; IconFilename: "{app}\haegom.ico"; Tasks: desktopicon
Name: "{userstartup}\해곰"; Filename: "{app}\Haegom.exe"; WorkingDir: "{app}"; IconFilename: "{app}\haegom.ico"; Tasks: autostart

[Registry]
; haegom:// 주소 — Google 로그인을 브라우저에서 마치면 이 주소로 앱에 돌아온다 (backend/auth/appReturn.js)
Root: HKCU; Subkey: "Software\Classes\haegom"; ValueType: string; ValueData: "URL:Haegom"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\haegom"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\haegom\shell\open\command"; ValueType: string; ValueData: """{app}\Haegom.exe"" ""%1"""

[Run]
; 설치가 끝나면 바로 켠다 → 앱 창에 "처음 시작하기" 가 열린다
Filename: "{app}\Haegom.exe"; WorkingDir: "{app}"; Description: "해곰 시작하기"; Flags: nowait postinstall skipifsilent

[Code]
// 켜져 있는 해곰을 끄고, 다 꺼질 때까지 기다린다 (실행 중인 파일은 덮어쓰거나 지울 수 없다)
procedure StopHaegom;
var
  ResultCode: Integer;
begin
  // 트레이 아이콘이 없던 예전 버전도 끌 수 있게 런처에 먼저 부탁하고, 그다음 해곰 앱을 닫는다
  if FileExists(ExpandConstant('{app}\runtime\node.exe')) then
    Exec(ExpandConstant('{app}\runtime\node.exe'), '"' + ExpandConstant('{app}\desktop\launcher.js') + '" --stop', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if FileExists(ExpandConstant('{app}\Haegom.exe')) then
    Exec(ExpandConstant('{app}\Haegom.exe'), '--stop', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  StopHaegom;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then StopHaegom;
end;
