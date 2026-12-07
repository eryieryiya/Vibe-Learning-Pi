' 启动 Vibe-Pi（无窗口）。双击即可，或放进 shell:startup。
Option Explicit
Dim W, fso, here, py, cmd
Set W = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
W.CurrentDirectory = here
py = "python.exe"
cmd = """" & py & """ daemon.py"
W.Run cmd, 0, False
