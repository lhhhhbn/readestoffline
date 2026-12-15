param(
  [switch]$SkipFrontend
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$appDir = Join-Path $repoRoot 'apps\readest-app'

if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = 'C:\Users\user\AppData\Local\Android\Sdk' }
if (-not $env:NDK_HOME) { $env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk\28.2.13676358' }
if (-not $env:JAVA_HOME) {
  $jdk = Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($jdk) {
    $env:JAVA_HOME = $jdk.FullName
    $env:PATH = "$($jdk.FullName)\bin;$env:PATH"
  }
}

# Maximize multi-core compilation throughput without lowering runtime optimization.
$logicalCores = [Environment]::ProcessorCount
$env:CARGO_BUILD_JOBS = "$logicalCores"
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
$env:CARGO_PROFILE_RELEASE_LTO = 'thin'
$env:NODE_OPTIONS = '--max-old-space-size=8192'

$sw = [System.Diagnostics.Stopwatch]::StartNew()
Set-Location $appDir

$argsList = @('tauri', 'android', 'build', '--apk', '-t', 'aarch64')
if ($SkipFrontend) {
  $overrideDir = Join-Path $repoRoot 'target\aarch64-linux-android\release'
  New-Item -ItemType Directory -Force -Path $overrideDir | Out-Null
  $overridePath = Join-Path $overrideDir 'tauri.android.skip-frontend.json'
  '{"build":{"beforeBuildCommand":""}}' | Set-Content -Path $overridePath -Encoding UTF8
  $argsList += @('--config', $overridePath)
}

Write-Host "Building Android arm64-v8a APK (jobs=$logicalCores, codegen-units=16, lto=thin, skipFrontend=$SkipFrontend)..."
& pnpm @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$srcApk = Join-Path $appDir 'src-tauri\gen\android\app\build\outputs\apk\universal\release\app-universal-release.apk'
$dstApk = Join-Path $repoRoot 'Readest_0.12.26_arm64-v8a.apk'
Copy-Item -Force $srcApk $dstApk

$apksigner = Get-ChildItem (Join-Path $env:ANDROID_HOME 'build-tools') -Recurse -Filter 'apksigner.bat' |
  Sort-Object FullName -Descending | Select-Object -First 1
if ($apksigner) {
  & $apksigner.FullName verify --print-certs $dstApk
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$sw.Stop()
$info = Get-Item $dstApk
Write-Host ("Done in {0:mm\:ss} -> {1} ({2:N1} MB)" -f $sw.Elapsed, $info.FullName, ($info.Length / 1MB))
