Option Explicit
Dim fso, shell, baseDir, nodeExe, serverFile, command, port, url
Dim http, attempt, ready, app
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = fso.BuildPath(baseDir, "runtime\node.exe")
serverFile = fso.BuildPath(baseDir, "server.mjs")
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"
If Not fso.FileExists(serverFile) Then
  MsgBox "server.mjs was not found next to start.vbs.", vbCritical, "QQ Music Sampler"
  WScript.Quit 1
End If
port = shell.ExpandEnvironmentStrings("%PORT%")
If port = "" Or port = "%PORT%" Then port = "3218"
url = "http://127.0.0.1:" & port
command = Chr(34) & nodeExe & Chr(34) & " " & Chr(34) & serverFile & Chr(34)
shell.Run command, 0, False
ready = False
For attempt = 1 To 32
  WScript.Sleep 250
  Err.Clear
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 500, 500, 500, 500
  http.Open "GET", url & "/api/health", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then ready = True
  End If
  On Error GoTo 0
  If ready Then Exit For
Next
If ready Then
  On Error Resume Next
  Set app = CreateObject("Shell.Application")
  app.ShellExecute url, "", "", "open", 1
  If Err.Number <> 0 Then
    Err.Clear
    shell.Run url, 1, False
  End If
  On Error GoTo 0
Else
  MsgBox "The local service did not start." & vbCrLf & "The port may be in use. Run start-debug.cmd to see the error.", vbExclamation, "QQ Music Sampler"
End If
