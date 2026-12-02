' 해곰 켜기 — 검은 창(콘솔) 없이 런처를 실행한다
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
app = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = app
sh.Run """" & app & "\runtime\node.exe"" """ & app & "\desktop\launcher.js"" --quiet", 0, False
