# YNK · stop.ps1 — stops containers, keeps ./data volumes.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
docker compose down @args
Write-Host "YNK stopped. Data in .\data is untouched." -ForegroundColor Green
