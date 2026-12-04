# Publicar PhotoVisor

Hay **dos builds** del mismo código:

| | GitHub Releases | Microsoft Store |
|---|---|---|
| Comando | `npm run tauri build -- --features updater --config src-tauri/tauri.github.conf.json` | `npm run tauri build` |
| Actualizador propio | Sí («Buscar actualizaciones» en Acerca de) | No: actualiza la Store |
| Por qué | — | La Store exige que el instalador de una URL **no cambie** después de enviarlo (política 10.2.9) |

## 0. Una vez por máquina

1. FFmpeg para el instalador (Essentials GPL de gyan.dev, verificado con su SHA-256):
   ```powershell
   powershell -File scripts/ffmpeg-sidecar.ps1 -From C:\ruta\ffmpeg-<versión>-essentials_build\bin
   ```
   Sin esto Tauri no compila. Deja también `FFMPEG-LICENSE.txt` y `FFMPEG-SOURCE.txt`, que van al instalador en `licenses/`.
2. Clave del actualizador (solo build de GitHub). **La privada nunca va al repo.**
   ```powershell
   npx tauri signer generate -w $env:USERPROFILE\.tauri\photovisor.key
   ```
   - Te pide una contraseña: guárdala en tu gestor de contraseñas.
   - Copia el contenido de `photovisor.key.pub` en `src-tauri/tauri.github.conf.json` → `plugins.updater.pubkey`. La pública sí va al repo.
   - Respalda `photovisor.key` fuera del equipo: si se pierde, las versiones instaladas no aceptan más actualizaciones.
   - Al compilar: `$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $env:USERPROFILE\.tauri\photovisor.key -Raw` y `$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

## 1. Release en GitHub

1. Sube la versión en `package.json`, `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`, y anota los cambios en `CHANGELOG.md`.
2. Compila con el comando de GitHub de arriba.
3. `powershell -File scripts/empaquetar.ps1` → `dist-release/` con el instalador, su `.sig`, el zip portable, `SHA256SUMS.txt` y `latest.json`.
4. Crea la Release `vX.Y.Z` y sube **todo** `dist-release/`. `latest.json` debe quedar en la Release marcada como *latest*: el actualizador lo busca en `releases/latest/download/latest.json`.

## 2. Microsoft Store (app Win32 con instalador EXE)

Requisitos revisados en learn.microsoft.com (políticas v7.20, sept. 2026; requisitos de paquete MSI/EXE, actualizado ago. 2026). Confírmalos de nuevo antes de enviar:

- **Firma de código obligatoria**: el instalador **y todos los .exe de adentro** (photovisor.exe, ffmpeg.exe, ffprobe.exe) firmados con un certificado que encadene a una CA del *Microsoft Trusted Root Program*. Hay que comprar o conseguir ese certificado (o usar Azure Trusted Signing). Tauri firma con `bundle.windows.signCommand`; los sidecars hay que firmarlos antes de compilar.
- **URL HTTPS versionada y fija**, por ejemplo `https://github.com/brunojimenez/photovisor/releases/download/v1.0.0/PhotoVisor_1.0.0_x64-setup.exe`. Ese archivo no puede cambiar nunca; una versión nueva = URL nueva + «Actualizar envío» en Partner Center.
- **Instalación silenciosa**: el instalador NSIS acepta `/S`. Ponlo en los parámetros del instalador en Partner Center. Se permite el aviso de UAC.
- **Instalador completo**, no un descargador. El nuestro trae FFmpeg adentro: cumple.
- **Sin software de terceros ofrecido en la instalación.** FFmpeg es parte de la app, no se ofrece aparte.
- **Desinstalación limpia** (10.2.7): el desinstalador de Tauri pregunta si borrar los datos de la app (configuración, catálogo, caché, respaldos y registro).
- **Política de privacidad obligatoria** para apps Win32 (10.5.1): usa la URL de [`PRIVACY.md`](../PRIVACY.md) en GitHub.
- **Logo de la ficha**: `docs/store/logo-300.png`. Las capturas están en `docs/capturas/`.
- **Tamaño**: FFmpeg es casi todo el peso del instalador; usa la versión Essentials, no la full. La política 10.4.4 pide que no tarde «un tiempo irrazonable» en bajar.
- La Store no maneja números de versión para Win32: los lleva el instalador.

Pendiente de confirmar con Microsoft: si una app Win32 de la Store puede actualizarse sola. Por eso la build de la Store va sin actualizador.

## 3. Antes de cualquier envío

Corre la lista de [`PRUEBA-SANDBOX.md`](PRUEBA-SANDBOX.md) en un Windows limpio.
