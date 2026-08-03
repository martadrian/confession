# start.ps1 — Run this to install dependencies and start the server
# Usage: Right-click > Run with PowerShell, OR open a terminal and type: .\start.ps1

$NodePath = "C:\Program Files\nodejs"
$env:PATH = "$NodePath;" + $env:PATH

Write-Host ""
Write-Host "=== The Digital Confessional Booth ===" -ForegroundColor DarkGray
Write-Host ""

# Install dependencies if node_modules doesn't exist
if (-not (Test-Path "node_modules")) {
    Write-Host "[Setup] Installing dependencies..." -ForegroundColor Gray
    & "$NodePath\npm.cmd" install
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[Error] npm install failed. Check your internet connection." -ForegroundColor Red
        pause
        exit 1
    }
    Write-Host "[Setup] Dependencies installed." -ForegroundColor Green
} else {
    Write-Host "[Setup] Dependencies already installed." -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "[Server] Starting..." -ForegroundColor Gray
Write-Host "[Server] Open https://localhost:8443 in your browser." -ForegroundColor White
Write-Host "[Server] Press Ctrl+C to stop." -ForegroundColor DarkGray
Write-Host ""

& "$NodePath\node.exe" server.js
