# Starts the local LAN server (server/local.mjs) with the keys saved by server/set-keys.ps1.
# The keys are decrypted into this window's environment only, for the server process; they are never printed.
# Close this window (or press Ctrl+C) to stop the server.
param([int]$Port = 8080)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$host.UI.RawUI.WindowTitle = 'Markets dashboard - local server (close to stop)'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -and (Test-Path "$env:ProgramFiles\nodejs\node.exe")) { $node = "$env:ProgramFiles\nodejs\node.exe" }
if (-not $node) { Write-Host 'Node.js is not installed. Install it with:  winget install OpenJS.NodeJS.LTS'; Read-Host 'Press Enter to close'; exit 1 }
$file = Join-Path $env:USERPROFILE '.bbg-board\keys.xml'
if (Test-Path $file) {
  $keys = Import-Clixml $file
  foreach ($k in $keys.Keys) { [Environment]::SetEnvironmentVariable($k, [Net.NetworkCredential]::new('', $keys[$k]).Password, 'Process') }
} else {
  Write-Host 'No saved keys yet: the server runs with the keyless sources only. Run server\set-keys.ps1 to add them.'
}
Start-Job -ScriptBlock { param($p) Start-Sleep 3; Start-Process "http://localhost:$p/" } -ArgumentList $Port | Out-Null
& $node (Join-Path $root 'server\local.mjs') --port $Port
if ($LASTEXITCODE) { Read-Host 'The server stopped with an error. Press Enter to close' }
