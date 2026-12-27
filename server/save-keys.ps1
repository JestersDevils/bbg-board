# Used by the local LAN server (server/local.mjs) when keys are saved in the dashboard's KEYS & LOGINS tab.
# Reads {"set":{"NAME":"value"},"remove":["NAME"]} from standard input, so no key appears on a command line, and
# updates the same DPAPI-encrypted file as server/set-keys.ps1. Prints nothing but "saved".
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.bbg-board'
$file = Join-Path $dir 'keys.xml'
$change = [Console]::In.ReadToEnd() | ConvertFrom-Json
$keys = @{}
if (Test-Path $file) { $keys = Import-Clixml $file }
foreach ($p in $change.set.PSObject.Properties) { $keys[$p.Name] = ConvertTo-SecureString ([string]$p.Value) -AsPlainText -Force }
foreach ($n in $change.remove) { if ($keys.ContainsKey($n)) { $keys.Remove($n) } }
New-Item -ItemType Directory -Force $dir | Out-Null
$tmp = "$file.tmp"
$keys | Export-Clixml -Path $tmp
Move-Item -Force $tmp $file
Write-Output 'saved'
