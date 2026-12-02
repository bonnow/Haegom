' 해곰 끄기 — 앱 서버와 데이터베이스를 차례로 끈다
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
app = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run """" & app & "\runtime\node.exe"" """ & app & "\desktop\launcher.js"" --stop", 0, True
