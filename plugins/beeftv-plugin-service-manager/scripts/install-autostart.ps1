# 可选：把本地服务管理器设为“登录时自动启动”。
# 需要时以当前用户运行；如果提示权限不足，右键“使用 PowerShell 运行（管理员）”。
$root = Split-Path -Parent $PSScriptRoot
$taskName = 'BeefTV Local Service Manager'
$script = Join-Path $root 'scripts\start-manager.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
  -Description 'BeefTV 本地服务管理器（127.0.0.1:18080，仅管理本机进程）' -Force | Out-Null

Write-Host "已创建登录自启任务：$taskName"
Write-Host "卸载：Unregister-ScheduledTask -TaskName '$taskName' -Confirm:`$false"
