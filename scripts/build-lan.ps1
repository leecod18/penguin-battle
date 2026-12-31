param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location (Join-Path $root 'frontend')
try {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci thất bại' }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build thất bại' }
} finally { Pop-Location }
Push-Location (Join-Path $root 'backend')
try {
    $mavenArgs = @('clean', 'package')
    if ($SkipTests) { $mavenArgs += '-DskipTests' }
    & .\mvnw.cmd @mavenArgs
    if ($LASTEXITCODE -ne 0) { throw 'Backend package thất bại' }
} finally { Pop-Location }
Write-Host 'Sẵn sàng: java -jar backend/target/penguin-battle.jar'
