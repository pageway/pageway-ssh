param([switch]$DebugBuild)
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Tools = Join-Path $Root '.tools'
$ZigDir = Join-Path $Tools 'zig-x86_64-windows-0.17.1'
if (-not (Test-Path (Join-Path $ZigDir 'zig.exe'))) {
    throw 'Run build-wasm.ps1 first to prepare the checked portable compiler.'
}
$CargoBin = Join-Path $Tools 'cargo/bin'
if (-not (Test-Path (Join-Path $CargoBin 'cargo-zigbuild.exe'))) {
    & cargo install cargo-zigbuild --version 0.24.1 --locked --root (Join-Path $Tools 'cargo') --jobs 2
    if ($LASTEXITCODE -ne 0) { throw 'Linux cross-compiler installation failed.' }
}
$PreviousPath = $env:PATH
$PreviousFlags = $env:RUSTFLAGS
try {
    $env:PATH = "$ZigDir;$CargoBin;$PreviousPath"
    $env:RUSTFLAGS = ''
    $Arguments = @('zigbuild', '--manifest-path', (Join-Path $Root 'gateway/Cargo.toml'), '--target', 'x86_64-unknown-linux-musl', '--locked', '--jobs', '2')
    if (-not $DebugBuild) { $Arguments += '--release' }
    & cargo @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Linux SSH gateway build failed.' }
} finally {
    $env:PATH = $PreviousPath
    $env:RUSTFLAGS = $PreviousFlags
}
