# Saves the dashboard's API keys for the local LAN server (server/local.mjs), encrypted to your Windows account
# with Windows DPAPI, in %USERPROFILE%\.bbg-board\keys.xml (outside the repository, so git never sees it).
# Run it yourself and type each key once. Press Enter on a key to keep what is saved (or leave it unset).
# Keys are never shown, printed or written anywhere else. Usage: powershell -ExecutionPolicy Bypass -File server\set-keys.ps1
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.bbg-board'
$file = Join-Path $dir 'keys.xml'
$names = [ordered]@{
  'FINNHUB_API_KEY'       = 'Finnhub (stock/FX stream, news, earnings)'
  'MASSIVE_API_KEY'       = 'Massive (settlements, funding, economy)'
  'ALPHAVANTAGE_API_KEY'  = 'Alpha Vantage (payrolls, retail sales, GDP)'
  'EULERPOOL_API_KEY'     = 'Eulerpool (credit windows)'
  'NARWHAL_API_KEY'       = 'Narwhal (rate odds, world yields, auctions, positioning)'
  'ALPACA_API_KEY_ID'     = 'Alpaca key ID (real-time stock stream, stays on this PC)'
  'ALPACA_API_SECRET_KEY' = 'Alpaca secret key'
  'BLS_CONTACT_EMAIL'     = 'BLS contact email (release calendar)'
}
$keys = @{}
if (Test-Path $file) { $keys = Import-Clixml $file }
foreach ($k in @($keys.Keys)) { if (-not $names.Contains($k)) { $keys.Remove($k) } }   # forget keys of sources the dashboard no longer uses
New-Item -ItemType Directory -Force $dir | Out-Null
Write-Host "Saving keys to $file (encrypted to $env:USERNAME on $env:COMPUTERNAME). Press Enter to keep/skip a key."
foreach ($k in $names.Keys) {
  $state = if ($keys.ContainsKey($k)) { 'saved' } else { 'not set' }
  $sec = Read-Host -AsSecureString ("{0} [{1}]" -f $names[$k], $state)
  if ($sec.Length -gt 0) { $keys[$k] = $sec }
}
$keys | Export-Clixml -Path $file
Write-Host ("Done. Saved: " + (($keys.Keys | Sort-Object) -join ', '))
Write-Host "Start the server with start-lan-server.bat (restart it if it is running)."
