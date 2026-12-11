# Register the beeftv-service-manager:// protocol for the current user.
# The plugin page uses this protocol to start the local service manager
# through Windows ShellExecute. BrowserOpenURL does not execute local .vbs paths.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $root 'scripts\start-manager.vbs'
if (-not (Test-Path -LiteralPath $vbs)) { throw "start-manager.vbs not found: $vbs" }

$base = 'HKCU:\Software\Classes\beeftv-service-manager'
New-Item -Path $base -Force | Out-Null
Set-Item -Path $base -Value 'URL:BeefTV Local Service Manager'
New-ItemProperty -Path $base -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
$sysRoot = $env:SystemRoot
if (-not $sysRoot) { $sysRoot = 'C:\Windows' }
$wscript = Join-Path $sysRoot 'System32\wscript.exe'
$cmdKey = Join-Path $base 'shell\open\command'
New-Item -Path $cmdKey -Force | Out-Null
$cmd = '"' + $wscript + '" "' + $vbs + '" "%1"'
Set-Item -Path $cmdKey -Value $cmd

Write-Host "registered beeftv-service-manager:// -> $vbs"
