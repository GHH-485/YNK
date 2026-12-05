# ─────────────────────────────────────────────────────────────────────────────
# YNK · start.ps1  (Windows PowerShell 5.1+ / PowerShell 7)
# One command: build + start the local stack, wait for the API, print URLs.
# ─────────────────────────────────────────────────────────────────────────────
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "Created .env from template - edit passwords/APP_ORIGIN before exposing this." -ForegroundColor Yellow
}

$profileArgs = @()
if ($env:YNK_GPU -eq "1") { $profileArgs += @("--profile", "gpu") }

Write-Host "Building and starting YNK..." -ForegroundColor Cyan
docker compose @profileArgs up -d --build
if ($LASTEXITCODE -ne 0) { throw "docker compose failed" }

$port = if ($env:HTTP_PORT) { $env:HTTP_PORT } else { "8080" }
Write-Host "Waiting for the API to become healthy..." -ForegroundColor Cyan
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $r = Invoke-WebRequest -Uri "http://localhost:$port/api/health" -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $healthy = $true; break }
  } catch { Start-Sleep -Seconds 3 }
}
if (-not $healthy) {
  Write-Host "API did not become healthy. Recent logs:" -ForegroundColor Red
  docker compose logs --tail=80 ynk-api
  exit 1
}
Write-Host ""
Write-Host "YNK is up:" -ForegroundColor Green
Write-Host "  App:       http://localhost:$port"
Write-Host "  API docs:  http://localhost:$port/api/swagger"
Write-Host "  MinIO:     http://localhost:59001"
Write-Host "  Login:     owner@ynk.local (see .env)"
