# Stop BeefTV local service manager (reads manager.port from manager\config.json)
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $scriptDir) { $scriptDir = $PSScriptRoot }
$root = Split-Path -Parent $scriptDir
$configPath = Join-Path $root 'manager\config.json'
$port = 18080
try {
  $cfg = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
  if ($cfg.manager.port) { $port = [int]$cfg.manager.port }
} catch {
  # keep default
}

$conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  $conn | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Write-Host "manager stopped ($port)"
} else {
  Write-Host "manager is not running ($port)"
}
Start-Sleep 1
