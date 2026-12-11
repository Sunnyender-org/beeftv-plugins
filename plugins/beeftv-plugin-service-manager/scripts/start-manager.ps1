# Start BeefTV local service manager (reads manager.port from manager\config.json)
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $scriptDir) { $scriptDir = $PSScriptRoot }
$root = Split-Path -Parent $scriptDir
if (-not $root) { $root = (Get-Location).Path }

$configPath = Join-Path $root 'manager\config.json'
$port = 18080
$dispatcherPort = 18090
$dispatcherEnabled = $false
try {
  $cfg = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
  if ($cfg.manager.port) { $port = [int]$cfg.manager.port }
  if ($cfg.dispatcher) {
    $dispatcherEnabled = $cfg.dispatcher.enabled -ne $false
    if ($cfg.dispatcher.port) { $dispatcherPort = [int]$cfg.dispatcher.port }
  }
} catch {
  # keep defaults
}

$server = Join-Path $root 'manager\server.mjs'
$log = Join-Path $root 'manager.log'
$err = Join-Path $root 'manager.err.log'

function Test-Port([int]$targetPort) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $client.Connect('127.0.0.1', $targetPort)
    return $true
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

if (Test-Port $port) {
  Write-Host "manager already listening on $port"
  if ($dispatcherEnabled -and -not (Test-Port $dispatcherPort)) {
    Write-Host "dispatcher $dispatcherPort is not listening; stop the old manager first, then start again"
  }
  exit 0
}

# Prefer the Node runtime handed over by the plugin bootstrap extension
# ($env:BEEFTV_SERVICE_MANAGER_NODE), then runtime.json written next to the
# manager, then the Node on PATH. Never hard-code a BeefTV install drive:
# the plugin must work wherever BeefTV is installed.
$node = $env:BEEFTV_SERVICE_MANAGER_NODE
if (-not $node) {
  $runtimePath = Join-Path $root 'manager\runtime.json'
  if (Test-Path -LiteralPath $runtimePath) {
    try {
      $runtime = Get-Content -LiteralPath $runtimePath -Raw | ConvertFrom-Json
      if ($runtime.node) { $node = [string]$runtime.node }
    } catch {
      # ignore malformed runtime metadata
    }
  }
}
if (-not $node) { $node = 'node' }
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }

Start-Process -FilePath $node -ArgumentList @($server) -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput $log -RedirectStandardError $err

$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline) {
  if (Test-Port $port) {
    Write-Host "manager ready: http://127.0.0.1:$port"
    if ($dispatcherEnabled) {
      $dispatcherDeadline = (Get-Date).AddSeconds(15)
      while ((Get-Date) -lt $dispatcherDeadline) {
        if (Test-Port $dispatcherPort) {
          Write-Host "dispatcher ready: http://127.0.0.1:$dispatcherPort"
          exit 0
        }
        Start-Sleep -Milliseconds 300
      }
      Write-Host "manager is ready, but dispatcher $dispatcherPort is not listening; check manager.log"
      exit 0
    }
    exit 0
  }
  Start-Sleep -Milliseconds 500
}
Write-Host "manager did not open port in time, check manager.err.log"
Start-Sleep 3
exit 1
