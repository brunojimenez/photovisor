# Editor de video: plan de la interfaz

Rama `video`. Este documento define cómo se ve y cómo se usa el editor de video de PhotoVisor. El backend de la fase 0 ya existe en `src-tauri/src/video.rs` y `src/api.ts`.

## 1. Cómo se entra

- En el visor o en el explorador, con un video seleccionado: **E** (o el botón **Editar**, que hoy dice «El video solo se mira»). Es el mismo gesto que con las fotos.
- Al abrir, se llama a `videoTools()`. Si FFmpeg no está, el editor igual abre para marcar trozos, pero el botón Exportar queda desactivado con el mensaje que da el backend (cómo instalarlo con winget).
- **Esc** cierra el editor y vuelve al visor. Si hay trozos sin exportar, pregunta antes.

## 2. Distribución de la pantalla

Sigue la lógica del editor de fotos: lienzo al centro, panel lateral con pestañas a la derecha y barra superior con Cerrar / Exportar.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ← Volver   Viaje.mp4 · 1920×1080 · 30 fps · 03:42        [ Exportar (3) ]  │
├───────────────────────────────────────────────────────┬──────────────────────┤
│                                                       │ Trozos | Ajustar |…  │
│                                                       │──────────────────────│
│                    VIDEO (vista previa)               │ 1 ▶ 00:12.4–00:31.0  │
│                                                       │     18.6 s  «Gol»    │
│                                                       │ 2 ▶ 01:05.0–01:20.2  │
│                                                       │ 3 ▶ 02:40.1–03:05.9  │
│                                                       │     ⚠ 2:25 > 2:20   │
│                                                       │                      │
│                                                       │ [+ Trozo aquí]       │
├───────────────────────────────────────────────────────┤                      │
│ ⏮ ◀◀ ▶ ▶▶ ⏭   00:31.0 / 03:42.0   [I] [O]   🔊 ─────  │                      │
│ ┃▓▓▓▓▓░░░░░░░▓▓▓░░░░░░░░░░░░░░▓▓▓▓▓▓░░░░░░░░░░░░░░░│ │                      │
│ ▲ cabezal        ▓ = trozos (arrastrables en bordes)  │                      │
└───────────────────────────────────────────────────────┴──────────────────────┘
```

- **Lienzo:** `<video>` sin los controles nativos (los controles son propios para poder hacer pasos de a un fotograma y marcar). En las fases siguientes se le pone encima un canvas para recortes, zonas y la marca de agua.
- **Línea de tiempo:** una barra con el cabezal y los trozos como bloques de color. Clic para saltar, arrastrar el cabezal para recorrer el video, arrastrar los bordes de un bloque para ajustar su inicio o término. Se amplía con Ctrl + rueda.
- **Panel lateral, pestañas:** en la fase 1 solo **Trozos**. Después se suman **Posición** (girar y recortar), **Ajustar** (looks y color), **Zonas** (difuminado y pixelado) y **Marca**, con los mismos nombres e íconos que el editor de fotos para que se reconozcan al tiro.
- **Lista de trozos:** número, inicio–término, duración y un nombre opcional (se usa al exportar). ▶ reproduce solo ese trozo, clic lo selecciona y lleva el cabezal a su inicio. ⚠ aparece si dura más de 2:20.

## 3. Atajos de teclado

| Tecla | Acción |
|---|---|
| Espacio | Reproducir / pausar |
| J / K / L | Retroceder / pausar / avanzar. Repetir J o L acelera (1×, 2×, 4×) |
| , / . | Un fotograma atrás / adelante (en pausa) |
| ← / → | 1 s atrás / adelante. Con Mayús, 5 s |
| Inicio / Fin | Ir al principio / final |
| I | Marcar el inicio del trozo nuevo en el cabezal |
| O | Marcar el término y cerrar el trozo (si no hay inicio, usa el término del trozo anterior o 0) |
| Supr | Borrar el trozo seleccionado |
| ↑ / ↓ | Seleccionar el trozo anterior / siguiente |
| Enter | Reproducir el trozo seleccionado de punta a punta |
| Ctrl+Z / Ctrl+Y | Deshacer / rehacer (fase de dificultad media) |
| Ctrl+E | Abrir la ventana de exportación |
| Esc | Cancelar la marca a medias, o cerrar el editor |

Por qué estas teclas: I/O y J/K/L son el estándar de LosslessCut, Premiere y Resolve. Quien venga de esos programas no tiene que aprender nada nuevo.

## 4. Flujo

1. **Marcar:** reproducir, apretar **I** donde empieza lo bueno y **O** donde termina. Se repite cuantas veces haga falta. Los trozos pueden quedar desordenados: la lista los ordena por inicio.
2. **Revisar:** recorrer la lista con ↑/↓ y Enter, ajustar los bordes arrastrando, borrar con Supr y ponerles nombre.
3. **Exportar:** Ctrl+E o el botón **Exportar (n)**.

## 5. Ventana de exportación

```
┌ Exportar 3 trozos ───────────────────────────────┐
│ Formato                                          │
│  (•) Para X — MP4 H.264, corte exacto            │
│  ( ) Rápido — sin recodificar, corta en keyframe │
│ Archivos                                         │
│  (•) Uno por trozo     ( ) Unidos en uno [fase+] │
│ Destino: junto al original                       │
│ ⚠ El trozo 3 dura 2:25: X (sin Premium) acepta   │
│   hasta 2:20.                                    │
│                         [Cancelar] [Exportar]    │
└──────────────────────────────────────────────────┘
```

- **Para X** = `mode: "x"` y **Rápido** = `mode: "copy"`. El modo queda recordado en la configuración.
- **Progreso:** se escucha el evento `video-export-progress` (`{ path, index, total, fraction }`) y se muestra «Trozo 2 de 3» con una barra. Al terminar, la lista de archivos con «Mostrar en la carpeta» (ya existe `reveal_in_explorer`).
- El aviso de 2:20 es solo un aviso, no bloquea: con Premium se puede subir más.
- **Si falla:** el backend corta en el trozo que falló y devuelve «trozo N: …». Se muestra tal cual, y los trozos anteriores quedan exportados.
- **Unidos:** aparece desactivado con «Próximamente» hasta que exista en el backend.

## 6. Qué se habilita en la fase 1

Solo lo que el backend ya soporta. Nada que la vista previa muestre distinto a lo que sale exportado:

- Abrir el editor con **E** sobre un video y detectar FFmpeg con `videoTools()`.
- Reproductor propio: play/pausa, J/K/L, de a un fotograma, saltos de 1 y 5 s, volumen.
- Línea de tiempo con cabezal y trozos, con bordes arrastrables.
- Marcar con I/O, lista de trozos con nombre, borrar, reproducir un trozo.
- Exportar por separado (`videoExport(path, segments, mode)`) en modo **Para X** o **Rápido**, con progreso por trozo y aviso de 2:20.
- Los archivos salen junto al original como «video - trozo 01.mp4». Si el nombre ya existe, queda «(2)».

Falta en el backend para cerrar la fase 1: que el nombre opcional del trozo se use en el archivo (hoy siempre es «trozo NN») y cancelar una exportación en curso.

## 7. Qué se puede agregar después

### Fácil (un parámetro más en `export_args` y un control en el panel)

- **Quitar audio:** casilla. En FFmpeg es `-an`; funciona hasta en el modo rápido.
- **Girar 90° / voltear:** botones como los del editor de fotos. Se agrega `transpose`/`hflip`/`vflip` a `-vf`; la vista previa se resuelve con CSS `transform`. Obliga a recodificar.
- **Velocidad 0,5× / 2×:** selector. Usa `setpts` + `atempo`; la vista previa usa `playbackRate`. Solo con Para X.
- **Fundido de entrada y salida:** casilla con duración. Son los filtros `fade` y `afade` con tiempos relativos al trozo.
- **Fotograma a foto:** botón «Guardar fotograma» que hace `-ss t -frames:v 1` a JPG/PNG junto al video y lo abre en el editor de fotos actual.
- **Nombre del trozo en el archivo:** pasar `name` en `Segment` y usarlo en `segment_name`.
- **GIF corto:** formato extra con la paleta en dos pasos (`palettegen`/`paletteuse`). Es fácil en FFmpeg; solo hay que limitar duración y ancho.

### Dificultad media (piezas de UI nuevas o lógica de vista previa)

- **Unir trozos en un solo archivo:** en modo Para X es un `concat` en `filter_complex`. En modo rápido, el concat demuxer exige que los trozos compartan códec, lo que obliga a validar antes.
- **Recortar con proporciones 16:9, 1:1, 9:16 o libre:** rectángulo arrastrable sobre el canvas, como el de Posición del editor de fotos, que se traduce a `crop=w:h:x:y`. La dificultad está en convertir bien las coordenadas de pantalla a píxeles del video.
- **Marca de agua reutilizando `WatermarkDesigner`:** el diseño se renderiza a un PNG transparente del tamaño del video y se exporta con `overlay`. En la vista previa, el mismo PNG va encima del video.
- **Looks y color con una LUT `.cube`:** se genera una LUT 33³ pasando una rejilla de colores por las funciones de `editorAdjust`/`editorCurves`. La vista previa la aplica con WebGL y la exportación con `lut3d`. Es un solo motor de color para fotos y videos, pero exige WebGL.
- **Difuminado o pixelado en una zona fija:** rectángulo o elipse sobre el canvas. Se exporta con `split`→`crop`→`gblur` (o `scale` hacia abajo y hacia arriba con `neighbor`)→`overlay`; la vista previa se dibuja en el canvas. Varias zonas hacen crecer el grafo de filtros.
- **Miniaturas en la línea de tiempo:** una tira de cuadros generada con FFmpeg (`fps=1/N,scale=160:-1,tile`) en una sola pasada y guardada en la caché de previews. Lo delicado es no bloquear mientras se genera.
- **Deshacer / rehacer:** pila de estados de los trozos y ajustes, como ya hace el editor de fotos con Ctrl+Z/Y.
- **Guardar las marcas en el catálogo SQLite:** una tabla `video_segments` por ruta y fecha de modificación, para cerrar y retomar después. Requiere migración del catálogo y decidir qué pasa si el archivo cambió.
- **Subtítulos quemados desde un `.srt`:** el filtro `subtitles` es fácil. Lo difícil es la UI para editarlos en la línea de tiempo; importar uno ya hecho es lo simple.

### Avanzada

- **Zonas con keyframes:** la zona de difuminado se mueve entre puntos clave. Hay que interpolar en la UI y exportar con expresiones de tiempo en `crop`/`overlay` (`x='if(lt(t,2),…)'`) o generar un `sendcmd`. Cuesta lograr que la vista previa y la exportación coincidan cuadro a cuadro.
- **Seguimiento automático (caras o patentes):** necesita un detector o tracker (OpenCV, un modelo ONNX) que no tenemos. Agrega peso, procesamiento y casos de falla. Mejor después de los keyframes manuales.
- **Edición con varias pistas o transiciones entre trozos:** convierte esto en un editor con línea de tiempo completa, justo lo que se quiere evitar.
- **Vista previa exacta con efectos sobre formatos no soportados:** decodificar con FFmpeg a cuadros y pintarlos en canvas. Es caro y complejo; ver riesgos.

## 8. Riesgos de interfaz

- **La vista previa no es la exportación:** la vista previa es CSS, canvas o WebGL sobre `<video>`, y la exportación son filtros de FFmpeg. Cada efecto debe tener una prueba que compare un cuadro exportado contra la vista previa, o al menos usar exactamente los mismos parámetros. La LUT compartida reduce el riesgo en color. El difuminado no va a ser idéntico píxel a píxel (el `blur()` de CSS no es `gblur`), así que el radio hay que escalarlo igual que en `editorFocus.ts`.
- **Formatos que WebView2 no reproduce:** MKV, AVI y, a veces, HEVC o AV1 sin la extensión de Windows. Para esos, generar con FFmpeg una **copia de vista previa** liviana (H.264 de 720p en la caché) y mostrar «Preparando vista previa…». Las marcas se aplican igual al archivo original porque los tiempos coinciden. Esto es requisito para la fase 1 si se quiere abrir cualquier video; si no, la fase 1 se limita a MP4/WebM/MOV y avisa con los otros.
- **Precisión de los cortes en modo rápido:** el corte cae en el keyframe, así que el trozo puede empezar hasta unos segundos antes de lo marcado. Hay que decirlo en la ventana de exportación, y Para X queda como modo por defecto.
- **Avanzar de a un fotograma:** `<video>` no expone los fps. Se usa `requestVideoFrameCallback` y los fps se toman de FFmpeg (agregar `ffprobe` o leerlos de la salida de `-i`). Sin eso, «un fotograma» queda aproximado a 1/30 s.
- **Rendimiento de las miniaturas en la línea de tiempo:** pedir un cuadro por `seek` es lento y traba la reproducción. Hay que generar una sola tira en segundo plano, cachearla y mostrar la barra lisa mientras tanto.
- **Videos largos:** con más de una hora, la línea de tiempo necesita zoom desde la fase 1; si no, no hay precisión al arrastrar los bordes.
