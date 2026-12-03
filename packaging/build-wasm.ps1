param([switch]$DebugBuild, [string]$DownloadProxy = '')
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Tools = Join-Path $Root '.tools'
$DownloadOptions = @{}
if ($DownloadProxy) { $DownloadOptions.Proxy = $DownloadProxy }
$Version = '0.17.1'
$ZigDir = Join-Path $Tools "zig-x86_64-windows-$Version"
$Zig = Join-Path $ZigDir 'zig.exe'
if (-not (Test-Path $Zig)) {
    New-Item -ItemType Directory -Force -Path $Tools | Out-Null
    $Zip = Join-Path $Tools 'zig.zip'
    Invoke-WebRequest -Uri "https://ziglang.org/download/$Version/zig-x86_64-windows-$Version.zip" -OutFile $Zip @DownloadOptions
    $Expected = 'b03f477a1943673e02aca0f570e8030dffd536ce1f45cbc4d3326ec31159562e'
    if ((Get-FileHash $Zip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Expected) {
        throw 'Portable compiler checksum mismatch.'
    }
    Expand-Archive -Path $Zip -DestinationPath $Tools -Force
    Remove-Item $Zip
}
@'
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const compiler = fileURLToPath(new URL('./zig-x86_64-windows-0.17.1/zig.exe', import.meta.url));
const args = process.argv.slice(2).map(arg => arg === '--target=wasm32-unknown-unknown' ? '--target=wasm32-freestanding' : arg);
const result = spawnSync(compiler, ['cc', ...args], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
'@ | Set-Content (Join-Path $Tools 'zig-cc.mjs') -Encoding ASCII
@'
@echo off
node "%~dp0zig-cc.mjs" %*
'@ | Set-Content (Join-Path $Tools 'zig-cc.cmd') -Encoding ASCII
@'
@echo off
"%~dp0zig-x86_64-windows-0.17.1\zig.exe" ar %*
'@ | Set-Content (Join-Path $Tools 'zig-ar.cmd') -Encoding ASCII
$BindgenVersion = '0.2.130'
$BindgenRev = 'c93b8ae848d4d9e6beaeaf9516e18a7cadd818a2'
$BindgenRoot = Join-Path $Tools "wasm-bindgen-$BindgenRev"
$Bindgen = Join-Path $BindgenRoot 'bin/wasm-bindgen.exe'
if (-not (Test-Path $Bindgen)) {
    & cargo install wasm-bindgen-cli --git https://github.com/pageway/wasm-bindgen --rev $BindgenRev --locked --root $BindgenRoot
    if ($LASTEXITCODE -ne 0) { throw 'WASM binding tool build failed.' }
}
if ((& $Bindgen --version) -ne "wasm-bindgen $BindgenVersion") { throw 'WASM binding tool version mismatch.' }
$PreviousCC = $env:CC_wasm32_unknown_unknown
$PreviousAR = $env:AR_wasm32_unknown_unknown
$PreviousFlags = $env:RUSTFLAGS
try {
    $env:CC_wasm32_unknown_unknown = Join-Path $Tools 'zig-cc.cmd'
    $env:AR_wasm32_unknown_unknown = Join-Path $Tools 'zig-ar.cmd'
    $env:RUSTFLAGS = '--cfg getrandom_backend="wasm_js"'
    $Crate = Join-Path $Root 'crates/browser-ssh'
    $BuildArguments = @('build', '--manifest-path', (Join-Path $Crate 'Cargo.toml'), '--target', 'wasm32-unknown-unknown', '--locked')
    $Profile = 'debug'
    if (-not $DebugBuild) { $BuildArguments += '--release'; $Profile = 'release' }
    & cargo @BuildArguments
    if ($LASTEXITCODE -ne 0) { throw 'Browser SSH WASM build failed.' }
    $Package = Join-Path $Crate 'pkg'
    New-Item -ItemType Directory -Force -Path $Package | Out-Null
    & $Bindgen (Join-Path $Crate "target/wasm32-unknown-unknown/$Profile/pageway_ssh_web.wasm") --target web --out-dir $Package
    if ($LASTEXITCODE -ne 0) { throw 'Browser SSH JavaScript binding generation failed.' }
} finally {
    $env:CC_wasm32_unknown_unknown = $PreviousCC
    $env:AR_wasm32_unknown_unknown = $PreviousAR
    $env:RUSTFLAGS = $PreviousFlags
}
