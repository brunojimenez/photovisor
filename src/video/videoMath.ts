import { t } from "../i18n";
import { ADJUST_ZERO, applyAdjust, type Adjust } from "../editor/editorAdjust";
import type { VideoEdit, VideoProbe, VideoRect, VideoZone } from "../api";

/** Un trozo marcado en el editor. `id` es estable (sirve de key y para seleccionar). `speed`: la suya (cámara lenta). */
export type Seg = { id: number; start: number; end: number; name: string; speed?: number | null };

/** Velocidad con que sale un trozo: la suya si tiene, si no la general. */
export function segSpeed(seg: Pick<Seg, "speed">, general: number) {
  return seg.speed && seg.speed > 0 ? seg.speed : general;
}

/** X (sin Premium) acepta videos de hasta 2:20. */
export const X_LIMIT = 140;
export const MIN_SEG = 0.1;
/** Desde esta velocidad el trozo va sin sonido (4× y 8×). Igual que `SILENT_FROM` en video.rs. */
export const SILENT_FROM = 3;

export const EDIT_ZERO: VideoEdit = {
  mute: false,
  rotate: 0,
  flipH: false,
  flipV: false,
  speed: 1,
  fadeIn: 0,
  fadeOut: 0,
  crop: null,
  zones: [],
  watermark: null,
  lut: null,
  subtitles: null,
  volume: 1,
  normalize: false,
  texts: [],
  stabilize: 0,
  smoothSlow: false,
};

/** «1:02.5» o «1:02:03.5». */
export function fmtTime(t: number, decimals = 1) {
  const safe = Math.max(0, Number.isFinite(t) ? t : 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const sec = s.toFixed(decimals).padStart(decimals > 0 ? 3 + decimals : 2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

export function sortSegs(list: Seg[]) {
  return [...list].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Agrega un trozo (en cualquier orden de inicio y término) y deja la lista ordenada. Devuelve null si es muy corto. */
export function addSeg(list: Seg[], a: number, b: number, duration: number, id: number): Seg[] | null {
  const start = clamp(Math.min(a, b), 0, duration);
  const end = clamp(Math.max(a, b), 0, duration);
  if (end - start < MIN_SEG) return null;
  return sortSegs([...list, { id, start, end, name: "" }]);
}

/** Mueve un borde de un trozo sin cruzar el otro borde ni salir del video. */
export function moveEdge(list: Seg[], id: number, edge: "start" | "end", t: number, duration: number): Seg[] {
  return sortSegs(
    list.map((s) => {
      if (s.id !== id) return s;
      if (edge === "start") return { ...s, start: clamp(t, 0, s.end - MIN_SEG) };
      return { ...s, end: clamp(t, s.start + MIN_SEG, duration) };
    }),
  );
}

/** Duración del trozo ya exportado (la velocidad la cambia). */
export function outDuration(seg: { start: number; end: number }, speed: number) {
  return (seg.end - seg.start) / (speed > 0 ? speed : 1);
}

// ---- mismas fórmulas que src-tauri/src/video.rs ----

function evenFloor(v: number) {
  return Math.floor(Math.max(0, v) / 2) * 2;
}

function even(v: number) {
  return Math.max(2, Math.round(v / 2) * 2);
}

export function pxRect(r: VideoRect, w: number, h: number) {
  const x = Math.min(evenFloor(r.x * w), Math.max(0, w - 2));
  const y = Math.min(evenFloor(r.y * h), Math.max(0, h - 2));
  const cw = Math.max(2, Math.min(even(r.w * w), w - x));
  const ch = Math.max(2, Math.min(even(r.h * h), h - y));
  return { x, y, w: cw, h: ch };
}

/** Sigma del difuminado o lado del bloque del pixelado, en píxeles del cuadro. */
export function zoneAmount(kind: VideoZone["kind"], strength: number, w: number, h: number) {
  const side = Math.min(w, h);
  const k = clamp(strength, 1, 100) / 100;
  return kind === "blur" ? Math.max(1, k * 0.04 * side) : Math.max(2, Math.round(k * 0.06 * side));
}

/** Tamaño del cuadro recortado y girado: el de la marca de agua y el del fotograma guardado. */
export function framedSize(edit: Pick<VideoEdit, "crop" | "rotate">, probe: Pick<VideoProbe, "width" | "height">) {
  const box = edit.crop ? pxRect(edit.crop, probe.width, probe.height) : { w: probe.width, h: probe.height };
  return edit.rotate % 180 === 90 ? { w: box.h, h: box.w } : { w: box.w, h: box.h };
}

/** Tamaño final en el modo «Para X» (lado largo ≤ 1920) o en GIF (≤ 480). */
export function outputSize(frame: { w: number; h: number }, long: number) {
  const k = Math.min(1, long / frame.w, long / frame.h);
  return { w: Math.max(2, Math.floor((frame.w * k) / 2) * 2), h: Math.max(2, Math.floor((frame.h * k) / 2) * 2) };
}

export function needsEncode(edit: VideoEdit) {
  return (
    edit.rotate % 360 !== 0 ||
    edit.flipH ||
    edit.flipV ||
    Math.abs(edit.speed - 1) > 1e-6 ||
    edit.fadeIn > 0 ||
    edit.fadeOut > 0 ||
    !!edit.crop ||
    edit.zones.length > 0 ||
    !!edit.watermark ||
    !!edit.lut ||
    !!edit.subtitles ||
    Math.abs(edit.volume - 1) > 1e-6 ||
    edit.normalize ||
    edit.texts.length > 0 ||
    edit.stabilize > 0
  );
}

// ---- cortes sugeridos ----

const MIN_SUGGESTED = 1;

/** Trozos entre cambios de escena (desde el comienzo hasta el final), de al menos 1 s. */
export function scenesToRanges(scenes: number[], duration: number): [number, number][] {
  const cuts = [0, ...scenes.filter((t) => t > 0 && t < duration).sort((a, b) => a - b), duration];
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (cuts[i + 1] - cuts[i] >= MIN_SUGGESTED) out.push([cuts[i], cuts[i + 1]]);
  }
  return out;
}

/** Lo que queda entre los silencios: las partes donde se habla o suena algo, de al menos 1 s. */
export function speechRanges(silences: [number, number][], duration: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (const [a, b] of [...silences].sort((x, y) => x[0] - y[0])) {
    if (a - from >= MIN_SUGGESTED) out.push([from, Math.min(a, duration)]);
    from = Math.max(from, b);
  }
  if (duration - from >= MIN_SUGGESTED) out.push([from, duration]);
  return out;
}

// ---- destinos al guardar ----

export type Destination = {
  id: string;
  label: string;
  hint: string;
  /** Lado largo máximo; null = el del video. */
  maxSide: number | null;
  targetMb: number | null;
  crf: number | null;
  /** Aviso si un archivo dura más (segundos). */
  maxSeconds?: number;
};

export const DESTINATIONS: Destination[] = [
  { id: "calidad", get label() { return t("Máxima calidad"); }, get hint() { return t("Tamaño original, casi sin pérdida. Pesa más."); }, maxSide: null, targetMb: null, crf: 17 },
  { id: "peso", get label() { return t("Peso exacto"); }, get hint() { return t("Tú eliges cuántos MB pesa cada archivo."); }, maxSide: 1920, targetMb: 10, crf: null },
  { id: "x", label: "X", get hint() { return t("1920 px, buena calidad. X sin Premium acepta hasta 2:20."); }, maxSide: 1920, targetMb: null, crf: 20, maxSeconds: X_LIMIT },
  { id: "instagram", label: "Instagram", get hint() { return t("1920 px; para Reels conviene recortar en 9:16. Reels: hasta 3 min."); }, maxSide: 1920, targetMb: null, crf: 20, maxSeconds: 180 },
  { id: "whatsapp", label: "WhatsApp", get hint() { return t("Hasta 15 MB por archivo, a 1280 px como máximo."); }, maxSide: 1280, targetMb: 15, crf: null },
  { id: "correo", get label() { return t("Correo"); }, get hint() { return t("Hasta 20 MB por archivo, para adjuntarlo."); }, maxSide: 1280, targetMb: 20, crf: null },
  { id: "discord", label: "Discord", get hint() { return t("Hasta 9,5 MB por archivo (el límite sin Nitro es 10 MB)."); }, maxSide: 1280, targetMb: 9.5, crf: null },
];

/** kbit/s de video para que `seconds` pesen `mb` (misma fórmula que `target_video_k` en Rust). */
export function targetVideoK(mb: number, seconds: number, audio: boolean) {
  if (!(mb > 0 && seconds > 0)) return null;
  const k = (mb * 1024 * 1024 * 8 * 0.96) / seconds / 1000 - (audio ? 128 : 0);
  return k >= 120 ? Math.floor(k) : null;
}

/** Lado largo que se usa con esa tasa (como `side_for_rate`). */
export function sideForRate(k: number, maxSide: number) {
  const byRate = k < 500 ? 640 : k < 1000 ? 854 : k < 2000 ? 1280 : Infinity;
  return Math.min(maxSide, byRate);
}

// ---- color: una LUT 3D a partir de los ajustes del editor de fotos ----

/** Ajustes que miran vecinos o la posición (viñeta, nitidez, grano…): no caben en una LUT y se ignoran en video. */
export const SPATIAL_KEYS = ["vignette", "marco", "sharp", "detail", "denoise", "chroma", "grain", "grainSize"] as const;

export function colorOnly(adj: Adjust): Adjust {
  const out: Adjust = { ...ADJUST_ZERO, ...adj };
  for (const key of SPATIAL_KEYS) out[key] = ADJUST_ZERO[key];
  return out;
}

export type Lut = { size: number; data: Uint8ClampedArray };

/** Pasa una rejilla de `size`³ colores por `applyAdjust`. El rojo varía más rápido, luego el verde, luego el azul
 * (el orden de `.cube` y el de una textura 3D de WebGL). */
export function makeLut(adj: Adjust, size = 33): Lut {
  const n = size * size * size;
  const data = new Uint8ClampedArray(n * 4);
  for (let b = 0, i = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++, i += 4) {
        data[i] = Math.round((r * 255) / (size - 1));
        data[i + 1] = Math.round((g * 255) / (size - 1));
        data[i + 2] = Math.round((b * 255) / (size - 1));
        data[i + 3] = 255;
      }
    }
  }
  applyAdjust(data, size * size, size, colorOnly(adj));
  return { size, data };
}

export function cubeText(lut: Lut) {
  const lines = [`TITLE "PhotoVisor"`, `LUT_3D_SIZE ${lut.size}`];
  for (let i = 0; i < lut.data.length; i += 4) {
    lines.push(`${(lut.data[i] / 255).toFixed(4)} ${(lut.data[i + 1] / 255).toFixed(4)} ${(lut.data[i + 2] / 255).toFixed(4)}`);
  }
  return lines.join("\n") + "\n";
}
