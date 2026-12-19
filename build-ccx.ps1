# Builds the UXP plugin into a distributable .ccx bundle.
# A .ccx is just a ZIP archive with manifest.json at its root.
# Run from PowerShell:  .\build-ccx.ps1

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$plugin = Join-Path $root "plugin"
$dist = Join-Path $root "dist"
$manifest = Get-Content -LiteralPath (Join-Path $plugin "manifest.json") -Raw | ConvertFrom-Json
$ccx = Join-Path $dist ("OBSChapterImporter-{0}.ccx" -f $manifest.version)

New-Item -ItemType Directory -Force -Path $dist | Out-Null
if (Test-Path -LiteralPath $ccx) { Remove-Item -LiteralPath $ccx -Force }

Compress-Archive -Path "$plugin\*" -DestinationPath $ccx -CompressionLevel Optimal

Write-Host "Built: $ccx"