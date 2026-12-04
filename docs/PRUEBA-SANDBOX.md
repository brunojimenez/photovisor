# Prueba en un Windows limpio (Windows Sandbox)

Para correr antes de publicar en GitHub o enviar a Microsoft Store. Windows Sandbox es un Windows nuevo que se borra al cerrarlo: no tiene FFmpeg, ni WebView2 actualizado, ni nada de tu equipo.

## Preparar

1. Activa Windows Sandbox una vez (Windows 11 Pro): *Activar o desactivar las características de Windows* → **Espacio aislado de Windows** → reiniciar.
2. Compila la build a probar y corre `scripts/empaquetar.ps1`: deja el instalador en `dist-release/`.
3. Abre `scripts/sandbox.wsb` con doble clic. Monta `dist-release` (solo lectura) y `docs/muestras` en el Escritorio del Sandbox.

## Lista

Marca cada punto. Si algo falla, anota qué hiciste y copia el diagnóstico (Configuración → Acerca de → Copiar diagnóstico).

### Instalar
- [ ] El instalador abre en español (o en el idioma del Sandbox) y termina sin errores.
- [ ] Instalación silenciosa: en PowerShell, `& "$env:USERPROFILE\Desktop\dist-release\PhotoVisor_<versión>_x64-setup.exe" /S` termina sin mostrar ventanas, salvo UAC si aplica.
- [ ] Aparece en el menú Inicio y en *Configuración → Aplicaciones → Aplicaciones instaladas*.

### Abrir
- [ ] Abre sin pedir nada más, y **no** aparece el aviso «Falta FFmpeg».
- [ ] Configuración → Acerca de: versión 1.0.0, FFmpeg «Funcionando», «Incluido con PhotoVisor», licencia GPL.
- [ ] «Ver licencias» abre la carpeta con `PhotoVisor-LICENSE.txt`, `FFMPEG-LICENSE.txt` y `FFMPEG-SOURCE.txt`.
- [ ] «Código fuente de FFmpeg» abre ffmpeg.org con el tarball de esa versión.
- [ ] Cambia el idioma a English y a Português: la interfaz cambia entera.

### Ver
- [ ] Copia un video tuyo (MP4) a la carpeta `muestras` del Escritorio del Sandbox: las muestras del repo solo traen fotos.
- [ ] Abre la carpeta `muestras`: se ven las miniaturas de las fotos y la del video.
- [ ] Visor: siguiente/anterior, zoom, girar.
- [ ] Reproduce un video MP4.
- [ ] Pon estrellas a una foto, cierra y vuelve a abrir PhotoVisor: las estrellas siguen.

### Editar
- [ ] Edita una foto (un look y recorte) y guárdala como copia.
- [ ] Marca de agua → «Crear logo con tu usuario…» → «Guardar como PNG» en el Escritorio y «Usar como marca de agua».

### Exportar video
- [ ] Editor de video: marca un trozo, recorte 1:1, estabilizar en 30, guarda en modo X. Se ve el avance y el archivo resultante se reproduce.
- [ ] Guarda un GIF.

### Registro y respaldos
- [ ] «Abrir registro» abre la carpeta con `photovisor.log`.
- [ ] Después de abrir la app 4 veces, `%APPDATA%\com.photovisor.app\backups` tiene 3 copias de `catalog-*.db`.
- [ ] «Copiar diagnóstico» y pegarlo en el Bloc de notas: versión, Windows, FFmpeg y las últimas líneas.

### Desinstalar
- [ ] Desinstalar desde *Aplicaciones instaladas*: el desinstalador ofrece borrar los datos de la app. Márcalo.
- [ ] Ya no existen `%APPDATA%\com.photovisor.app` ni `%LOCALAPPDATA%\com.photovisor.app`.
- [ ] Vuelve a instalar y desinstala **sin** marcar la casilla: las carpetas quedan.

### Si falta FFmpeg (opcional)
- [ ] Borra `ffmpeg.exe` de la carpeta de instalación y abre PhotoVisor: sale «Falta FFmpeg». Ver fotos y videos funciona; guardar video, estabilizar y recortar quedan deshabilitados con «Requiere FFmpeg».
