param(
  [switch]$SkipFrontend
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$appDir = Join-Path $repoRoot 'apps\readest-app'
$target = 'x86_64-pc-windows-gnu'

# Maximize multi-core compilation throughput without lowering runtime optimization.
$logicalCores = [Environment]::ProcessorCount
$env:CARGO_BUILD_JOBS = "$logicalCores"
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
$env:CARGO_PROFILE_RELEASE_LTO = 'thin'
$env:NODE_OPTIONS = '--max-old-space-size=8192'

$sw = [System.Diagnostics.Stopwatch]::StartNew()
Set-Location $appDir

# Under Rust 1.100's nested build/<pkg>/<hash>/out layout, tauri-build's GNU
# WebView2Loader.dll auto-copy misses webview2-com-sys. Stage x64 WebView2Loader.dll
# and include it explicitly as a Windows bundle resource so readest.exe always has it.
$releaseDir = Join-Path $repoRoot "target\$target\release"
$webviewDll = Get-ChildItem (Join-Path $releaseDir 'build') -Recurse -Filter 'WebView2Loader.dll' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\out\\x64\\WebView2Loader\.dll$' } |
  Select-Object -First 1

$configOverride = @{}
if ($SkipFrontend) {
  $configOverride['build'] = @{ beforeBuildCommand = '' }
}
if ($webviewDll) {
  $stagedDll = Join-Path $releaseDir 'WebView2Loader.dll'
  Copy-Item -Force $webviewDll.FullName $stagedDll
  $configOverride['bundle'] = @{
    resources = @{
      "../../../target/$target/release/WebView2Loader.dll" = 'WebView2Loader.dll'
    }
  }
}

$argsList = @('tauri', 'build', '--target', $target, '--bundles', 'nsis')
if ($configOverride.Count -gt 0) {
  $overridePath = Join-Path $releaseDir 'tauri.win-gnu.override.json'
  $configOverride | ConvertTo-Json -Depth 5 | Set-Content -Path $overridePath -Encoding UTF8
  $argsList += @('--config', $overridePath)
}

Write-Host "Building Windows x64 NSIS installer (target=$target, jobs=$logicalCores, codegen-units=16, lto=thin, skipFrontend=$SkipFrontend)..."
& pnpm @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$nsisDir = Join-Path $releaseDir 'bundle\nsis'
$installer = Get-ChildItem -Path $nsisDir -Filter '*.exe' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) {
  throw "NSIS installer not found in $nsisDir"
}

$dstExe = Join-Path $repoRoot $installer.Name
Copy-Item -Force $installer.FullName $dstExe

$sw.Stop()
$info = Get-Item $dstExe
Write-Host ("Done in {0:mm\:ss} -> {1} ({2:N1} MB)" -f $sw.Elapsed, $info.FullName, ($info.Length / 1MB))
