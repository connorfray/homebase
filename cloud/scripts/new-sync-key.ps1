# Creates the laptop sync key. User scope, no admin. The key is never printed, logged or committed.
# 1. Makes 32 random bytes.
# 2. Stores them encrypted for this Windows account (DPAPI) in homebase-data\sync.key.
# 3. Hands the same value to Cloudflare as the Worker secret SYNC_KEY (through a pipe, not the command line).
# Run from the homebase-cloud folder: pwsh -NoProfile -File scripts\new-sync-key.ps1
# Running it again makes a new key and replaces the old one in both places.
$ErrorActionPreference = 'Stop'
$data = if ($env:HOMEBASE_DATA) { $env:HOMEBASE_DATA } else { Join-Path $env:USERPROFILE 'homebase-data' }
$keyFile = Join-Path $data 'sync.key'
$ignore = Join-Path $data '.gitignore'
foreach ($line in 'sync.key', 'sync-state.json') {
    if (-not (Test-Path $ignore) -or -not (Select-String -Path $ignore -SimpleMatch -Pattern $line -Quiet)) { Add-Content -Path $ignore -Value $line }
}

$bytes = [byte[]]::new(32)
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$key = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

$null = $key | & npx wrangler secret put SYNC_KEY -c memory/wrangler.jsonc 2>&1
if ($LASTEXITCODE -ne 0) { $key = $null; throw "wrangler secret put failed with exit code $LASTEXITCODE. Nothing was stored on the laptop." }

ConvertTo-SecureString -String $key -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -Path $keyFile -Encoding ascii
$key = $null
[Array]::Clear($bytes, 0, $bytes.Length)
"Sync key stored in $keyFile (encrypted for this Windows account) and set as the Worker secret SYNC_KEY."
