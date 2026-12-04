import { checkFfmpeg } from "../ffmpegStatus";
import { N_, t, tn } from "../i18n";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Camera,
  Film,
  FlipHorizontal2,
  FlipVertical2,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  Type,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
} from "lucide-react";
import { GlyphIcon } from "../editor/EditorGlyphs";
import {
  mediaUrl,
  revealInExplorer,
  videoCancel,
  videoExport,
  videoFrame,
  videoMarksLoad,
  videoMarksSave,
  videoPreview,
  videoPreviewUrl,
  videoProbe,
  videoStrip,
  videoSuggest,
  type Entry,
  type VideoEdit,
  type VideoMode,
  type VideoProbe,
  type VideoProgress,
  type VideoRect,
  type VideoSuggestions,
  type VideoTaskProgress,
  type VideoTools,
  type VideoZone,
} from "../api";
import { ADJUST_ZERO, adjustIdle, type Adjust } from "../editor/editorAdjust";
import { PRESETS, presetAdjust } from "../editor/editorPresets";
import { drawWatermark, watermarkIdle, type Watermark } from "../editor/editorMark";
import { loadWm } from "../editor/editorWm";
import { WatermarkDesigner } from "../editor/WatermarkDesigner";
import { Card, SliderRow } from "../editor/EditorUi";
import { VideoGl } from "./videoGl";
import {
  DESTINATIONS,
  EDIT_ZERO,
  X_LIMIT,
  addSeg,
  clamp,
  colorOnly,
  cubeText,
  fmtTime,
  framedSize,
  makeLut,
  moveEdge,
  needsEncode,
  outDuration,
  outputSize,
  pxRect,
  scenesToRanges,
  segSpeed,
  SILENT_FROM,
  sideForRate,
  sortSegs,
  speechRanges,
  targetVideoK,
  type Seg,
} from "./videoMath";
import { TEXT_POSITIONS, textPng, textVisible, type TextPos, type VText } from "./videoText";
import { drawVignette } from "./videoOverlay";
import { drawMarco } from "../editor/editorGeometry";
import "./video.css";

type Tab = "trozos" | "encuadre" | "color" | "zonas" | "marca" | "texto" | "efectos";
const COLOR_KEYS = ["brightness", "contrast", "saturate", "warmth", "tint"] as const;
type ColorKey = (typeof COLOR_KEYS)[number];
const COLOR_LABELS: Record<ColorKey, string> = {
  get brightness() { return t("Brillo"); },
  get contrast() { return t("Contraste"); },
  get saturate() { return t("Saturación"); },
  get warmth() { return t("Calidez"); },
  get tint() { return t("Tinte"); },
};

/** Todo lo que el usuario decide en el editor. Se guarda en el catálogo y es lo que se deshace. */
type Ui = {
  segs: Seg[];
  mute: boolean;
  rotate: number;
  flipH: boolean;
  flipV: boolean;
  speed: number;
  fadeIn: number;
  fadeOut: number;
  crop: VideoRect | null;
  zones: VideoZone[];
  look: string | null;
  lookAmount: number;
  color: Record<ColorKey, number>;
  wm: Watermark;
  subtitles: string | null;
  volume: number;
  normalize: boolean;
  texts: VText[];
  stabilize: number;
  smoothSlow: boolean;
  /** −100 (claro) a 100 (oscuro), como en el editor de fotos. */
  vignette: number;
  marco: number;
};

function uiZero(): Ui {
  return {
    segs: [],
    mute: false,
    rotate: 0,
    flipH: false,
    flipV: false,
    speed: 1,
    fadeIn: 0,
    fadeOut: 0,
    crop: null,
    zones: [],
    look: null,
    lookAmount: 100,
    color: { brightness: 0, contrast: 0, saturate: 0, warmth: 0, tint: 0 },
    wm: { ...loadWm(), on: false },
    subtitles: null,
    volume: 1,
    normalize: false,
    texts: [],
    stabilize: 0,
    smoothSlow: false,
    vignette: 0,
    marco: 0,
  };
}

function uiIsEmpty(ui: Ui) {
  const zero = uiZero();
  return JSON.stringify({ ...ui, wm: null }) === JSON.stringify({ ...zero, wm: null }) && !ui.wm.on;
}

function uiAdjust(ui: Ui): Adjust | null {
  const preset = ui.look ? PRESETS.find((p) => p.id === ui.look) : undefined;
  const out: Adjust = preset ? presetAdjust(preset, ui.lookAmount) : { ...ADJUST_ZERO };
  for (const key of COLOR_KEYS) out[key] = clamp(out[key] + ui.color[key], -100, 100);
  const color = colorOnly(out);
  return adjustIdle(color) ? null : color;
}

/** Viñeta y marco: los del look elegido más los del usuario. No caben en la LUT: van en la capa de encima. */
function uiFrameFx(ui: Ui) {
  const preset = ui.look ? PRESETS.find((p) => p.id === ui.look) : undefined;
  const base: Adjust = preset ? presetAdjust(preset, ui.lookAmount) : { ...ADJUST_ZERO };
  return { vignette: clamp(base.vignette + ui.vignette, -100, 100), marco: clamp(base.marco + ui.marco, -100, 100) };
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4];
const SEG_SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];
const SENSITIVITY: [number, string][] = [
  [0.45, N_("Baja")],
  [0.3, N_("Media")],
  [0.2, N_("Alta")],
];
const POS_ARROWS: Record<TextPos, string> = { tl: "↖", tc: "↑", tr: "↗", ml: "←", mc: "•", mr: "→", bl: "↙", bc: "↓", br: "↘" };
const TEXT_COLORS = ["#ffffff", "#ffd400", "#ff4d4d", "#4dd2ff", "#000000"];
let nextTextId = 1;
const SIDE_MIN = 300;
const SIDE_MAX = 600;
const SIDE_DEF = 380;
const ASPECTS: [number | null, string][] = [
  [null, N_("Libre")],
  [16 / 9, "16:9"],
  [9 / 16, "9:16"],
  [1, "1:1"],
  [4 / 5, "4:5"],
];

let nextSegId = 1;

export function VideoEditor(props: { entry: Entry; onClose: () => void; onOpenPhoto: (path: string) => void }) {
  const { entry } = props;
  const url = mediaUrl(entry.path, entry.modifiedMs);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<VideoGl | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [glOk, setGlOk] = useState(true);
  const [tools, setTools] = useState<VideoTools | null>(null);
  const [toolsErr, setToolsErr] = useState("");
  const [probe, setProbe] = useState<VideoProbe | null>(null);
  const [strip, setStrip] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; photo?: string } | null>(null);
  const [tab, setTab] = useState<Tab>("trozos");
  const [cropAspect, setCropAspect] = useState<number | null>(null);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [full, setFull] = useState(false);
  const [saveDir, setSaveDir] = useState<string | null>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [zoneSel, setZoneSel] = useState(0);
  const [textSel, setTextSel] = useState<number | null>(null);
  // Ancho del panel lateral: se arrastra su borde, como en el editor de fotos.
  const [sideW, setSideW] = useState(() => {
    const n = Number(localStorage.getItem("video.sideW"));
    return Number.isFinite(n) && n >= SIDE_MIN ? Math.min(SIDE_MAX, n) : SIDE_DEF;
  });
  const sideDrag = useRef<number | null>(null);
  useEffect(() => {
    localStorage.setItem("video.sideW", String(sideW));
  }, [sideW]);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [shuttle, setShuttle] = useState(1);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [stage, setStage] = useState({ w: 800, h: 450 });
  const [view, setView] = useState({ from: 0, to: 1 });
  const [exporting, setExporting] = useState(false);
  const [exportHidden, setExportHidden] = useState(false);
  const [exportStatus, setExportStatus] = useState<ExportStatus>({ running: false, fraction: 0, files: 0, error: "" });
  const [wmImage, setWmImage] = useState<HTMLImageElement | null>(null);
  const [wmFileName, setWmFileName] = useState("");
  const [wmUrl, setWmUrl] = useState("");
  const [loaded, setLoaded] = useState(false);
  const playUntil = useRef<number | null>(null);
  const [suggest, setSuggest] = useState<VideoSuggestions | null>(null);
  const [suggesting, setSuggesting] = useState<number | null>(null);
  const [sensitivity, setSensitivity] = useState(0.3);
  // Copia de vista previa para lo que WebView2 no reproduce (MKV, AVI, HEVC…).
  const [previewName, setPreviewName] = useState<string | null>(null);
  const [previewProg, setPreviewProg] = useState<number | null>(null);
  const previewTried = useRef(false);
  const [needsPreview, setNeedsPreview] = useState(false);
  const src = previewName ? videoPreviewUrl(previewName) : needsPreview ? undefined : url;
  const [textPngs, setTextPngs] = useState<Record<number, string>>({});

  // ---------- estado con deshacer / rehacer ----------
  const [ui, setUiState] = useState<Ui>(uiZero);
  const uiRef = useRef(ui);
  const past = useRef<Ui[]>([]);
  const future = useRef<Ui[]>([]);
  const lastKey = useRef({ key: "", at: 0 });
  const [, setHist] = useState(0);

  /** Cambia el estado. Los cambios seguidos con la misma `key` (un deslizador, un arrastre) son un solo paso de deshacer. */
  function change(update: (u: Ui) => Ui, key = "") {
    const prev = uiRef.current;
    const next = update(prev);
    if (next === prev) return;
    const now = performance.now();
    if (!key || lastKey.current.key !== key || now - lastKey.current.at > 900) {
      past.current.push(prev);
      if (past.current.length > 200) past.current.shift();
    }
    lastKey.current = { key, at: now };
    future.current = [];
    uiRef.current = next;
    setUiState(next);
    setHist((n) => n + 1);
  }

  function undo() {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(uiRef.current);
    uiRef.current = prev;
    lastKey.current = { key: "", at: 0 };
    setUiState(prev);
    setHist((n) => n + 1);
  }

  function redo() {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(uiRef.current);
    uiRef.current = next;
    lastKey.current = { key: "", at: 0 };
    setUiState(next);
    setHist((n) => n + 1);
  }

  // ---------- carga ----------
  useEffect(() => {
    let live = true;
    void checkFfmpeg().then((ff) => {
      if (!live) return;
      if (ff.kind === "ok") setTools(ff.tools);
      else if (ff.kind === "missing") setToolsErr(t("Falta FFmpeg: no se puede guardar el video, estabilizar ni recortar. Revisa Configuración → Acerca de."));
    });
    previewTried.current = false;
    setPreviewName(null);
    setNeedsPreview(false);
    setSuggest(null);
    videoProbe(entry.path)
      .then((p) => {
        if (!live) return;
        setProbe(p);
        if (p.needsPreview) void startPreview();
      })
      .catch(() => undefined);
    setStrip(null);
    videoStrip(entry.path, 30, 54)
      .then((b64) => live && setStrip(`data:image/jpeg;base64,${b64}`))
      .catch(() => live && setStrip(""));
    videoMarksLoad(entry.path)
      .then((saved) => {
        if (!live) return;
        if (saved) {
          try {
            const parsed = JSON.parse(saved.data) as { ui?: Partial<Ui> };
            const base = uiZero();
            const next: Ui = { ...base, ...parsed.ui, color: { ...base.color, ...parsed.ui?.color }, wm: { ...base.wm, ...parsed.ui?.wm } };
            next.segs = (next.segs ?? []).map((s) => ({ ...s, id: nextSegId++ }));
            next.zones = (next.zones ?? []).map((z) => ({ ...z, shape: z.shape ?? "rect", soft: z.soft ?? 0 }));
            next.texts = (next.texts ?? []).map((t) => ({ ...t, id: nextTextId++ }));
            uiRef.current = next;
            setUiState(next);
            if (saved.stale) setBanner({ text: t("El video cambió desde que guardaste estas marcas: revisa los trozos.") });
          } catch {
            /* marcas ilegibles: se parte de cero */
          }
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      live = false;
    };
  }, [entry.path]);

  /** Arma la copia de vista previa (o reusa la que ya está en la caché) y cambia el video por ella. */
  async function startPreview() {
    if (previewTried.current) return;
    previewTried.current = true;
    setNeedsPreview(true);
    setPreviewProg(0);
    const path = entry.path;
    const off = await listen<VideoTaskProgress>("video-preview-progress", (event) => {
      if (event.payload.path === path) setPreviewProg(event.payload.fraction);
    });
    try {
      const name = await videoPreview(path);
      if (path === entry.path) setPreviewName(name);
    } catch (e) {
      setNeedsPreview(false);
      setBanner({ text: t("No pude preparar la vista previa: {err}. Igual puedes marcar a ciegas y guardar.", { err: String(e) }) });
    } finally {
      off();
      setPreviewProg(null);
    }
  }

  async function runSuggest() {
    setSuggesting(0);
    const path = entry.path;
    const off = await listen<VideoTaskProgress>("video-suggest-progress", (event) => {
      if (event.payload.path === path) setSuggesting(event.payload.fraction);
    });
    try {
      const found = await videoSuggest(path, sensitivity);
      setSuggest(found);
      if (found.scenes.length === 0 && found.silences.length === 0) setBanner({ text: t("No encontré cambios de escena ni silencios. Prueba con sensibilidad alta.") });
    } catch (e) {
      if (String(e) !== "cancelado") setBanner({ text: String(e) });
    } finally {
      off();
      setSuggesting(null);
    }
  }

  /** Agrega trozos sugeridos; los que se pisan con uno que ya existe se saltan. */
  function addRanges(ranges: [number, number][]) {
    change((u) => {
      const fresh = ranges
        .filter(([a, b]) => !u.segs.some((s) => s.start < b - 0.05 && s.end > a + 0.05))
        .map(([start, end]) => ({ id: nextSegId++, start, end, name: "" }));
      if (fresh.length === 0) return u;
      return { ...u, segs: sortSegs([...u.segs, ...fresh]) };
    });
  }

  // Guarda las marcas en el catálogo (medio segundo después del último cambio).
  useEffect(() => {
    if (!loaded) return;
    const id = window.setTimeout(() => {
      const data = uiIsEmpty(ui) ? "" : JSON.stringify({ v: 1, ui });
      void videoMarksSave(entry.path, data).catch(() => undefined);
    }, 500);
    return () => window.clearTimeout(id);
  }, [ui, loaded, entry.path]);

  // ---------- vista previa ----------
  const adjust = useMemo(() => uiAdjust(ui), [ui.look, ui.lookAmount, ui.color]); // eslint-disable-line react-hooks/exhaustive-deps
  const lut = useMemo(() => (adjust ? makeLut(adjust) : null), [adjust]);
  const lutCube = useMemo(() => (lut ? cubeText(lut) : null), [lut]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = VideoGl.create(canvas);
    glRef.current = gl;
    setGlOk(!!gl);
  }, []);

  const compareRef = useRef(false);
  const [compare, setCompareState] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);

  function redraw() {
    const video = videoRef.current;
    if (video && glRef.current) glRef.current.draw(video, compareRef.current);
  }

  function setCompare(on: boolean) {
    compareRef.current = on;
    setCompareState(on);
    redraw();
  }

  useEffect(() => {
    glRef.current?.setLut(lut);
    redraw();
  }, [lut]);

  useEffect(() => {
    glRef.current?.setZones(ui.zones);
    redraw();
  }, [ui.zones]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let handle = 0;
    const tick = () => {
      redraw();
      const until = playUntil.current;
      if (until != null && video.currentTime >= until) {
        video.pause();
        video.currentTime = until;
        playUntil.current = null;
      }
      setTime(video.currentTime);
      handle = video.requestVideoFrameCallback(tick);
    };
    handle = video.requestVideoFrameCallback(tick);
    const sync = () => {
      redraw();
      setTime(video.currentTime);
    };
    const meta = () => setDuration(video.duration || 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener("seeked", sync);
    video.addEventListener("loadeddata", sync);
    video.addEventListener("loadedmetadata", meta);
    video.addEventListener("durationchange", meta);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    return () => {
      video.cancelVideoFrameCallback(handle);
      video.removeEventListener("seeked", sync);
      video.removeEventListener("loadeddata", sync);
      video.removeEventListener("loadedmetadata", meta);
      video.removeEventListener("durationchange", meta);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
    };
  }, [src]);

  // Dentro de un trozo con velocidad propia (cámara lenta), la vista previa va a esa velocidad.
  const curSpeed = segSpeed(ui.segs.find((s) => time >= s.start && time < s.end) ?? {}, ui.speed);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // Los trozos de 4× y 8× van en silencio al guardar: la vista previa también.
    video.muted = ui.mute || curSpeed > SILENT_FROM;
    // El navegador no sube de 100 %: más fuerte solo se oye al guardar.
    video.volume = clamp(ui.volume, 0, 1);
    video.playbackRate = clamp(curSpeed * shuttle, 0.0625, 16);
  }, [ui.mute, ui.volume, curSpeed, shuttle, src]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const dur = duration || probe?.duration || 0;
  const srcW = probe?.width || videoRef.current?.videoWidth || 16;
  const srcH = probe?.height || videoRef.current?.videoHeight || 9;
  const fps = probe?.fps || 30;
  const frame = framedSize(ui, { width: srcW, height: srcH });

  // Capa de encima: viñeta, marco y marca de agua en un PNG transparente del tamaño del cuadro recortado y
  // girado (el mismo que se exporta). La viñeta y el marco salen igual que en el editor de fotos.
  const frameFx = useMemo(() => uiFrameFx(ui), [ui.look, ui.lookAmount, ui.vignette, ui.marco]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = window.setTimeout(() => {
      const wmOn = !watermarkIdle(ui.wm, wmImage);
      if (!wmOn && !frameFx.vignette && !frameFx.marco) {
        setWmUrl("");
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = frame.w;
      canvas.height = frame.h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      drawVignette(ctx, frame.w, frame.h, frameFx.vignette);
      drawMarco(ctx, frame.w, frame.h, frameFx.marco);
      if (wmOn) drawWatermark(ctx, frame.w, frame.h, ui.wm, wmImage, { x: 0, y: 0, w: frame.w, h: frame.h });
      setWmUrl(canvas.toDataURL("image/png"));
    }, 120);
    return () => window.clearTimeout(id);
  }, [ui.wm, wmImage, frame.w, frame.h, frameFx]);

  // Textos: un PNG por texto, del tamaño del cuadro recortado y girado (el mismo que se exporta).
  useEffect(() => {
    const id = window.setTimeout(() => {
      const next: Record<number, string> = {};
      for (const t of ui.texts) if (t.text.trim()) next[t.id] = textPng(t, frame.w, frame.h);
      setTextPngs(next);
    }, 120);
    return () => window.clearTimeout(id);
  }, [ui.texts, frame.w, frame.h]);

  const edit: VideoEdit = {
    ...EDIT_ZERO,
    volume: ui.volume,
    normalize: ui.normalize,
    stabilize: ui.stabilize,
    smoothSlow: ui.smoothSlow,
    texts: ui.texts
      .filter((t) => textPngs[t.id] && t.end > t.start)
      .map((t) => ({ png: textPngs[t.id].slice(textPngs[t.id].indexOf(",") + 1), start: t.start, end: t.end })),
    mute: ui.mute,
    rotate: ui.rotate,
    flipH: ui.flipH,
    flipV: ui.flipV,
    speed: ui.speed,
    fadeIn: ui.fadeIn,
    fadeOut: ui.fadeOut,
    crop: ui.crop,
    zones: ui.zones,
    watermark: wmUrl ? wmUrl.slice(wmUrl.indexOf(",") + 1) : null,
    lut: lutCube,
    subtitles: ui.subtitles,
  };

  // ---------- reproducción ----------
  function seek(t: number) {
    const video = videoRef.current;
    if (!video) return;
    playUntil.current = null;
    video.currentTime = clamp(t, 0, dur || video.duration || 0);
    setTime(video.currentTime);
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    playUntil.current = null;
    setShuttle(1);
    if (video.paused) void video.play();
    else video.pause();
  }

  function step(frames: number) {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    seek(video.currentTime + frames / fps);
  }

  function playSeg(seg: Seg) {
    const video = videoRef.current;
    if (!video) return;
    setSel(seg.id);
    video.currentTime = seg.start;
    playUntil.current = seg.end;
    setShuttle(1);
    void video.play();
  }

  // ---------- trozos ----------
  function markStart() {
    setMarkIn(time);
  }

  function markEnd() {
    const prevEnd = ui.segs.filter((s) => s.end <= time).reduce((m, s) => Math.max(m, s.end), 0);
    const start = markIn ?? prevEnd;
    const id = nextSegId++;
    const next = addSeg(ui.segs, start, time, dur, id);
    setMarkIn(null);
    if (!next) {
      setBanner({ text: t("El trozo es demasiado corto: marca el inicio con I y el término más adelante con O.") });
      return;
    }
    change((u) => ({ ...u, segs: next }));
    setSel(id);
  }

  function deleteSeg(id: number) {
    change((u) => ({ ...u, segs: u.segs.filter((s) => s.id !== id) }));
    if (sel === id) setSel(null);
  }

  function selectOffset(delta: number) {
    if (ui.segs.length === 0) return;
    const index = ui.segs.findIndex((s) => s.id === sel);
    const next = ui.segs[clamp(index < 0 ? (delta > 0 ? 0 : ui.segs.length - 1) : index + delta, 0, ui.segs.length - 1)];
    setSel(next.id);
    seek(next.start);
  }

  async function saveFrame() {
    const video = videoRef.current;
    video?.pause();
    try {
      const path = await videoFrame(entry.path, video?.currentTime ?? time, { ...edit, subtitles: null });
      setBanner({ text: t("Fotograma guardado: {name}", { name: path.split(/[\\/]/).pop() ?? "" }), photo: path });
    } catch (e) {
      setBanner({ text: String(e) });
    }
  }

  /** «Guardar como»: se elige la carpeta y se abre la ventana de guardar con ese destino. */
  async function saveAs() {
    const picked = await open({ directory: true, multiple: false, title: t("Guardar los trozos en…") });
    if (typeof picked !== "string") return;
    setSaveDir(picked);
    setExporting(true);
    setExportHidden(false);
  }

  async function pickSubtitles() {
    const picked = await open({ multiple: false, filters: [{ name: t("Subtítulos"), extensions: ["srt"] }] });
    if (typeof picked === "string") change((u) => ({ ...u, subtitles: picked }));
  }

  function pickWmImage(file: File) {
    const im = new Image();
    im.onload = () => setWmImage(im);
    im.src = URL.createObjectURL(file);
    setWmFileName(file.name);
  }

  // ---------- teclado ----------
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyRef.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    let handled = true;
    if (exporting && !exportHidden) {
      if (e.key === "Escape") {
        if (exportStatus.running) setExportHidden(true);
        else setExporting(false);
      }
      return;
    }
    if (ctrl && key === "z") undo();
    else if (ctrl && (key === "y" || (e.shiftKey && key === "z"))) redo();
    else if (ctrl && (key === "e" || key === "s")) {
      setExporting(true);
      setExportHidden(false);
    }
    else if (ctrl) handled = false;
    else if (e.key === " ") togglePlay();
    else if (key === "k") videoRef.current?.pause();
    else if (key === "l") {
      const video = videoRef.current;
      if (video && !video.paused) setShuttle((s) => Math.min(4, s * 2));
      else {
        setShuttle(1);
        void video?.play();
      }
    } else if (key === "j") {
      videoRef.current?.pause();
      seek(time - Math.max(1, shuttle));
    } else if (e.key === ",") step(-1);
    else if (e.key === ".") step(1);
    else if (e.key === "ArrowLeft") seek(time - (e.shiftKey ? 5 : 1));
    else if (e.key === "ArrowRight") seek(time + (e.shiftKey ? 5 : 1));
    else if (e.key === "Home") seek(0);
    else if (e.key === "End") seek(dur);
    else if (key === "i") markStart();
    else if (key === "o") markEnd();
    else if (e.key === "Delete" && sel != null) deleteSeg(sel);
    else if (e.key === "ArrowUp") selectOffset(-1);
    else if (e.key === "ArrowDown") selectOffset(1);
    else if (e.key === "Enter") {
      const seg = ui.segs.find((s) => s.id === sel);
      if (seg) playSeg(seg);
    } else if (key === "f") toggleFull();
    else if (e.key === "0") setZoom("fit");
    else if (e.key === "+") setZoom((z) => clamp((z === "fit" ? 1 : z) * 1.2, 0.1, 8));
    else if (e.key === "-") setZoom((z) => (z === "fit" ? "fit" : clamp(z / 1.2, 0.1, 8)));
    else if (e.key === "Escape") {
      if (markIn != null) setMarkIn(null);
      else if (document.fullscreenElement) void document.exitFullscreen();
      else if (exporting && exportStatus.running) setExportHidden(false);
      else props.onClose();
    } else handled = false;
    if (handled) e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey);
    const onFull = () => setFull(document.fullscreenElement === colRef.current);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFull);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  function toggleFull() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void colRef.current?.requestFullscreen().catch(() => setBanner({ text: t("No se pudo pasar a pantalla completa.") }));
  }

  function addRange(a: number, b: number) {
    const id = nextSegId++;
    const next = addSeg(ui.segs, a, b, dur, id);
    if (!next) return;
    setMarkIn(null);
    change((u) => ({ ...u, segs: next }));
    setSel(id);
  }

  // ---------- geometría de la vista ----------
  // Posición y Zonas muestran el cuadro completo (sin recorte) pero ya girado, con su editor encima.
  const sourceView = tab === "encuadre" || tab === "zonas";
  const pad = 24;
  const availW = Math.max(50, stage.w - pad * 2);
  const availH = Math.max(50, stage.h - pad * 2);
  const crop = ui.crop ? pxRect(ui.crop, srcW, srcH) : { x: 0, y: 0, w: srcW, h: srcH };
  const box = sourceView ? { x: 0, y: 0, w: srcW, h: srcH } : crop;
  const turned = ui.rotate % 180 === 90;
  const shownW = turned ? box.h : box.w;
  const shownH = turned ? box.w : box.h;
  const fitScale = Math.min(availW / shownW, availH / shownH);
  const scale = zoom === "fit" ? fitScale : zoom;
  const boxW = shownW * scale;
  const boxH = shownH * scale;
  const cropBoxW = box.w * scale;
  const cropBoxH = box.h * scale;
  const transform = `scale(${ui.flipH ? -1 : 1}, ${ui.flipV ? -1 : 1}) rotate(${ui.rotate}deg)`;
  const turn = { rotate: ui.rotate, flipH: ui.flipH, flipV: ui.flipV };

  const exportSegs = ui.segs.length > 0 ? ui.segs : dur > 0 ? [{ id: 0, start: 0, end: dur, name: "" }] : [];

  function zoomBy(factor: number) {
    const next = clamp(scale * factor, 0.1, 8);
    setZoom(next <= fitScale * 1.001 && factor < 1 ? "fit" : next);
  }

  return (
    <div className="editor video-editor">
      {(toolsErr || banner) && (
        <div className="banner" role="alert">
          <span>{banner?.text ?? toolsErr}</span>
          {banner?.photo && (
            <button type="button" className="btn-ghost" onClick={() => props.onOpenPhoto(banner.photo!)}>
              {t("Abrir en el editor de fotos")}
            </button>
          )}
          {banner && (
            <button type="button" title={t("Cerrar")} aria-label={t("Cerrar")} onClick={() => setBanner(null)}>
              ×
            </button>
          )}
        </div>
      )}
      <div className="editor-body">
        <div className="vstage-col" ref={colRef}>
          <div
            className="editor-stage vstage"
            ref={stageRef}
            onPointerDown={() => setKeysOpen(false)}
            onWheel={(e) => {
              if (e.deltaY === 0) return;
              zoomBy(e.deltaY > 0 ? 1 / 1.2 : 1.2);
            }}
          >
            <div
              className={`vscroll ${zoom !== "fit" ? "zoomed" : ""}`}
              ref={scrollRef}
              onPointerDown={(e) => {
                if (zoom === "fit" || e.target !== e.currentTarget && !(e.target as HTMLElement).closest(".vmedia")) return;
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
              }}
              onPointerMove={(e) => {
                const pan = panRef.current;
                if (!pan) return;
                e.currentTarget.scrollLeft = pan.left - (e.clientX - pan.x);
                e.currentTarget.scrollTop = pan.top - (e.clientY - pan.y);
              }}
              onPointerUp={() => (panRef.current = null)}
              onPointerCancel={() => (panRef.current = null)}
            >
              <div className="vframe" style={{ width: boxW, height: boxH }}>
                <div
                  className={`vcrop ${sourceView ? "free" : ""}`}
                  style={{
                    width: cropBoxW,
                    height: cropBoxH,
                    left: (boxW - cropBoxW) / 2,
                    top: (boxH - cropBoxH) / 2,
                    transform,
                  }}
                >
                  <div
                    className="vmedia"
                    style={{
                      width: srcW * scale,
                      height: srcH * scale,
                      left: -box.x * scale,
                      top: -box.y * scale,
                    }}
                  >
                    <video
                      ref={videoRef}
                      src={src}
                      crossOrigin="anonymous"
                      preload="auto"
                      className={glOk ? "vhidden" : ""}
                      onError={() => {
                        // El original no se pudo reproducir: se prepara la copia de vista previa (una vez).
                        if (!previewTried.current) void startPreview();
                        else if (previewName) setBanner({ text: t("Tampoco se pudo reproducir la vista previa. Igual puedes marcar a ciegas y guardar.") });
                      }}
                    />
                    <canvas ref={canvasRef} className={glOk ? "" : "vhidden"} />
                  </div>
                  {tab === "encuadre" && ui.crop && (
                    <RectEditor
                      rect={ui.crop}
                      turn={turn}
                      aspect={cropAspect == null ? null : (turned ? 1 / cropAspect : cropAspect) * (srcH / srcW)}
                      shade
                      label={`${framedSize(ui, { width: srcW, height: srcH }).w} × ${framedSize(ui, { width: srcW, height: srcH }).h}`}
                      onChange={(rect) => change((u) => ({ ...u, crop: rect }), "crop")}
                    />
                  )}
                  {tab === "zonas" &&
                    ui.zones.map((zone, i) =>
                      i === zoneSel ? (
                        <RectEditor
                          key={i}
                          rect={zone}
                          turn={turn}
                          round={zone.shape === "ellipse"}
                          aspect={null}
                          label={zone.kind === "blur" ? t("Difuminado") : t("Pixelado")}
                          onChange={(rect) => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, ...rect } : z)) }), `zone${i}`)}
                        />
                      ) : (
                        <div
                          key={i}
                          className={`vzone-ghost ${zone.shape === "ellipse" ? "round" : ""}`}
                          style={{ left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.w * 100}%`, height: `${zone.h * 100}%` }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setZoneSel(i);
                          }}
                        />
                      ),
                    )}
                </div>
                {!sourceView && wmUrl && !compare && <img className="vwm" src={wmUrl} alt="" draggable={false} />}
                {!sourceView &&
                  !compare &&
                  ui.texts.map((t) => (textPngs[t.id] && (textVisible(t, time) || (tab === "texto" && t.id === textSel)) ? <img key={t.id} className="vwm" src={textPngs[t.id]} alt="" draggable={false} /> : null))}
              </div>
            </div>
            {!glOk && (ui.zones.length > 0 || lut) && <p className="vnote">{t("Sin WebGL2: el color y las zonas no se ven aquí, pero sí se exportan.")}</p>}
            {previewProg != null && (
              <div className="vpreparing">
                <p>{t("Preparando la vista previa…")}</p>
                <div className="vbar">
                  <span style={{ width: `${Math.round(previewProg * 100)}%` }} />
                </div>
                <small>{t("Este formato no se ve directo en Windows: armo una copia liviana (solo la primera vez). Lo que guardes sale del original, con toda su calidad.")}</small>
              </div>
            )}
            {previewName && <div className="vpreview-tag" title={t("Lo que ves es una copia liviana; lo que guardes sale del original")}>{t("Vista previa")}</div>}
            <button type="button" className="editor-back neon-ring" title={t("Volver (Esc)")} aria-label={t("Volver")} onPointerDown={(e) => e.stopPropagation()} onClick={props.onClose}>
              <GlyphIcon name="back" size={16} />
            </button>
            <div className="editor-caption" title={entry.name}>
              {[entry.name, probe ? `${probe.width} × ${probe.height}` : "", probe ? `${Math.round(probe.fps * 100) / 100} fps` : "", dur ? fmtTime(dur, 1) : ""]
                .filter(Boolean)
                .join(" · ")}
            </div>
            {compare && <div className="editor-compare-tag">{t("Original")}</div>}
            <div className="editor-stage-tools" onPointerDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={`editor-compare-btn ${compare ? "on" : ""}`}
                title={t("Mantén pulsado para ver el original, sin color, zonas ni marca")}
                aria-label={t("Ver original")}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setCompare(true);
                }}
                onPointerUp={() => setCompare(false)}
                onPointerCancel={() => setCompare(false)}
              >
                <GlyphIcon name="eye" size={16} />
                <span>{t("Original")}</span>
              </button>
              <button
                type="button"
                className={`editor-compare-btn editor-keys-btn ${keysOpen ? "on" : ""}`}
                title={t("Atajos de teclado")}
                aria-label={t("Atajos de teclado")}
                onClick={() => setKeysOpen((v) => !v)}
              >
                ?
              </button>
              {keysOpen && (
                <dl className="editor-keys">
                  <dt>I · O</dt><dd>{t("marcar inicio · marcar fin")}</dd>
                  <dt>{t("Arrastrar en la línea")}</dt><dd>{t("crear un trozo de una vez")}</dd>
                  <dt>{t("Espacio")}</dt><dd>{t("reproducir o pausar")}</dd>
                  <dt>J · K · L</dt><dd>{t("atrás 1 s · pausa · adelante (L acelera)")}</dd>
                  <dt>, · .</dt><dd>{t("un cuadro atrás · adelante")}</dd>
                  <dt>{t("← → (Mayús)")}</dt><dd>1 s (5 s)</dd>
                  <dt>{t("↑ ↓ · Enter")}</dt><dd>{t("elegir trozo · reproducirlo")}</dd>
                  <dt>{t("Supr")}</dt><dd>{t("borrar el trozo elegido")}</dd>
                  <dt>{t("Rueda · 0")}</dt><dd>{t("zoom · ajustar a la ventana")}</dd>
                  <dt>F</dt><dd>{t("pantalla completa")}</dd>
                  <dt>Ctrl+Z · Ctrl+Y</dt><dd>{t("deshacer · rehacer")}</dd>
                  <dt>Ctrl+S</dt><dd>{t("guardar")}</dd>
                  <dt>Esc</dt><dd>{t("volver")}</dd>
                </dl>
              )}
            </div>
          </div>
          <Transport
            time={time}
            dur={dur}
            playing={playing}
            shuttle={shuttle}
            markIn={markIn}
            mute={ui.mute}
            onPlay={togglePlay}
            onStep={step}
            onIn={markStart}
            onOut={markEnd}
            onRotate={(deg) => change((u) => ({ ...u, rotate: (u.rotate + deg + 360) % 360 }))}
            canUndo={past.current.length > 0}
            canRedo={future.current.length > 0}
            onUndo={undo}
            onRedo={redo}
            zoomPct={Math.round(scale * 100)}
            fitPct={Math.round(fitScale * 100)}
            fitted={zoom === "fit"}
            onZoom={(z) => setZoom(z)}
            onZoomBy={zoomBy}
            full={full}
            onFull={toggleFull}
          />
          <Timeline
            dur={dur}
            time={time}
            segs={ui.segs}
            sel={sel}
            markIn={markIn}
            strip={strip}
            view={view}
            setView={setView}
            onSeek={seek}
            onSelect={(id) => {
              setSel(id);
              const seg = ui.segs.find((s) => s.id === id);
              if (seg) seek(seg.start);
            }}
            onEdge={(id, edge, t) => change((u) => ({ ...u, segs: moveEdge(u.segs, id, edge, t, dur) }), `edge${id}${edge}`)}
            onRange={addRange}
            suggest={suggest}
          />
        </div>
        <aside className="editor-side" style={{ width: sideW, flex: `0 0 ${sideW}px` }}>
          <div
            className="split split-x editor-split"
            title={t("Arrastrar para cambiar el ancho · doble clic restaura")}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              sideDrag.current = e.clientX;
              document.body.classList.add("resizing-x");
            }}
            onPointerMove={(e) => {
              if (sideDrag.current == null) return;
              const dx = e.clientX - sideDrag.current;
              sideDrag.current = e.clientX;
              setSideW((w) => clamp(w - dx, SIDE_MIN, SIDE_MAX));
            }}
            onPointerUp={() => {
              sideDrag.current = null;
              document.body.classList.remove("resizing-x");
            }}
            onPointerCancel={() => {
              sideDrag.current = null;
              document.body.classList.remove("resizing-x");
            }}
            onDoubleClick={() => setSideW(SIDE_DEF)}
          />
          <div className="editor-actions">
            <div className="editor-save">
              <button
                type="button"
                className="btn-send neon-ring"
                title={tools ? t("Guardar como archivos nuevos · Ctrl+S") : t("Requiere FFmpeg")}
                disabled={!tools || exportSegs.length === 0}
                onClick={() => {
                  setSaveDir(null);
                  setExporting(true);
                  setExportHidden(false);
                }}
              >
                <GlyphIcon name="save" size={16} />
                {ui.segs.length > 1 ? t("Guardar {n} trozos", { n: ui.segs.length }) : ui.segs.length === 1 ? t("Guardar trozo") : t("Guardar")}
              </button>
              <button
                type="button"
                className="btn-ghost editor-ico-btn"
                title={tools ? t("Guardar como… (elegir otra carpeta)") : t("Requiere FFmpeg")}
                aria-label={t("Guardar como")}
                disabled={!tools || exportSegs.length === 0}
                onClick={() => void saveAs()}
              >
                <GlyphIcon name="savecopy" size={18} />
              </button>
              <button type="button" className="btn-ghost editor-ico-btn" title={tools ? t("Guardar este cuadro como foto") : t("Requiere FFmpeg")} aria-label={t("Guardar fotograma")} disabled={!tools} onClick={() => void saveFrame()}>
                <Camera size={18} aria-hidden />
              </button>
            </div>
            <span className="editor-save-size">
              {t("Al guardar")}{" "}{outputSize(frame, 1920).w}×{outputSize(frame, 1920).h}
            </span>
            <button
              type="button"
              className="btn-ghost editor-ico-btn editor-reset"
              title={t("Restablecer efectos (los trozos se mantienen)")}
              aria-label={t("Restablecer")}
              onClick={() => change((u) => ({ ...uiZero(), segs: u.segs, wm: { ...u.wm, on: false } }))}
            >
              <GlyphIcon name="reset" size={18} />
            </button>
          </div>
          <div className="editor-side-main">
          <div className="editor-tools">
            <TabBtn tab="trozos" cur={tab} set={setTab} title={t("Trozos")} dot={ui.segs.length > 0} icon={<Scissors size={20} strokeWidth={1.6} />} />
            <TabBtn tab="color" cur={tab} set={setTab} title={t("editor|Ajustar")} dot={!!adjust || ui.vignette !== 0 || ui.marco !== 0} icon={<GlyphIcon name="tools" size={20} />} />
            <TabBtn tab="zonas" cur={tab} set={setTab} title={t("Difuminar zonas")} dot={ui.zones.length > 0} icon={<GlyphIcon name="blur" size={20} />} />
            <TabBtn tab="texto" cur={tab} set={setTab} title={t("Texto")} dot={ui.texts.length > 0} icon={<GlyphIcon name="text" size={20} />} />
            <TabBtn tab="marca" cur={tab} set={setTab} title={t("Marca de agua")} dot={ui.wm.on} icon={<GlyphIcon name="wm" size={20} />} />
            <TabBtn tab="encuadre" cur={tab} set={setTab} title={t("Posición")} dot={!!ui.crop || ui.rotate !== 0 || ui.flipH || ui.flipV} icon={<GlyphIcon name="crop" size={20} />} />
            <TabBtn
              tab="efectos"
              cur={tab}
              set={setTab}
              title={t("Audio y efectos")}
              dot={ui.mute || ui.volume !== 1 || ui.normalize || ui.speed !== 1 || ui.stabilize > 0 || ui.fadeIn > 0 || ui.fadeOut > 0 || !!ui.subtitles}
              icon={<Gauge size={20} strokeWidth={1.6} />}
            />
          </div>
          {tab === "trozos" && (
            <>
              <Card title={t("Trozos ({n})", { n: ui.segs.length })}>
                {ui.segs.length === 0 ? (
                  <p className="hint">
                    {t("Marca el inicio con")}{" "}<kbd>I</kbd> {t("y el fin con")}{" "}<kbd>O</kbd>{t(", o arrastra sobre la línea de tiempo.")}
                  </p>
                ) : (
                  <ol className="vsegs">
                    {ui.segs.map((seg, i) => {
                      const out = outDuration(seg, segSpeed(seg, ui.speed));
                      return (
                        <li key={seg.id} className={seg.id === sel ? "on" : ""} onClick={() => { setSel(seg.id); seek(seg.start); }}>
                          <span className="vseg-n">{i + 1}</span>
                          <button type="button" className="vseg-play" title={t("Reproducir este trozo (Enter)")} aria-label={t("Reproducir este trozo")} onClick={(e) => { e.stopPropagation(); playSeg(seg); }}>
                            <Play size={13} aria-hidden />
                          </button>
                          <span className="vseg-t">
                            {fmtTime(seg.start)}–{fmtTime(seg.end)}
                            <small className={out > X_LIMIT ? "warn" : ""} title={out > X_LIMIT ? t("X sin Premium acepta hasta 2:20") : undefined}>
                              {fmtTime(out)}
                              {out > X_LIMIT ? " ⚠" : ""}
                            </small>
                          </span>
                          <input
                            className="vseg-name"
                            placeholder={t("nombre")}
                            value={seg.name}
                            maxLength={80}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const name = e.target.value;
                              change((u) => ({ ...u, segs: u.segs.map((s) => (s.id === seg.id ? { ...s, name } : s)) }), `name${seg.id}`);
                            }}
                          />
                          <select
                            className={`vseg-speed ${seg.speed ? "on" : ""}`}
                            title={t("Velocidad de este trozo (0,5× = cámara lenta). «Igual» usa la de Efectos.")}
                            value={seg.speed ? String(seg.speed) : ""}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const speed = e.target.value ? Number(e.target.value) : null;
                              change((u) => ({ ...u, segs: u.segs.map((s) => (s.id === seg.id ? { ...s, speed } : s)) }));
                            }}
                          >
                            <option value="">{ui.speed === 1 ? "1×" : `${String(ui.speed).replace(".", ",")}×`}</option>
                            {SEG_SPEEDS.filter((s) => s !== ui.speed).map((s) => (
                              <option key={s} value={String(s)}>
                                {String(s).replace(".", ",")}×{s < 1 ? t(" lenta") : s > SILENT_FROM ? t(" rápida, sin audio") : s > 1 ? t(" rápida") : ""}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="vseg-del" title={t("Borrar (Supr)")} aria-label={t("Borrar trozo")} onClick={(e) => { e.stopPropagation(); deleteSeg(seg.id); }}>
                            <Trash2 size={13} aria-hidden />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </Card>
              <Card title={t("Sugerir cortes")}>
                <p className="hint">{t("Marca en la línea de tiempo los cambios de escena y los silencios.")}</p>
                <div className="vsuggest-row">
                  <span className="hint">{t("Sensibilidad")}</span>
                  <div className="editor-seg">
                    {SENSITIVITY.map(([value, label]) => (
                      <button key={label} type="button" className={sensitivity === value ? "on" : ""} disabled={suggesting != null} onClick={() => setSensitivity(value)}>
                        {t(label)}
                      </button>
                    ))}
                  </div>
                </div>
                {suggesting != null ? (
                  <div className="vprogress">
                    <div className="vbar">
                      <span style={{ width: `${Math.round(suggesting * 100)}%` }} />
                    </div>
                    <small>
                      {t("Revisando el video…")}{" "}{Math.round(suggesting * 100)} %{" "}
                      <button type="button" className="editor-eyedrop" onClick={() => void videoCancel()}>
                        {t("Detener")}
                      </button>
                    </small>
                  </div>
                ) : (
                  <button type="button" className="btn-ghost vwide" disabled={!tools} onClick={() => void runSuggest()}>
                    <Wand2 size={14} aria-hidden /> {suggest ? t("Buscar de nuevo") : t("Buscar cortes")}
                  </button>
                )}
                {suggest && suggesting == null && (
                  <>
                    <p className="hint">
                      {tn(suggest.scenes.length, "{n} cambio de escena (rayas blancas)", "{n} cambios de escena (rayas blancas)")} ·{" "}
                      {probe?.hasAudio === false ? t("sin audio") : tn(suggest.silences.length, "{n} silencio (franjas grises)", "{n} silencios (franjas grises)")}
                    </p>
                    <div className="editor-places">
                      <button type="button" disabled={suggest.scenes.length === 0} title={t("Un trozo por escena (de al menos 1 s)")} onClick={() => addRanges(scenesToRanges(suggest.scenes, dur))}>
                        {t("Trozos por escena")}
                      </button>
                      <button type="button" disabled={suggest.silences.length === 0} title={t("Un trozo por cada parte con sonido, sin los silencios")} onClick={() => addRanges(speechRanges(suggest.silences, dur))}>
                        {t("Trozos sin silencios")}
                      </button>
                      <button type="button" onClick={() => setSuggest(null)}>
                        {t("Ocultar")}
                      </button>
                    </div>
                  </>
                )}
              </Card>
              <p className="hint">{t("Atajos de teclado: botón «?» arriba a la derecha del video.")}</p>
            </>
          )}
          {tab === "encuadre" && (
            <>
              <Card title={t("Girar y voltear")}>
                <div className="editor-places">
                  <button type="button" onClick={() => change((u) => ({ ...u, rotate: (u.rotate + 270) % 360 }))}>
                    <RotateCcw size={14} aria-hidden /> {t("Izquierda")}
                  </button>
                  <button type="button" onClick={() => change((u) => ({ ...u, rotate: (u.rotate + 90) % 360 }))}>
                    <RotateCw size={14} aria-hidden /> {t("Derecha")}
                  </button>
                  <button type="button" disabled={ui.rotate === 0} onClick={() => change((u) => ({ ...u, rotate: 0 }))}>
                    0°
                  </button>
                  <button type="button" className={ui.flipH ? "on" : ""} onClick={() => change((u) => ({ ...u, flipH: !u.flipH }))}>
                    <FlipHorizontal2 size={14} aria-hidden /> {t("Espejo")}
                  </button>
                  <button type="button" className={ui.flipV ? "on" : ""} onClick={() => change((u) => ({ ...u, flipV: !u.flipV }))}>
                    <FlipVertical2 size={14} aria-hidden /> {t("Invertir")}
                  </button>
                </div>
              </Card>
              <Card title={t("Recorte")}>
                <fieldset className="vff-gate" disabled={!tools} title={tools ? undefined : t("Requiere FFmpeg")}>
                <div className="editor-places">
                  <button type="button" className={!ui.crop ? "on" : ""} onClick={() => change((u) => ({ ...u, crop: null }))}>
                    {t("Sin recorte")}
                  </button>
                  {ASPECTS.map(([aspect, label]) => (
                    <button
                      key={label}
                      type="button"
                      className={ui.crop && cropAspect === aspect ? "on" : ""}
                      onClick={() => {
                        setCropAspect(aspect);
                        change((u) => ({ ...u, crop: centeredCrop(aspect, u.rotate, srcW, srcH, u.crop) }), "crop");
                      }}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
                <p className="hint">
                  {ui.crop
                    ? t("Arrastra el marco o sus esquinas. Queda en {w} × {h}.", { w: frame.w, h: frame.h })
                    : t("Elige una proporción para recortar.")}
                </p>
                </fieldset>
              </Card>
            </>
          )}
          {tab === "color" && (
            <>
              <Card title={t("Looks")}>
                <div className="vlooks">
                  <button type="button" className={ui.look == null ? "on" : ""} onClick={() => change((u) => ({ ...u, look: null }))}>
                    {t("Ninguno")}
                  </button>
                  {PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={ui.look === p.id ? "on" : ""}
                      style={{ backgroundImage: `linear-gradient(135deg, ${p.swatch[0]}, ${p.swatch[1]})` }}
                      onClick={() => change((u) => ({ ...u, look: p.id, lookAmount: 100 }))}
                    >
                      <span>{p.label}</span>
                    </button>
                  ))}
                </div>
                {ui.look && (
                  <SliderRow icon="power" label={t("Intensidad")} value={ui.lookAmount} min={0} max={100} def={100} onChange={(n) => change((u) => ({ ...u, lookAmount: n }), "lookAmount")} />
                )}
              </Card>
              <Card
                title={t("Ajustes")}
                action={
                  COLOR_KEYS.some((k) => ui.color[k] !== 0) ? (
                    <button type="button" className="editor-eyedrop" onClick={() => change((u) => ({ ...u, color: uiZero().color }))}>
                      {t("Restablecer")}
                    </button>
                  ) : undefined
                }
              >
                {COLOR_KEYS.map((key) => (
                  <SliderRow key={key} icon={key} label={COLOR_LABELS[key]} value={ui.color[key]} min={-100} max={100} def={0} onChange={(n) => change((u) => ({ ...u, color: { ...u.color, [key]: n } }), key)} />
                ))}
              </Card>
              <Card title={t("Viñeta y marco")}>
                <SliderRow
                  icon="vignette"
                  label={t("Viñeta")}
                  value={ui.vignette}
                  min={-100}
                  max={100}
                  def={0}
                  hint={t("Óvalo que oscurece (derecha) o aclara (izquierda) las orillas")}
                  onChange={(n) => change((u) => ({ ...u, vignette: n }), "vignette")}
                />
                <SliderRow
                  icon="marco"
                  label={t("Marco")}
                  value={ui.marco}
                  min={-100}
                  max={100}
                  def={0}
                  hint={t("Borde difuminado: negro (derecha) o blanco (izquierda)")}
                  onChange={(n) => change((u) => ({ ...u, marco: n }), "marco")}
                />
                <p className="hint">{t("Izquierda aclara, derecha oscurece.")}</p>
              </Card>
              <p className="hint">{t("Mismo color que el editor de fotos.")}</p>
            </>
          )}
          {tab === "zonas" && (
            <>
              <Card title={t("Tapar una zona")}>
                <div className="editor-places">
                  <button type="button" disabled={ui.zones.length >= 8} onClick={() => { change((u) => ({ ...u, zones: [...u.zones, { x: 0.35, y: 0.3, w: 0.3, h: 0.4, kind: "blur", strength: 50, shape: "ellipse", soft: 20 }] })); setZoneSel(ui.zones.length); }}>
                    {t("+ Difuminado")}
                  </button>
                  <button type="button" disabled={ui.zones.length >= 8} onClick={() => { change((u) => ({ ...u, zones: [...u.zones, { x: 0.35, y: 0.3, w: 0.3, h: 0.4, kind: "pixel", strength: 50, shape: "ellipse", soft: 20 }] })); setZoneSel(ui.zones.length); }}>
                    {t("+ Pixelado")}
                  </button>
                </div>
                {ui.zones.length === 0 && <p className="hint">{t("Tapa una patente o una cara durante todo el video.")}</p>}
                {ui.zones.map((zone, i) => (
                  <div key={i} className={`vzone-row ${i === zoneSel ? "on" : ""}`} onClick={() => setZoneSel(i)}>
                    <div className="editor-seg">
                      <button type="button" className={zone.kind === "blur" ? "on" : ""} onClick={() => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, kind: "blur" } : z)) }))}>
                        {t("Difuminado")}
                      </button>
                      <button type="button" className={zone.kind === "pixel" ? "on" : ""} onClick={() => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, kind: "pixel" } : z)) }))}>
                        {t("Pixelado")}
                      </button>
                      <button type="button" title={t("Quitar zona")} aria-label={t("Quitar zona")} onClick={(e) => { e.stopPropagation(); change((u) => ({ ...u, zones: u.zones.filter((_, j) => j !== i) })); setZoneSel(0); }}>
                        <Trash2 size={13} aria-hidden />
                      </button>
                    </div>
                    <div className="editor-seg">
                      <button type="button" className={zone.shape !== "ellipse" ? "on" : ""} onClick={() => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, shape: "rect" } : z)) }))}>
                        {t("▭ Rectángulo")}
                      </button>
                      <button type="button" className={zone.shape === "ellipse" ? "on" : ""} onClick={() => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, shape: "ellipse" } : z)) }))}>
                        {t("◯ Óvalo")}
                      </button>
                      <button
                        type="button"
                        title={t("Hacerla circular (mismo ancho y alto en el video)")}
                        onClick={() =>
                          change((u) => ({
                            ...u,
                            zones: u.zones.map((z, j) => {
                              if (j !== i) return z;
                              const side = Math.min(z.w * srcW, z.h * srcH);
                              const w = side / srcW;
                              const h = side / srcH;
                              return { ...z, shape: "ellipse", x: z.x + (z.w - w) / 2, y: z.y + (z.h - h) / 2, w, h };
                            }),
                          }))
                        }
                      >
                        {t("Círculo")}
                      </button>
                    </div>
                    <SliderRow icon="power" label={t("Intensidad")} value={zone.strength} min={1} max={100} def={50} onChange={(n) => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, strength: n } : z)) }), `zs${i}`)} />
                    <SliderRow
                      icon="feather"
                      label={t("Borde")}
                      value={zone.soft}
                      min={0}
                      max={100}
                      def={0}
                      fmt={(n) => (n === 0 ? "duro" : `${n}`)}
                      hint={t("0 = borde duro; más alto = el efecto se desvanece hacia el borde")}
                      onChange={(n) => change((u) => ({ ...u, zones: u.zones.map((z, j) => (j === i ? { ...z, soft: n } : z)) }), `zsoft${i}`)}
                    />
                  </div>
                ))}
              </Card>
              <p className="hint">{t("Hasta 8 zonas, sobre el cuadro completo.")}</p>
            </>
          )}
          {tab === "marca" && (
            <>
              <WatermarkDesigner wm={ui.wm} setWm={(update) => change((u) => ({ ...u, wm: update(u.wm) }), "wm")} fileName={wmFileName} onPickImage={pickWmImage} />
              <p className="hint">{t("Sobre el cuadro final ({w} × {h}).", { w: frame.w, h: frame.h })}</p>
            </>
          )}
          {tab === "texto" && (
            <>
              <Card title={t("Textos ({n})", { n: ui.texts.length })}>
                <button
                  type="button"
                  className="btn-ghost vwide"
                  disabled={ui.texts.length >= 8}
                  onClick={() => {
                    const id = nextTextId++;
                    const start = clamp(time, 0, Math.max(0, dur - 0.5));
                    const fresh: VText = { id, text: t("Texto"), start, end: Math.min(dur || start + 3, start + 3), size: 7, pos: "bc", color: "#ffffff", box: false };
                    change((u) => ({ ...u, texts: [...u.texts, fresh] }));
                    setTextSel(id);
                  }}
                >
                  <Type size={14} aria-hidden /> {t("Agregar texto aquí ({time})", { time: fmtTime(time) })}
                </button>
                {ui.texts.length === 0 && <p className="hint">{t("Hasta 8 textos, cada uno con su inicio y fin.")}</p>}
                {ui.texts.map((vt) => {
                  const set = (patch: Partial<VText>, key = "") => change((u) => ({ ...u, texts: u.texts.map((x) => (x.id === vt.id ? { ...x, ...patch } : x)) }), key);
                  return (
                    <div
                      key={vt.id}
                      className={`vzone-row vtext-row ${vt.id === textSel ? "on" : ""}`}
                      onClick={() => {
                        if (textSel !== vt.id) seek(vt.start);
                        setTextSel(vt.id);
                      }}
                    >
                      <div className="vtext-head">
                        <textarea className="vseg-name vtext-input" rows={2} value={vt.text} maxLength={200} onChange={(e) => set({ text: e.target.value }, `text${vt.id}`)} />
                        <button
                          type="button"
                          className="vseg-del"
                          title={t("Quitar texto")}
                          aria-label={t("Quitar texto")}
                          onClick={(e) => {
                            e.stopPropagation();
                            change((u) => ({ ...u, texts: u.texts.filter((x) => x.id !== vt.id) }));
                          }}
                        >
                          <Trash2 size={13} aria-hidden />
                        </button>
                      </div>
                      <div className="vtext-times">
                        <span>
                          {t("Desde")}{" "}<b>{fmtTime(vt.start)}</b>
                          <button type="button" className="editor-eyedrop" title={t("Que empiece en el punto actual del video")} onClick={(e) => { e.stopPropagation(); set({ start: Math.min(time, vt.end - 0.1) }); }}>
                            {t("aquí")}
                          </button>
                        </span>
                        <span>
                          {t("hasta")}{" "}<b>{fmtTime(vt.end)}</b>
                          <button type="button" className="editor-eyedrop" title={t("Que termine en el punto actual del video")} onClick={(e) => { e.stopPropagation(); set({ end: Math.max(time, vt.start + 0.1) }); }}>
                            {t("aquí")}
                          </button>
                        </span>
                      </div>
                      <SliderRow icon="power" label={t("Tamaño")} value={vt.size} min={3} max={20} def={7} onChange={(n) => set({ size: n }, `tsize${vt.id}`)} />
                      <div className="vtext-style">
                        <div className="vtext-pos" role="group" aria-label={t("Posición")}>
                          {TEXT_POSITIONS.map((p) => (
                            <button key={p} type="button" className={vt.pos === p ? "on" : ""} title={t("Posición en el cuadro")} onClick={() => set({ pos: p })}>
                              {POS_ARROWS[p]}
                            </button>
                          ))}
                        </div>
                        <div className="vtext-colors">
                          {TEXT_COLORS.map((c) => (
                            <button key={c} type="button" className={vt.color === c ? "on" : ""} style={{ background: c }} title={t("Color")} aria-label={`Color ${c}`} onClick={() => set({ color: c })} />
                          ))}
                          <label className="editor-pin">
                            <input type="checkbox" checked={vt.box} onChange={(e) => set({ box: e.target.checked })} />
                            {t("fondo")}
                          </label>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </Card>
              <p className="hint">{t("Los tiempos son del video original.")}</p>
            </>
          )}
          {tab === "efectos" && (
            <>
              <Card title={t("Audio")}>
                <label className="editor-pin">
                  <input type="checkbox" checked={ui.mute} onChange={(e) => change((u) => ({ ...u, mute: e.target.checked }))} />
                  {t("quitar el audio")}{" "}{probe && !probe.hasAudio ? t("(este video no tiene)") : ""}
                </label>
                {!ui.mute && (
                  <>
                    <SliderRow
                      icon="brightness"
                      label={t("Volumen")}
                      value={Math.round(ui.volume * 100)}
                      min={0}
                      max={300}
                      def={100}
                      fmt={(n) => `${n} %`}
                      hint={t("Sobre 100 % solo se oye al guardar")}
                      onChange={(n) => change((u) => ({ ...u, volume: n / 100 }), "volume")}
                    />
                    <label className="editor-pin" title={t("Volumen parejo · se oye al guardar")}>
                      <input type="checkbox" checked={ui.normalize} onChange={(e) => change((u) => ({ ...u, normalize: e.target.checked }))} />
                      {t("emparejar el volumen (normalizar)")}
                    </label>
                  </>
                )}
              </Card>
              <Card title={t("Velocidad")}>
                <div className="editor-seg">
                  {SPEEDS.map((s) => (
                    <button key={s} type="button" className={ui.speed === s ? "on" : ""} onClick={() => change((u) => ({ ...u, speed: s }))}>
                      {String(s).replace(".", ",")}×
                    </button>
                  ))}
                </div>
                <p className="hint">{t("La velocidad de un solo trozo se elige en Trozos.")}</p>
                {(ui.speed < 1 || ui.segs.some((s) => s.speed != null && s.speed < 1)) && (
                  <label className="editor-pin" title={t("Cámara lenta sin saltos · guardar tarda más")}>
                    <input type="checkbox" checked={ui.smoothSlow} onChange={(e) => change((u) => ({ ...u, smoothSlow: e.target.checked }))} />
                    {t("cámara lenta suave (tarda más al guardar)")}
                  </label>
                )}
              </Card>
              <Card title={t("Estabilizar")}>
                <fieldset className="vff-gate" disabled={!tools?.vidstab} title={!tools ? t("Requiere FFmpeg") : !tools.vidstab ? t("Requiere FFmpeg con vid.stab (versión GPL)") : undefined}>
                <SliderRow
                  icon="power"
                  label={t("Suavizar")}
                  value={ui.stabilize}
                  min={0}
                  max={100}
                  def={0}
                  fmt={(n) => (n === 0 ? "no" : `${n}`)}
                  hint={t("Quita el temblor de la cámara en mano")}
                  onChange={(n) => change((u) => ({ ...u, stabilize: n }), "stabilize")}
                />
                <p className="hint">
                  {ui.stabilize > 0
                    ? t("Se ve al guardar, que tarda casi el doble.")
                    : t("Para videos grabados a mano. Sin vista previa.")}
                </p>
                </fieldset>
              </Card>
              <Card title={t("Fundidos")}>
                <SliderRow icon="brightness" label={t("Entrada")} value={Math.round(ui.fadeIn * 10)} min={0} max={30} def={0} fmt={(n) => `${(n / 10).toFixed(1)} s`} onChange={(n) => change((u) => ({ ...u, fadeIn: n / 10 }), "fadeIn")} />
                <SliderRow icon="black" label={t("Salida")} value={Math.round(ui.fadeOut * 10)} min={0} max={30} def={0} fmt={(n) => `${(n / 10).toFixed(1)} s`} onChange={(n) => change((u) => ({ ...u, fadeOut: n / 10 }), "fadeOut")} />
                <p className="hint">{t("En cada trozo. Se ven al guardar.")}</p>
              </Card>
              <Card
                title={t("Subtítulos")}
                action={
                  ui.subtitles ? (
                    <button type="button" className="editor-eyedrop" onClick={() => change((u) => ({ ...u, subtitles: null }))}>
                      {t("Quitar")}
                    </button>
                  ) : undefined
                }
              >
                {ui.subtitles ? <p className="hint vfile">{ui.subtitles.split(/[\\/]/).pop()}</p> : <p className="hint">{t("Un .srt con los tiempos del video original.")}</p>}
                <button type="button" className="btn-ghost vwide" onClick={() => void pickSubtitles()}>
                  {ui.subtitles ? t("Cambiar .srt…") : t("Elegir .srt…")}
                </button>
              </Card>
            </>
          )}
          </div>
        </aside>
      </div>
      {exporting && (
        <ExportDialog
          entry={entry}
          segs={exportSegs}
          edit={edit}
          probe={probe}
          tools={tools}
          frame={frame}
          dir={saveDir}
          onDir={setSaveDir}
          onClose={() => setExporting(false)}
          hidden={exportHidden}
          onHide={() => setExportHidden(true)}
          onStatus={setExportStatus}
        />
      )}
      {exporting && exportHidden && (
        <button
          type="button"
          className={`vjob ${exportStatus.error ? "err" : !exportStatus.running ? "ok" : ""}`}
          title={t("Ver el guardado")}
          onClick={() => setExportHidden(false)}
        >
          {exportStatus.running ? (
            <>
              <span className="vjob-bar">
                <span style={{ width: `${Math.round(exportStatus.fraction * 100)}%` }} />
              </span>
              {t("Guardando {pct} %", { pct: Math.round(exportStatus.fraction * 100) })}
            </>
          ) : exportStatus.error ? (
            t("No se pudo guardar · ver")
          ) : (
            tn(exportStatus.files, "Listo: {n} archivo · ver", "Listo: {n} archivos · ver")
          )}
        </button>
      )}
    </div>
  );
}

type ExportStatus = { running: boolean; fraction: number; files: number; error: string };

/** Recorte centrado más grande con la proporción pedida (en el cuadro ya girado). Libre conserva el actual. */
function centeredCrop(aspect: number | null, rotate: number, w: number, h: number, current: VideoRect | null): VideoRect | null {
  if (aspect == null) return current ?? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };
  const source = rotate % 180 === 90 ? 1 / aspect : aspect;
  let cw = w;
  let ch = w / source;
  if (ch > h) {
    ch = h;
    cw = h * source;
  }
  return { x: (1 - cw / w) / 2, y: (1 - ch / h) / 2, w: cw / w, h: ch / h };
}

/** Herramienta del panel: solo ícono con su nombre al pasar el mouse, como en el editor de fotos. */
function TabBtn(props: { tab: Tab; cur: Tab; set: (t: Tab) => void; icon: React.ReactNode; title: string; dot?: boolean }) {
  return (
    <button type="button" className={`btn-ghost ${props.cur === props.tab ? "on" : ""}`} title={props.title} aria-label={props.title} onClick={() => props.set(props.tab)}>
      {props.icon}
      {props.dot && <i className="tab-dot" aria-label={t("con cambios")} />}
    </button>
  );
}

/** Rectángulo editable sobre el cuadro (coordenadas normalizadas): se arrastra y se ajusta por las esquinas. */
/** Rectángulo editable sobre el cuadro (coordenadas normalizadas): se arrastra y se ajusta por las esquinas.
 * Vive dentro del contenedor girado/volteado; `turn` permite llevar el puntero a las coordenadas del cuadro. */
function RectEditor(props: {
  rect: VideoRect;
  aspect: number | null;
  turn: { rotate: number; flipH: boolean; flipV: boolean };
  shade?: boolean;
  round?: boolean;
  label?: string;
  onChange: (r: VideoRect) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: string; x: number; y: number; rect: VideoRect } | null>(null);
  const r = props.rect;

  function point(e: ReactPointerEvent) {
    const parent = ref.current!.parentElement!;
    const box = parent.getBoundingClientRect();
    let dx = e.clientX - (box.left + box.width / 2);
    let dy = e.clientY - (box.top + box.height / 2);
    // El contenedor tiene transform: scale(fx, fy) rotate(θ). Se deshace: primero el volteo, después el giro.
    if (props.turn.flipH) dx = -dx;
    if (props.turn.flipV) dy = -dy;
    const a = (props.turn.rotate * Math.PI) / 180;
    const lx = Math.cos(a) * dx + Math.sin(a) * dy;
    const ly = -Math.sin(a) * dx + Math.cos(a) * dy;
    return { x: lx / parent.offsetWidth + 0.5, y: ly / parent.offsetHeight + 0.5 };
  }

  function down(mode: string) {
    return (e: ReactPointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      const p = point(e);
      drag.current = { mode, x: p.x, y: p.y, rect: r };
    };
  }

  function move(e: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    const s = d.rect;
    if (d.mode === "move") {
      props.onChange({ ...s, x: clamp(s.x + p.x - d.x, 0, 1 - s.w), y: clamp(s.y + p.y - d.y, 0, 1 - s.h) });
      return;
    }
    // Esquina opuesta fija.
    const ax = d.mode.includes("w") ? s.x + s.w : s.x;
    const ay = d.mode.includes("n") ? s.y + s.h : s.y;
    const px = clamp(p.x, 0, 1);
    const py = clamp(p.y, 0, 1);
    let w = Math.max(0.02, Math.abs(px - ax));
    let h = Math.max(0.02, Math.abs(py - ay));
    if (props.aspect) {
      h = w / props.aspect;
      const maxH = d.mode.includes("n") ? ay : 1 - ay;
      const maxW = d.mode.includes("w") ? ax : 1 - ax;
      if (h > maxH) {
        h = maxH;
        w = h * props.aspect;
      }
      if (w > maxW) {
        w = maxW;
        h = w / props.aspect;
      }
    }
    const x = d.mode.includes("w") ? ax - w : ax;
    const y = d.mode.includes("n") ? ay - h : ay;
    props.onChange({ x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - h), w, h });
  }

  const up = () => {
    drag.current = null;
  };

  const style = { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` };
  // La etiqueta se contragira para que se lea derecha.
  const labelTurn = `rotate(${-props.turn.rotate}deg) scale(${props.turn.flipH ? -1 : 1}, ${props.turn.flipV ? -1 : 1})`;
  return (
    <div ref={ref} className={`vrect ${props.shade ? "shade" : ""} ${props.round ? "round" : ""}`} style={style} onPointerDown={down("move")} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {props.label && (
        <span className="vrect-label" style={{ transform: labelTurn }}>
          {props.label}
        </span>
      )}
      {["nw", "ne", "sw", "se"].map((corner) => (
        <span key={corner} className={`vrect-h ${corner}`} onPointerDown={down(corner)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      ))}
    </div>
  );
}

const ZOOMS = [25, 50, 75, 100, 150, 200, 300];

function Transport(props: {
  time: number;
  dur: number;
  playing: boolean;
  shuttle: number;
  markIn: number | null;
  mute: boolean;
  onPlay: () => void;
  onStep: (frames: number) => void;
  onIn: () => void;
  onOut: () => void;
  onRotate: (deg: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  zoomPct: number;
  fitPct: number;
  fitted: boolean;
  onZoom: (zoom: "fit" | number) => void;
  onZoomBy: (factor: number) => void;
  full: boolean;
  onFull: () => void;
}) {
  return (
    <div className="vtransport">
      <button type="button" className="icon-btn" title={t("Un cuadro atrás (,)")} aria-label={t("Un cuadro atrás")} onClick={() => props.onStep(-1)}>
        <SkipBack size={15} aria-hidden />
      </button>
      <button type="button" className="icon-btn primary" title={t("Reproducir / pausar (Espacio)")} aria-label={t("Reproducir o pausar")} onClick={props.onPlay}>
        {props.playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
      </button>
      <button type="button" className="icon-btn" title={t("Un cuadro adelante (.)")} aria-label={t("Un cuadro adelante")} onClick={() => props.onStep(1)}>
        <SkipForward size={15} aria-hidden />
      </button>
      <span className="vtime">
        {fmtTime(props.time, 2)} <small>/ {fmtTime(props.dur, 1)}</small>
        {props.shuttle > 1 && <small className="vshuttle">{props.shuttle}×</small>}
      </span>
      <span title={props.mute ? t("Sin audio al guardar") : t("Con audio")} className="vmute">
        {props.mute ? <VolumeX size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
      </span>
      <span className="vspacer" />
      <button
        type="button"
        className={`btn-ghost vmark ${props.markIn != null ? "set" : "next"}`}
        aria-label={t("Marcar inicio (I)")}
        title={props.markIn != null ? t("Inicio en {time} · I para moverlo", { time: fmtTime(props.markIn) }) : t("Marcar inicio · I")}
        onClick={props.onIn}
      >
        <MarkGlyph side="start" />
        {props.markIn != null && <span className="vmark-time">{fmtTime(props.markIn)}</span>}
      </button>
      <button
        type="button"
        className={`btn-ghost vmark ${props.markIn != null ? "next" : ""}`}
        aria-label={t("Marcar fin (O)")}
        title={t("Marcar fin y crear trozo · O")}
        onClick={props.onOut}
      >
        <MarkGlyph side="end" />
      </button>
      <span className="vspacer" />
      <div className="editor-zoom vbar-tools">
        <button type="button" className="editor-zoom-sq" title={t("Girar 90° a la izquierda")} aria-label={t("Girar a la izquierda")} onClick={() => props.onRotate(-90)}>
          <GlyphIcon name="rotl" size={16} />
        </button>
        <button type="button" className="editor-zoom-sq" title={t("Girar 90° a la derecha")} aria-label={t("Girar a la derecha")} onClick={() => props.onRotate(90)}>
          <GlyphIcon name="rotr" size={16} />
        </button>
        <span className="editor-zoom-sep" aria-hidden />
        <button type="button" className="editor-zoom-sq" title={t("Deshacer (Ctrl+Z)")} aria-label={t("Deshacer")} disabled={!props.canUndo} onClick={props.onUndo}>
          <Undo2 size={14} aria-hidden />
        </button>
        <button type="button" className="editor-zoom-sq" title={t("Rehacer (Ctrl+Y)")} aria-label={t("Rehacer")} disabled={!props.canRedo} onClick={props.onRedo}>
          <Redo2 size={14} aria-hidden />
        </button>
        <span className="editor-zoom-sep" aria-hidden />
        <button type="button" className={`editor-zoom-sq ${props.fitted ? "on" : ""}`} title={t("Ajustar a la ventana (0)")} onClick={() => props.onZoom("fit")}>
          <GlyphIcon name="fitbox" size={14} />
        </button>
        <button type="button" className="editor-zoom-btn" title={t("Alejar (−)")} onClick={() => props.onZoomBy(1 / 1.2)}>
          −
        </button>
        <select
          className="editor-zoom-pct"
          title={t("Zoom (rueda del mouse sobre el video)")}
          value={props.fitted ? "fit" : String(props.zoomPct)}
          onChange={(e) => props.onZoom(e.target.value === "fit" ? "fit" : Number(e.target.value) / 100)}
        >
          <option value="fit">{props.fitPct}%</option>
          {ZOOMS.map((n) => (
            <option key={n} value={String(n)}>
              {n}%
            </option>
          ))}
          {!props.fitted && !ZOOMS.includes(props.zoomPct) && <option value={String(props.zoomPct)}>{props.zoomPct}%</option>}
        </select>
        <button type="button" className="editor-zoom-btn" title={t("Acercar (+)")} onClick={() => props.onZoomBy(1.2)}>
          +
        </button>
        <span className="editor-zoom-sep" aria-hidden />
        <button type="button" className={`editor-zoom-sq ${props.full ? "on" : ""}`} title={props.full ? t("Salir de pantalla completa (F o Esc)") : t("Pantalla completa (F)")} aria-label={t("Pantalla completa")} onClick={props.onFull}>
          {props.full ? <Minimize size={14} aria-hidden /> : <Maximize size={14} aria-hidden />}
        </button>
      </div>
    </div>
  );
}

/** Corchete de inicio «[» o de fin «]» de un trozo. */
/** Corchete con una flecha hacia adentro: inicio «[▸», fin «◂]». */
function MarkGlyph(props: { side: "start" | "end" }) {
  const start = props.side === "start";
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d={start ? "M6 2.5H3v13h3" : "M12 2.5h3v13h-3"} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d={start ? "M8 5.5 13 9l-5 3.5z" : "M10 5.5 5 9l5 3.5z"} fill="currentColor" />
    </svg>
  );
}

/** Línea de tiempo. Clic: mueve el cabezal. Presionar y arrastrar: crea un trozo de punta a punta.
 * Los bordes de un trozo se arrastran para ajustarlo. Ctrl+rueda amplía. */
function Timeline(props: {
  dur: number;
  time: number;
  segs: Seg[];
  sel: number | null;
  markIn: number | null;
  /** null mientras se arma la tira; "" si no se pudo. */
  strip: string | null;
  view: { from: number; to: number };
  setView: (v: { from: number; to: number }) => void;
  onSeek: (t: number) => void;
  onSelect: (id: number) => void;
  onEdge: (id: number, edge: "start" | "end", t: number) => void;
  onRange: (a: number, b: number) => void;
  suggest: VideoSuggestions | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<
    { kind: "press"; t0: number; x0: number } | { kind: "range"; t0: number } | { kind: "edge"; id: number; edge: "start" | "end" } | null
  >(null);
  const [range, setRange] = useState<{ a: number; b: number } | null>(null);
  const { dur, view } = props;
  const span = Math.max(1e-6, view.to - view.from);
  const pct = (t: number) => ((t / Math.max(dur, 1e-6) - view.from) / span) * 100;

  function timeAt(clientX: number) {
    const box = ref.current!.getBoundingClientRect();
    const f = view.from + ((clientX - box.left) / box.width) * span;
    return clamp(f, 0, 1) * dur;
  }

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const at = view.from + ((e.clientX - box.left) / box.width) * span;
      if (e.ctrlKey) {
        const next = clamp(span * (e.deltaY > 0 ? 1.25 : 0.8), 0.01, 1);
        let from = at - (at - view.from) * (next / span);
        from = clamp(from, 0, 1 - next);
        props.setView({ from, to: from + next });
      } else if (span < 1) {
        const shift = (e.deltaY + e.deltaX) / 1000 * span;
        const from = clamp(view.from + shift, 0, 1 - span);
        props.setView({ from, to: from + span });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  function end(clientX: number | null) {
    const d = drag.current;
    drag.current = null;
    setRange(null);
    if (d?.kind === "range" && clientX != null) props.onRange(d.t0, timeAt(clientX));
  }

  return (
    <div className="vtimeline">
      <div
        className="vtrack"
        ref={ref}
        title={t("Clic: ir a ese punto · Presionar y arrastrar: crear un trozo")}
        style={props.strip ? { backgroundImage: `url(${props.strip})`, backgroundSize: `${100 / span}% 100%`, backgroundPosition: `${span < 1 ? (view.from / (1 - span)) * 100 : 0}% 0` } : undefined}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const t0 = timeAt(e.clientX);
          drag.current = { kind: "press", t0, x0: e.clientX };
          props.onSeek(t0);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const t = timeAt(e.clientX);
          if (d.kind === "edge") {
            props.onEdge(d.id, d.edge, t);
            return;
          }
          if (d.kind === "press" && Math.abs(e.clientX - d.x0) > 5) drag.current = { kind: "range", t0: d.t0 };
          const cur = drag.current;
          if (cur?.kind === "range") setRange({ a: Math.min(cur.t0, t), b: Math.max(cur.t0, t) });
          props.onSeek(t);
        }}
        onPointerUp={(e) => end(e.clientX)}
        onPointerCancel={() => end(null)}
      >
        {props.strip === null && (
          <div className="vtrack-loading" role="status">
            <span className="vtrack-spin" aria-hidden />
            {t("Cargando cuadros…")}
          </div>
        )}
        {props.suggest?.silences.map(([a, b], i) => (
          <div key={`s${i}`} className="vsilence" style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%` }} />
        ))}
        {props.suggest?.scenes.map((t, i) => <div key={`c${i}`} className="vscene" style={{ left: `${pct(t)}%` }} />)}
        {props.segs.map((seg) => (
          <div
            key={seg.id}
            className={`vblock ${seg.id === props.sel ? "on" : ""}`}
            style={{ left: `${pct(seg.start)}%`, width: `${pct(seg.end) - pct(seg.start)}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              props.onSelect(seg.id);
            }}
          >
            {seg.speed && seg.speed !== 1 ? <span className="vblock-speed">{String(seg.speed).replace(".", ",")}×</span> : null}
            {(["start", "end"] as const).map((edge) => (
              <span
                key={edge}
                className={`vedge ${edge}`}
                title={edge === "start" ? t("Arrastra para mover el inicio") : t("Arrastra para mover el fin")}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  ref.current!.setPointerCapture(e.pointerId);
                  drag.current = { kind: "edge", id: seg.id, edge };
                  props.onSelect(seg.id);
                }}
              />
            ))}
          </div>
        ))}
        {range && <div className="vblock vnew" style={{ left: `${pct(range.a)}%`, width: `${pct(range.b) - pct(range.a)}%` }} />}
        {props.markIn != null && <div className="vmarkin" style={{ left: `${pct(props.markIn)}%`, width: `${Math.max(0, pct(props.time) - pct(props.markIn))}%` }} />}
        <div className="vhead" style={{ left: `${pct(props.time)}%` }} />
      </div>
      <div className="vzoom">
        <Film size={12} aria-hidden />
        <span>{t("Arrastra sobre la línea para crear un trozo")} · {span < 0.999 ? `${Math.round(100 / span)} % · ${t("Ctrl+rueda")}` : t("Ctrl+rueda para ampliar")}</span>
        {span < 0.999 && (
          <button type="button" className="editor-eyedrop" onClick={() => props.setView({ from: 0, to: 1 })}>
            {t("Ver todo")}
          </button>
        )}
      </div>
    </div>
  );
}

function ExportDialog(props: {
  entry: Entry;
  segs: Seg[];
  edit: VideoEdit;
  probe: VideoProbe | null;
  tools: VideoTools | null;
  frame: { w: number; h: number };
  /** Carpeta elegida con «Guardar como»; null = junto al original. */
  dir: string | null;
  onDir: (dir: string | null) => void;
  onClose: () => void;
  /** Oculto mientras guarda en segundo plano: sigue montado para no perder el avance. */
  hidden: boolean;
  onHide: () => void;
  onStatus: (status: ExportStatus) => void;
}) {
  const speedOf = (s: Seg) => segSpeed(s, props.edit.speed);
  const encode = needsEncode(props.edit) || props.segs.some((s) => speedOf(s) !== 1);
  const audioIn = !!props.probe?.hasAudio && !props.edit.mute;
  const [mode, setMode] = useState<VideoMode>(() => {
    const saved = localStorage.getItem("video.mode");
    return saved === "copy" || saved === "gif" || saved === "audio" ? saved : "x";
  });
  const [destId, setDestId] = useState(() => localStorage.getItem("video.dest") ?? "calidad");
  const [customMb, setCustomMb] = useState(() => Number(localStorage.getItem("video.mb")) || 10);
  const [join, setJoin] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ index: number; fraction: number } | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const [err, setErr] = useState("");
  const effective: VideoMode = (mode === "copy" && encode) || (mode === "audio" && !audioIn) ? "x" : mode;
  const dest = DESTINATIONS.find((d) => d.id === destId) ?? DESTINATIONS[0];
  const targetMb = dest.id === "peso" ? customMb : dest.targetMb;
  const n = props.segs.length;
  const joined = join && n > 1 && effective !== "gif";

  // Duración de cada archivo que sale (con unir, uno solo con la suma).
  const lengths = props.segs.map((s) => outDuration(s, speedOf(s)));
  const files = joined ? [lengths.reduce((a, b) => a + b, 0)] : lengths;
  const rates = targetMb ? files.map((sec) => targetVideoK(targetMb, sec, audioIn)) : [];
  const tooLong = rates.filter((k) => k == null).length;
  const minRate = rates.length && tooLong === 0 ? Math.min(...(rates as number[])) : null;
  const side = effective === "gif" ? 480 : minRate != null ? sideForRate(minRate, dest.maxSide ?? 1920) : dest.maxSide ?? Infinity;
  const out = outputSize(props.frame, side);
  const overLimit = dest.maxSeconds ? files.filter((sec) => sec > dest.maxSeconds!).length : 0;
  const passes = (effective === "x" && targetMb && props.tools?.h264 === "libx264" ? 2 : 1) + (effective === "x" && props.edit.stabilize > 0 ? 1 : 0);

  useEffect(() => {
    const off = listen<VideoProgress>("video-export-progress", (event) => {
      if (event.payload.path === props.entry.path) setProgress({ index: event.payload.index, fraction: event.payload.fraction });
    });
    return () => {
      void off.then((fn) => fn());
    };
  }, [props.entry.path]);

  async function run() {
    localStorage.setItem("video.mode", effective);
    localStorage.setItem("video.dest", dest.id);
    localStorage.setItem("video.mb", String(customMb));
    setRunning(true);
    setErr("");
    setDone(null);
    setProgress({ index: 0, fraction: 0 });
    try {
      const segments = props.segs.map((s) => ({ start: s.start, end: s.end, name: s.name || null, speed: effective === "copy" ? null : s.speed ?? null }));
      const edit = effective === "copy" ? { ...EDIT_ZERO, mute: props.edit.mute } : props.edit;
      const mp4 = effective === "x";
      const result = await videoExport(
        props.entry.path,
        segments,
        { mode: effective, join: joined, edit, maxSide: mp4 ? dest.maxSide ?? 16384 : null, targetMb: mp4 ? targetMb : null, crf: mp4 ? dest.crf : null },
        props.dir,
      );
      setDone(result);
    } catch (e) {
      setErr(String(e) === "cancelado" ? t("Guardado cancelado.") : String(e));
    } finally {
      setRunning(false);
    }
  }

  const overall = progress ? (progress.index + progress.fraction) / n : 0;
  const label = (sec: number) => fmtTime(sec, 0);
  const { onStatus } = props;
  useEffect(() => {
    onStatus({ running, fraction: overall, files: done?.length ?? 0, error: err });
  }, [running, overall, done, err, onStatus]);
  return (
    <div
      className="vmodal-back"
      style={props.hidden ? { display: "none" } : undefined}
      onPointerDown={(e) => e.target === e.currentTarget && (running ? props.onHide() : props.onClose())}
    >
      <div className="vmodal" role="dialog" aria-label={t("Guardar")}>
        <h3>{props.segs.length === 1 && props.segs[0].id === 0 ? t("Guardar el video") : `Guardar ${n} ${n === 1 ? "trozo" : "trozos"}`}</h3>
        <div className="vformats editor-seg">
          <button type="button" className={effective === "x" ? "on" : ""} disabled={running} onClick={() => setMode("x")}>
            {t("Video MP4")}
          </button>
          <button type="button" className={effective === "copy" ? "on" : ""} disabled={running || encode} title={encode ? t("Con efectos o velocidad hay que recodificar") : t("Sin recodificar")} onClick={() => setMode("copy")}>
            {t("Rápido")}
          </button>
          <button type="button" className={effective === "gif" ? "on" : ""} disabled={running} onClick={() => setMode("gif")}>
            GIF
          </button>
          <button type="button" className={effective === "audio" ? "on" : ""} disabled={running || !audioIn} title={audioIn ? t("Solo el sonido, en MP3") : t("No hay audio que guardar")} onClick={() => setMode("audio")}>
            {t("Solo audio")}
          </button>
        </div>
        {effective === "x" && (
          <>
            <p className="vmodal-label">{t("¿Para dónde?")}</p>
            <div className="editor-places vdests">
              {DESTINATIONS.map((d) => (
                <button key={d.id} type="button" className={d.id === dest.id ? "on" : ""} disabled={running} onClick={() => setDestId(d.id)}>
                  {d.label}
                </button>
              ))}
            </div>
            <p className="hint">
              {dest.hint}
              {dest.id === "peso" && (
                <>
                  {" "}
                  <input
                    className="vmb"
                    type="number"
                    min={1}
                    max={2000}
                    step={0.5}
                    value={customMb}
                    disabled={running}
                    onChange={(e) => setCustomMb(clamp(Number(e.target.value) || 1, 1, 2000))}
                  />{" "}
                  MB {joined ? t("en total") : t("cada uno")}
                </>
              )}
            </p>
            <p className="hint vsummary">
              {out.w} × {out.h}
              {targetMb && minRate != null ? ` · ≈ ${targetMb} MB ${joined || n === 1 ? "" : t("cada uno")} · ${minRate} kbit/s` : ""}
              {props.tools && props.tools.h264 !== "libx264" ? t(" · encoder de Windows (el peso es aproximado)") : ""}
              {passes > 1 ? " · " + t("{n} pasadas por trozo", { n: passes }) : ""}
            </p>
            {minRate != null && minRate < 400 && <p className="hint warn">{t("⚠ Con tan pocos bits se va a ver borroso: acorta, une menos trozos o sube el peso.")}</p>}
            {tooLong > 0 && (
              <p className="hint warn">
                ⚠{" "}
                {joined
                  ? t("El video unido ({len}) dura demasiado para {mb} MB. Acórtalo o elige otro destino.", { len: label(files[0]), mb: targetMb ?? "" })
                  : tn(tooLong, "Un trozo dura demasiado para {mb} MB. Acórtalo o elige otro destino.", "{n} trozos duran demasiado para {mb} MB. Acórtalo o elige otro destino.", { mb: targetMb ?? "" })}
              </p>
            )}
            {overLimit > 0 && (
              <p className="hint warn">
                ⚠{" "}
                {overLimit === 1
                  ? t(joined ? "El video unido dura más de {max}: {dest} no lo acepta." : "Un trozo dura más de {max}: {dest} no lo acepta.", { max: label(dest.maxSeconds!), dest: dest.label })
                  : t("{n} trozos duran más de {max}: {dest} no los acepta.", { n: overLimit, max: label(dest.maxSeconds!), dest: dest.label })}
              </p>
            )}
          </>
        )}
        {effective === "copy" && <p className="hint">{t("Sin perder calidad. Puede partir un poco antes del corte.")}</p>}
        {effective === "gif" && <p className="hint">{out.w} × {out.h}{t(", 15 fps, sin audio.")}</p>}
        {effective === "audio" && <p className="hint">{t("MP3 de buena calidad.")}</p>}
        <label className="editor-pin">
          <input type="checkbox" checked={joined} disabled={running || effective === "gif" || n < 2} onChange={(e) => setJoin(e.target.checked)} />
          {t("unir los trozos en un solo archivo")}
        </label>
        <div className="vdest">
          <span className="hint">
            {t("Destino:")}{" "}{props.dir ? <b title={props.dir}>{props.dir}</b> : t("junto al original")}{t(", como «")}{props.entry.name.replace(/\.[^.]+$/, "")} - {joined ? t("unidos") : props.segs[0]?.name || t("trozo 01")}…».
          </span>
          <button
            type="button"
            className="editor-eyedrop"
            disabled={running}
            onClick={() =>
              void open({ directory: true, multiple: false, title: t("Guardar los trozos en…") }).then((picked) => {
                if (typeof picked === "string") props.onDir(picked);
              })
            }
          >
            {t("Cambiar…")}
          </button>
          {props.dir && (
            <button type="button" className="editor-eyedrop" disabled={running} onClick={() => props.onDir(null)}>
              {t("Junto al original")}
            </button>
          )}
        </div>
        {running && progress && (
          <div className="vprogress">
            <div className="vbar">
              <span style={{ width: `${Math.round(overall * 100)}%` }} />
            </div>
            <small>
              {t("Trozo {i} de {n} · {pct} %", { i: Math.min(progress.index + 1, n), n, pct: Math.round(overall * 100) })}
            </small>
          </div>
        )}
        {err && <p className="hint warn">{err}</p>}
        {done && (
          <div className="vdone">
            <p className="hint">{tn(done.length, "Listo: {n} archivo.", "Listo: {n} archivos.")}</p>
            <ul>
              {done.map((file) => (
                <li key={file}>
                  <button type="button" className="editor-eyedrop" title={t("Mostrar en el Explorador")} onClick={() => void revealInExplorer(file)}>
                    {file.split(/[\\/]/).pop()}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="vmodal-actions">
          {running ? (
            <>
              <button type="button" className="btn-ghost" onClick={() => void videoCancel()}>
                {t("Detener")}
              </button>
              <button type="button" className="btn-send" title={t("Sigue guardando; el avance queda en la esquina")} onClick={props.onHide}>
                {t("Seguir editando")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" onClick={props.onClose}>
                {done ? t("Cerrar") : t("Cancelar")}
              </button>
              <button type="button" className="btn-send" disabled={!props.tools || n === 0 || (effective === "x" && tooLong > 0)} onClick={() => void run()}>
                <Upload size={15} aria-hidden />
                {done ? t("Guardar de nuevo") : t("Guardar")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
