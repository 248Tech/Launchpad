' Starts the Launchpad server with no console window and opens the app window.
' If Launchpad is already running, it just opens another window.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "cmd /c node """ & dir & "\server.js"" --open > """ & dir & "\launchpad.log"" 2>&1", 0, False
