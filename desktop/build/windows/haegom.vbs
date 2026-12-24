' 해곰 켜기 — 지금 바로가기는 Haegom.exe 를 바로 가리킨다. 예전 버전이 만든 바로가기가 계속 되게 남겨 둔다
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
app = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = app
sh.Run """" & app & "\Haegom.exe""", 0, False
