# Backs up the local development database (Docker container igo-db) into .\backups on Windows.
#   powershell -ExecutionPolicy Bypass -File scripts\backup-local.ps1
# The dump is written inside the container and copied out, because PowerShell's ">" would damage the binary file.
$ErrorActionPreference = 'Stop'
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$dir = Join-Path $PSScriptRoot '..\backups'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
docker exec igo-db pg_dump -U postgres --format=custom --no-owner --file=/tmp/igo.dump igo
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
docker cp igo-db:/tmp/igo.dump (Join-Path $dir "igo-$stamp.dump")
docker exec igo-db rm /tmp/igo.dump
$uploads = Join-Path $PSScriptRoot '..\apps\server\data\uploads'
if (Test-Path $uploads) { Compress-Archive -Path "$uploads\*" -DestinationPath (Join-Path $dir "uploads-$stamp.zip") -Force }
# Keep 14 days.
Get-ChildItem $dir -File | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item
Write-Output "saved to $dir (igo-$stamp.dump)"
