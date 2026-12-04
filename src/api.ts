import { invoke as tauriInvoke, type InvokeArgs } from "@tauri-apps/api/core";
import { t } from "./i18n";
import { tErr } from "./i18n/errors";

/** Llama a Rust. Sus errores vienen en español: se entregan ya en el idioma de la interfaz. */
function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  return tauriInvoke<T>(cmd, args).catch((error: unknown) => {
    // «cancelado» es el usuario cancelando, no un error
    if (error !== "cancelado" && cmd !== "log_write") logError(`${cmd}: ${String(error)}`);
    throw typeof error === "string" ? tErr(error) : error;
  });
}

/** Anota un error en el registro de la app (Configuración → Acerca de → Abrir registro). Nunca falla. */
export function logError(message: string) {
  void tauriInvoke("log_write", { level: "error", message }).catch(() => undefined);
}

/** false en la build de Microsoft Store: ahí actualiza la Store. */
export function updatesSupported() {
  return invoke<boolean>("updates_supported");
}

export function updateCheck() {
  return invoke<{ version: string; notes: string } | null>("update_check");
}

/** Descarga, instala y reinicia PhotoVisor. */
export function updateInstall() {
  return invoke<void>("update_install");
}

export function openLogDir() {
  return invoke<void>("open_log_dir");
}

export function diagnostics() {
  return invoke<string>("diagnostics");
}

/** Rust nombra «Disco local (C:)» los discos sin etiqueta. */
function localDrives(entries: Entry[]) {
  return entries.map((e) => {
    const drive = /^Disco local \((\w):\)$/.exec(e.name);
    return drive ? { ...e, name: t("Disco local ({drive}:)", { drive: drive[1] }) } : e;
  });
}

export type Entry = {
  name: string;
  path: string;
  kind: "dir" | "image" | "video" | "file";
  modifiedMs: number;
  size: number;
  /** Solo carpetas: subcarpetas, fotos/videos y otros archivos que tiene adentro. */
  dirs?: number;
  media?: number;
  others?: number;
  hidden?: number;
  /** Solo carpetas: hasta 4 fotos o videos de adentro para el mosaico (no viene si el ajuste está apagado). */
  preview?: PreviewItem[];
};

export type PreviewItem = { path: string; kind: "image" | "video"; modifiedMs: number };

export type FolderView = {
  path: string;
  entries: Entry[];
  focus: string | null;
};

export type FileInfo = {
  width: number | null;
  height: number | null;
  size: number;
  modifiedMs: number;
  kind: string;
};

export type BatchReport = {
  done: string[];
  skipped: string[];
  errors: string[];
};

export type Config = {
  lastFolder: string | null;
  shiftDeleteWithoutAsking: boolean;
  filmstrip: boolean;
  discardEditWithoutAsking: boolean;
  /** Qué tan parecidas deben ser dos fotos para contarlas como duplicadas (0-16; más alto = más permisivo). */
  dupMaxDist: number;
  jpegQuality: number;
  webpQuality: number;
  avifQuality: number;
  /** Mostrar hasta 4 fotos o videos dentro del ícono de cada carpeta. */
  folderPreviews: boolean;
  /** Tope de la caché de previews, en MB. Al abrir la app se borra lo usado hace más tiempo hasta quedar bajo él. */
  cacheMaxMb: number;
  /** "auto" = el idioma de Windows. */
  language: "auto" | "es" | "en" | "pt";
};

export const COMPUTER = "__computer__";

export function loadConfig() {
  return invoke<Config>("load_config");
}

export function saveConfig(config: Config) {
  return invoke<void>("save_config", { config });
}

/** Peso de la caché de previews (miniaturas, tiras y copias de video), en bytes. */
export function cacheSize() {
  return invoke<number>("cache_size");
}

export function cacheClear() {
  return invoke<{ removed: number; freed: number; left: number }>("cache_clear");
}

export function openRoot(path: string) {
  return invoke<FolderView>("open_root", { path });
}

export function listDir(path: string) {
  return invoke<FolderView>("list_dir", { path });
}

export function goUp(path: string) {
  return invoke<{ root: string; folder: FolderView | null; computer: boolean }>("go_up", { path }).then((up) =>
    up.computer && up.folder ? { ...up, folder: { ...up.folder, entries: localDrives(up.folder.entries) } } : up,
  );
}

export function listDrives() {
  return invoke<Entry[]>("list_drives").then(localDrives);
}

export function quickAccess() {
  return invoke<Entry[]>("quick_access");
}

export function userFolder() {
  return invoke<string>("user_folder");
}

export function launchArgs() {
  return invoke<{ path: string | null; edit: boolean }>("launch_args");
}

export function studioInfo() {
  return invoke<{ installed: boolean }>("studio_info");
}

/** Abre la foto en el Studio (app hermana, su propia ventana). */
export function openExternal(path: string) {
  return invoke<void>("open_external", { path });
}

export function openRepo() {
  return invoke<void>("open_repo");
}

/** Página personal del autor (http://brunojimenez.cl). */
export function openAuthor() {
  return invoke<void>("open_author");
}

export function openInStudio(path: string) {
  return invoke<void>("open_in_studio", { path });
}

export function launchFolder() {
  return invoke<string | null>("launch_folder");
}

export function saveEdit(source: string, dataB64: string, mode: "copy" | "replace", format: "png" | "jpeg" | "webp" | "avif") {
  return invoke<string>("save_edit", { source, dataB64, mode, format });
}

export function suggestTilt(path: string) {
  return invoke<number | null>("suggest_tilt", { path });
}

/** Crea «Nueva carpeta» dentro de `parent` y devuelve su ruta. */
export function createFolder(parent: string) {
  return invoke<string>("create_folder", { parent });
}

/** Abre el Explorador de Windows con esto seleccionado. */
export function revealInExplorer(path: string) {
  return invoke<void>("reveal_in_explorer", { path });
}

export function renameFile(path: string, name: string) {
  return invoke<string>("rename_file", { path, name });
}

export function pasteFiles(dest: string, sources: string[], cut: boolean) {
  return invoke<BatchReport>("paste", { dest, sources, cut });
}

/** Mueve archivos o carpetas a otra carpeta. */
export function moveTo(dest: string, sources: string[]) {
  return invoke<BatchReport>("move_to", { dest, sources });
}

export function thumbnail(path: string, maxEdge: number, kind: "fast" | "sharp") {
  return invoke<string>("thumbnail", { path, maxEdge, kind });
}

export type VideoTools = {
  ffmpeg: string;
  ffprobe: string;
  version: string;
  h264: string;
  /** Build GPL: trae x264 y vid.stab y obliga a ofrecer su código fuente. */
  gpl: boolean;
  /** Estabilizar necesita vid.stab. */
  vidstab: boolean;
  /** Es el FFmpeg que viene con PhotoVisor y no uno del sistema. */
  bundled: boolean;
};
export type VideoProbe = {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  /** WebView2 no lo reproduce (MKV, AVI, HEVC…): hay que preparar una copia de vista previa. */
  needsPreview: boolean;
};
/** `speed`: velocidad propia del trozo (cámara lenta); sin valor usa la general. */
export type VideoSegment = { start: number; end: number; name?: string | null; speed?: number | null };
/** `copy`: sin recodificar (instantáneo, corta en keyframe). `x`: MP4 H.264 (corte exacto). `gif`: GIF animado. `audio`: solo el audio en MP3. */
export type VideoMode = "copy" | "x" | "gif" | "audio";
/** Texto que aparece entre `start` y `end` (segundos del original): PNG del tamaño del cuadro recortado y girado. */
export type VideoTimedText = { png: string; start: number; end: number };
/** Rectángulo normalizado (0–1) respecto del cuadro tal como se ve. */
export type VideoRect = { x: number; y: number; w: number; h: number };
/** Zona tapada: `shape` rectángulo u óvalo; `soft` es el borde, de 0 (duro) a 100 (muy suave). */
export type VideoZone = VideoRect & { kind: "blur" | "pixel"; strength: number; shape: "rect" | "ellipse"; soft: number };
export type VideoEdit = {
  mute: boolean;
  /** Grados a la derecha: 0, 90, 180 o 270. */
  rotate: number;
  flipH: boolean;
  flipV: boolean;
  speed: number;
  fadeIn: number;
  fadeOut: number;
  crop: VideoRect | null;
  zones: VideoZone[];
  /** PNG transparente en base64, del tamaño del cuadro recortado y girado. */
  watermark: string | null;
  /** LUT 3D en texto `.cube`. */
  lut: string | null;
  /** Ruta de un `.srt`. */
  subtitles: string | null;
  /** 1 = igual; de 0 a 3. */
  volume: number;
  normalize: boolean;
  texts: VideoTimedText[];
  /** 0 = no; 1–100 = cuánto se suaviza el movimiento de la cámara. */
  stabilize: number;
  /** Cámara lenta con cuadros intermedios inventados (lento de guardar). */
  smoothSlow: boolean;
};
export type VideoExportOptions = {
  mode: VideoMode;
  join: boolean;
  edit: VideoEdit;
  /** Lado largo máximo del MP4 (por omisión 1920). */
  maxSide?: number | null;
  /** Peso objetivo por archivo (o del unido), en MB. */
  targetMb?: number | null;
  /** Calidad sin peso objetivo (CRF; menos = mejor). */
  crf?: number | null;
};
export type VideoSuggestions = { scenes: number[]; silences: [number, number][] };
export type VideoTaskProgress = { path: string; fraction: number };
export type VideoProgress = { path: string; index: number; total: number; fraction: number };

/** Dónde está FFmpeg y con qué encoder se exporta. Falla con un mensaje si no está instalado. */
export function videoTools() {
  return invoke<VideoTools>("video_tools");
}

export function videoProbe(path: string) {
  return invoke<VideoProbe>("video_probe", { path });
}

/** Exporta los trozos junto al video (uno por archivo o unidos). El avance llega por el evento `video-export-progress`. */
export function videoExport(path: string, segments: VideoSegment[], options: VideoExportOptions, outDir: string | null = null) {
  return invoke<string[]>("video_export", { path, segments, options, outDir });
}

export function videoCancel() {
  return invoke<void>("video_cancel");
}

/** Cambios de escena y silencios del video entero. El avance llega por `video-suggest-progress`. */
export function videoSuggest(path: string, threshold: number) {
  return invoke<VideoSuggestions>("video_suggest", { path, threshold });
}

/** Prepara (o reusa) la copia de vista previa; devuelve su nombre. Avance por `video-preview-progress`. */
export function videoPreview(path: string) {
  return invoke<string>("video_preview", { path });
}

export function videoPreviewUrl(name: string) {
  return `http://photo.localhost/__vista__/${name}`;
}

/** Guarda el cuadro del instante `time` como JPG junto al video, con los efectos de cuadro. Devuelve la ruta. */
export function videoFrame(path: string, time: number, edit: VideoEdit) {
  return invoke<string>("video_frame", { path, time, edit });
}

/** Tira de cuadros (JPG en base64) para la línea de tiempo. */
export function videoStrip(path: string, count: number, height: number) {
  return invoke<string>("video_strip", { path, count, height });
}

export function videoMarksLoad(path: string) {
  return invoke<{ data: string; stale: boolean } | null>("video_marks_load", { path });
}

/** Guarda trozos y ajustes del video en el catálogo; vacío los borra. */
export function videoMarksSave(path: string, data: string) {
  return invoke<void>("video_marks_save", { path, data });
}

export function fileInfo(path: string) {
  return invoke<FileInfo>("file_info", { path });
}

export function transform(paths: string[], op: "left" | "right" | "flipv" | "fliph") {
  return invoke<BatchReport>("transform", { paths, op });
}

export function recycle(paths: string[]) {
  return invoke<BatchReport>("recycle", { paths });
}

export function deletePermanent(paths: string[]) {
  return invoke<BatchReport>("delete_permanent", { paths });
}

export function mediaUrl(path: string, version: number) {
  return `http://photo.localhost/${encodeURIComponent(path)}?v=${version}`;
}

export type AiStatus = { comfy: boolean; studio: boolean };

export function aiStatus() {
  return invoke<AiStatus>("ai_status");
}

export type Meta = { rating: number; label: string };

export function catalogFolder(folder: string) {
  return invoke<Record<string, Meta>>("catalog_folder", { folder });
}

/** `rating` y `label` en null no se tocan. Valoración 0 y etiqueta "" quitan cada dato. */
export function catalogSet(paths: string[], rating: number | null, label: string | null) {
  return invoke<void>("catalog_set", { paths, rating, label });
}

export function watchFolder(path: string) {
  return invoke<void>("watch_folder", { path });
}

export type ExifSummary = {
  camera: string | null;
  lens: string | null;
  taken: string | null;
  exposure: string | null;
  aperture: string | null;
  iso: string | null;
  focal: string | null;
  lat: number | null;
  lon: number | null;
};

export function fileExif(path: string) {
  return invoke<ExifSummary>("file_exif", { path });
}

export function stripGps(paths: string[]) {
  return invoke<BatchReport>("strip_gps", { paths });
}

/** Grupos de fotos duplicadas o muy parecidas de una carpeta. `maxDist` 0-16: más alto = más permisivo. */
export function findSimilar(folder: string, maxDist?: number) {
  return invoke<string[][]>("find_similar", { folder, maxDist });
}

/** Detiene la búsqueda de parecidas en curso: su `findSimilar` falla con "cancelado". */
export function cancelSimilar() {
  return invoke<void>("cancel_similar");
}

/** Fotos que se pueden marcar en lote en una carpeta (sin GIF ni video). */
export function batchImages(folder: string, recursive: boolean) {
  return invoke<string[]>("batch_images", { folder, recursive });
}

/** Guarda una foto con marca en la subcarpeta «con-marca» junto al original. */
/** Guarda un PNG en la ruta elegida con el diálogo de guardar (el logo del diseñador). */
export function openFfmpegSource(url: string) {
  return invoke<void>("open_ffmpeg_source", { url });
}

export function openLicenses() {
  return invoke<void>("open_licenses");
}

export function savePng(path: string, dataB64: string) {
  return invoke<string>("save_png", { path, dataB64 });
}

export function saveMarked(source: string, dataB64: string, format: "png" | "jpeg" | "webp" | "avif") {
  return invoke<string>("save_marked", { source, dataB64, format });
}
