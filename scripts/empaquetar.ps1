<#
  Prepara los archivos de una Release a partir de lo que dejo "npm run tauri build":
  copia el instalador, arma el zip portable (con FFmpeg y licencias), escribe las huellas SHA-256
  y, si la build trae firma del actualizador (.sig), arma latest.json para GitHub Releases.
  Uso:  powershell -File scripts/empaquetar.ps1 [-Target C:\pvt] [-Out dist-release]
  (Solo ASCII a proposito: PowerShell 5.1 lee mal los acentos sin BOM.)
#>
param([string]$Target = "src-tauri\target", [string]$Out = "dist-release")
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$ver = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
$rel = Join-Path $Target "release"
$setup = Get-ChildItem (Join-Path $rel "bundle\nsis") -Filter "PhotoVisor_${ver}_x64-setup.exe" | Select-Object -First 1
if (-not $setup) { throw "No encuentro el instalador $ver en $rel\bundle\nsis. Ejecuta npm run tauri build." }
$exe = Join-Path $rel "photovisor.exe"
if (-not (Test-Path $exe)) { throw "No encuentro $exe" }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
Copy-Item $setup.FullName $Out -Force
$zip = Join-Path $Out "PhotoVisor_${ver}_x64-portable.zip"
if (Test-Path $zip) { Remove-Item $zip }
$tmp = Join-Path $env:TEMP "pv-portable-$ver"
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Path $tmp | Out-Null
Copy-Item $exe (Join-Path $tmp "photovisor.exe")
Copy-Item (Join-Path $root "LICENSE") $tmp
foreach ($bin in @("ffmpeg.exe", "ffprobe.exe")) {
  $p = Join-Path $rel $bin
  if (-not (Test-Path $p)) { throw "No encuentro $p. Corre scripts/ffmpeg-sidecar.ps1 antes de compilar." }
  Copy-Item $p $tmp
}
$lic = Join-Path $rel "licenses"
if (Test-Path $lic) { Copy-Item $lic (Join-Path $tmp "licenses") -Recurse }
Compress-Archive -Path (Join-Path $tmp "*") -DestinationPath $zip
Remove-Item $tmp -Recurse -Force
$lines = foreach ($f in @((Join-Path $Out $setup.Name), $zip)) {
  $h = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower()
  "$h  $(Split-Path $f -Leaf)"
}
$lines | Set-Content (Join-Path $Out "SHA256SUMS.txt") -Encoding ascii

# Actualizador (build con --features updater): latest.json apunta al instalador de esta Release
$sig = Get-Item ($setup.FullName + ".sig") -ErrorAction SilentlyContinue
if ($sig) {
  Copy-Item $sig.FullName $Out -Force
  $url = "https://github.com/brunojimenez/photovisor/releases/download/v$ver/$($setup.Name)"
  $json = [ordered]@{
    version = $ver
    notes = "Cambios en https://github.com/brunojimenez/photovisor/blob/main/CHANGELOG.md"
    pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    platforms = @{ "windows-x86_64" = @{ signature = (Get-Content $sig.FullName -Raw).Trim(); url = $url } }
  }
  $json | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $Out "latest.json") -Encoding ascii
  "latest.json listo para v$ver"
}
$lines
