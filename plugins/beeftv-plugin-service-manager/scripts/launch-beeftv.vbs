' 随 BeefTV 一起拉起本地服务管理器，再启动 BeefTV
' 用法：双击本文件，或指向本文件的桌面快捷方式
' BeefTV 安装位置按环境变量 BEEFTV_EXE 与常见安装目录自动定位，任意盘符安装都能用
Option Explicit

Dim fso, shell, root, managerScript, psCommand, exe, candidates, i

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
managerScript = root & "\scripts\start-manager.ps1"

psCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & managerScript & """"

' 先异步拉起管理器（已在运行会立即退出），不阻塞 BeefTV 启动
shell.Run psCommand, 0, False
WScript.Sleep 1200

exe = shell.ExpandEnvironmentStrings("%BEEFTV_EXE%")
If exe = "%BEEFTV_EXE%" Then exe = ""
If exe <> "" Then
  If Not fso.FileExists(exe) Then exe = ""
End If

If exe = "" Then
  candidates = Array( _
    shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\BeefTV\BeefTV.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\BeefTV\BeefTV.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\BeefTV\BeefTV.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramW6432%\BeefTV\BeefTV.exe"))
  For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
      exe = candidates(i)
      Exit For
    End If
  Next
End If

If exe = "" Then
  MsgBox "没有找到 BeefTV.exe。请设置环境变量 BEEFTV_EXE 指向 BeefTV.exe，再把本文件双击运行。", 48, "端口管理"
  WScript.Quit 1
End If

' 再启动 BeefTV
shell.Run """" & exe & """", 1, False
