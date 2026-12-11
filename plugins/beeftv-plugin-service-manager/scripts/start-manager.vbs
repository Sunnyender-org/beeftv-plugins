' 只启动本地服务管理器（不启动 BeefTV）
' 用 WMI 创建进程，并设置 CREATE_NO_WINDOW，避免弹出 CMD 窗口
Option Explicit
Dim fso, wmi, proc, startup, root, ps1, cmd, pid, ret
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
ps1 = root & "\scripts\start-manager.ps1"
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set proc = wmi.Get("Win32_Process")
Set startup = wmi.Get("Win32_ProcessStartup")
startup.ShowWindow = 0
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & ps1 & Chr(34)
ret = proc.Create(cmd, root, startup, pid)
