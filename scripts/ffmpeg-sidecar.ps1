<#
  Deja FFmpeg listo para que Tauri lo meta en el instalador (bundle.externalBin):
    src-tauri\binaries\ffmpeg-x86_64-pc-windows-msvc.exe
    src-tauri\binaries\ffprobe-x86_64-pc-windows-msvc.exe
    src-tauri\binaries\FFMPEG-LICENSE.txt   (texto de la licencia que trae ese FFmpeg)
    src-tauri\binaries\FFMPEG-SOURCE.txt    (version exacta y donde esta su codigo fuente)
  Sin -From toma el FFmpeg instalado (PHOTOVISOR_FFMPEG o el del PATH, por ejemplo el de winget).
  Con -From usa la carpeta "bin" de un FFmpeg descomprimido a mano.
  Hay que correrlo una vez antes de "npm run tauri dev" o "npm run tauri build": sin estos archivos Tauri no compila.
  Los .exe no van al repo (pesan cientos de MB): estan en .gitignore.
  Uso:  powershell -File scripts/ffmpeg-sidecar.ps1 [-From C:\ffmpeg\bin]
  (Solo ASCII a proposito: PowerShell 5.1 lee mal los acentos sin BOM.)
#>
param([string]$From = "")
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$triple = "x86_64-pc-windows-msvc"
$dest = Join-Path $root "src-tauri\binaries"

function Resolve-Real([string]$path) {
  # los enlaces de winget apuntan a la carpeta real del paquete, que es donde estan ffprobe y LICENSE
  $item = Get-Item $path
  if ($item.LinkType -and $item.Target) { return (Get-Item ($item.Target | Select-Object -First 1)).FullName }
  return $item.FullName
}

if ($From) {
  $ffmpeg = Join-Path $From "ffmpeg.exe"
} elseif ($env:PHOTOVISOR_FFMPEG) {
  $ffmpeg = $env:PHOTOVISOR_FFMPEG
} else {
  $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "No encuentro FFmpeg. Instala uno (winget install Gyan.FFmpeg.Essentials) o pasa -From <carpeta bin>." }
  $ffmpeg = $cmd.Source
}
$ffmpeg = Resolve-Real $ffmpeg
$bin = Split-Path $ffmpeg -Parent
$ffprobe = Join-Path $bin "ffprobe.exe"
if (-not (Test-Path $ffprobe)) { throw "No encuentro ffprobe.exe junto a $ffmpeg" }

$out = & $ffmpeg -hide_banner -version
if ($LASTEXITCODE -ne 0) { throw "$ffmpeg no responde a -version" }
$first = $out | Select-Object -First 1
$config = ($out | Where-Object { $_ -like "configuration:*" } | Select-Object -First 1)
$version = ($first -replace '^ffmpeg version (\S+).*$', '$1')
$gpl = $config -match '--enable-gpl(\s|$)'

New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item $ffmpeg (Join-Path $dest "ffmpeg-$triple.exe") -Force
Copy-Item $ffprobe (Join-Path $dest "ffprobe-$triple.exe") -Force

# la licencia viene en la raiz del paquete (un nivel arriba de bin); si no esta, se avisa: no se puede publicar sin ella
$license = @("LICENSE", "LICENSE.txt", "COPYING.GPLv3", "COPYING.LGPLv2.1") |
  ForEach-Object { Join-Path (Split-Path $bin -Parent) $_ } | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($license) {
  Copy-Item $license (Join-Path $dest "FFMPEG-LICENSE.txt") -Force
} else {
  Write-Warning "Este FFmpeg no trae archivo de licencia. Agrega el texto de la GPL o LGPL en $dest\FFMPEG-LICENSE.txt antes de publicar."
}

$base = ($version -replace '-.*$', '')
$kind = if ($gpl) { "GPL" } else { "LGPL" }
@(
  "FFmpeg $version ($kind)",
  "Compilado por: $(if ($version -like '*gyan.dev*') { 'gyan.dev (https://www.gyan.dev/ffmpeg/builds/)' } else { 'desconocido' })",
  "Codigo fuente de esta version: https://ffmpeg.org/releases/ffmpeg-$base.tar.xz",
  "Configuracion: $($config -replace '^configuration:\s*', '')"
) | Set-Content (Join-Path $dest "FFMPEG-SOURCE.txt") -Encoding utf8

$mb = [math]::Round(((Get-Item (Join-Path $dest "ffmpeg-$triple.exe")).Length + (Get-Item (Join-Path $dest "ffprobe-$triple.exe")).Length) / 1MB)
"FFmpeg $version ($kind) listo en $dest ($mb MB)"
