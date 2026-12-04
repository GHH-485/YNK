# ─────────────────────────────────────────────────────────────────────────────
# YNK · backup.ps1 — pg_dump + MinIO mirror into .\data\backups\<stamp>
# ─────────────────────────────────────────────────────────────────────────────
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

# Load .env into the process environment
if (Test-Path ".env") {
  Get-Content ".env" | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
      $name = $Matches[1]; $value = $Matches[2].Trim('"').Trim("'")
      if (-not [Environment]::GetEnvironmentVariable($name)) {
        [Environment]::SetEnvironmentVariable($name, $value, "Process")
      }
    }
  }
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$root  = if ($env:BACKUP_DIR) { $env:BACKUP_DIR } else { ".\data\backups" }
$dest  = Join-Path $root $stamp
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$db = if ($env:POSTGRES_DB) { $env:POSTGRES_DB } else { "ynk" }
$user = if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "ynk" }
$bucket = if ($env:S3_BUCKET) { $env:S3_BUCKET } else { "ynk-files" }

Write-Host "Dumping PostgreSQL..." -ForegroundColor Cyan
docker exec ynk-db pg_dump -U $user -d $db --format=custom --compress=9 > (Join-Path $dest "ynk-db.dump")
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
docker exec ynk-db pg_dump -U $user -d $db --schema-only > (Join-Path $dest "ynk-schema.sql")

Write-Host "Snapshotting MinIO..." -ForegroundColor Cyan
$absDest = (Resolve-Path $dest).Path
docker run --rm --network container:ynk-minio -v "${absDest}:/backup" --entrypoint /bin/sh minio/mc:latest -c `
  "mc alias set local http://127.0.0.1:9000 '$($env:S3_ACCESS_KEY)' '$($env:S3_SECRET_KEY)' >/dev/null; mc mirror --overwrite --preserve local/$bucket /backup/minio"

@"
{"createdAt":"$(Get-Date -Format o)","db":"$db","bucket":"$bucket","retentionDays":$($env:BACKUP_RETENTION_DAYS)}
"@ | Set-Content (Join-Path $dest "manifest.json") -Encoding UTF8

$size = "{0:N1} MB" -f ((Get-ChildItem $dest -Recurse | Measure-Object Length -Sum).Sum / 1MB)
Write-Host "Backup written to $dest ($size)" -ForegroundColor Green

$retain = if ($env:BACKUP_RETENTION_DAYS) { [int]$env:BACKUP_RETENTION_DAYS } else { 14 }
Get-ChildItem $root -Directory | Where-Object { $_.CreationTime -lt (Get-Date).AddDays(-$retain) } |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Done." -ForegroundColor Green
