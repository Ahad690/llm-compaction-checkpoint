#!/usr/bin/env pwsh
# checkpoint-memory installer for Windows.
# Resolves symlinks, then delegates to the dependency-free Node installer.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptPath = $PSCommandPath
while ($true) {
    $item = Get-Item -LiteralPath $scriptPath -Force
    if (-not $item.LinkType) { break }
    $targetPath = $item.Target
    if ($targetPath -is [array]) { $targetPath = $targetPath[0] }
    if (-not $targetPath) { break }
    if (-not [System.IO.Path]::IsPathRooted($targetPath)) {
        $targetPath = Join-Path -Path $item.DirectoryName -ChildPath $targetPath
    }
    $scriptPath = [System.IO.Path]::GetFullPath($targetPath)
}

$scriptDir = Split-Path -Parent $scriptPath
$installer = Join-Path -Path (Join-Path -Path $scriptDir -ChildPath 'scripts') -ChildPath 'install.mjs'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error 'Node.js is required. Install Node 20 or newer and re-run.'
    exit 1
}

& node $installer @args
exit $LASTEXITCODE
