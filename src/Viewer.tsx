import { useEffect, useRef, useState } from "react";
import { mediaUrl, type Entry, type FileInfo, type Meta } from "./api";
import { formatSize } from "./format";
import { t } from "./i18n";
import { RatingBar } from "./Rating";
import { LookBar, LookPreview, rememberLook } from "./LookBar";
import type { Preset } from "./editor/editorPresets";
import { ChevronGlyph, CullGlyph, FitGlyph, KindBadge, RatioGlyph, StudioGlyph } from "./icons";
import { ArrowLeft, Film, Pause, Play, RotateCcw, RotateCw, SlidersHorizontal, Trash2 } from "lucide-react";

type Props = {
  file: Entry;
  files: Entry[];
  filmstrip: boolean;
  zoom: number;
  pan: { x: number; y: number };
  edge: number;
  thumbSrc: (entry: Entry) => string | undefined;
  thumbRev: number;
  onClose: () => void;
  onToggleFilmstrip: () => void;
  /** Entra al modo Seleccionar (me quedo / descarto). */
  onCull: () => void;
  /** El editor está encima: al volver se repite la luz neón del botón Editar. */
  covered?: boolean;
  onEdit: () => void;
  onDelete: () => void;
  busy: boolean;
  /** Solo si el estudio está en el PC. */
  onStudio?: () => void;
  canEdit: boolean;
  meta?: Meta;
  info?: FileInfo | null;
  onRotate: (op: "left" | "right") => void;
  /** Guarda la foto con el look: copia o reemplazo. Solo se llama cuando el usuario lo confirma. */
  onApplyLook: (preset: Preset, amount: number, mode: "copy" | "replace") => Promise<void>;
  onRate: (rating: number) => void;
  onLabel: (label: string) => void;
  playing: boolean;
  onTogglePlay: () => void;
  onFocus: (path: string) => void;
  onZoom: (zoom: number) => void;
  onPan: (pan: { x: number; y: number }) => void;
  requestThumb: (entry: Entry, edge: number) => void;
};

export function Viewer(props: Props) {
  const stage = useRef<HTMLDivElement>(null);
  // Editar y Volver se marcan al abrir el visor y al volver del editor: cuenta las vueltas para repetir la luz neón.
  const [returns, setReturns] = useState(0);
  const wasCovered = useRef(!!props.covered);
  useEffect(() => {
    if (wasCovered.current && !props.covered) setReturns((n) => n + 1);
    wasCovered.current = !!props.covered;
  }, [props.covered]);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [fit, setFit] = useState<"fit" | "ratio" | "native">("fit");
  const url = mediaUrl(props.file.path, props.file.modifiedMs);
  const [look, setLook] = useState<Preset | null>(null);
  const [lookAmount, setLookAmount] = useState(100);
  const [lookReady, setLookReady] = useState(false);
  const [lookBusy, setLookBusy] = useState(false);
  useEffect(() => {
    setLook(null);
    setLookReady(false);
  }, [props.file.path, props.file.modifiedMs]);
  const index = props.files.findIndex((entry) => entry.path === props.file.path);
  const previous = index > 0 ? props.files[index - 1] : null;
  const following = index >= 0 && index < props.files.length - 1 ? props.files[index + 1] : null;

  // Precarga: la siguiente foto y después la anterior quedan decodificadas en memoria, así al avanzar
  // se ven al tiro. Solo fotos (un video pesa mucho para tenerlo cargado sin verlo). Lo que deja de ser
  // vecino se suelta, así nunca hay más de dos fotos extra en memoria.
  const preloaded = useRef(new Map<string, HTMLImageElement>());
  const nextUrl = following?.kind === "image" ? mediaUrl(following.path, following.modifiedMs) : "";
  const prevUrl = previous?.kind === "image" ? mediaUrl(previous.path, previous.modifiedMs) : "";
  useEffect(() => {
    const keep = [nextUrl, prevUrl].filter(Boolean);
    const cache = preloaded.current;
    for (const [src, img] of cache) {
      if (!keep.includes(src)) {
        img.src = "";
        cache.delete(src);
      }
    }
    for (const src of keep) {
      if (cache.has(src)) continue;
      const img = new Image();
      img.decoding = "async";
      img.src = src;
      img.decode().catch(() => undefined);
      cache.set(src, img);
    }
  }, [nextUrl, prevUrl]);
  useEffect(() => {
    const cache = preloaded.current;
    return () => {
      cache.forEach((img) => (img.src = ""));
      cache.clear();
    };
  }, []);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY > 0 ? 0.9 : 1.1;
      props.onZoom(props.zoom * factor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [props]);

  return (
    <div className="viewer">
      <div className="viewer-bar">
        <button key={`volver-${returns}`} className="icon-btn neon-ring" title={t("Volver (Esc)")} aria-label={t("Volver")} onClick={props.onClose}>
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <strong>{props.file.name}</strong>
        <span className="viewer-meta">
          {[props.info?.width && props.info.height ? `${props.info.width} × ${props.info.height}` : "", formatSize(props.info?.size ?? props.file.size)]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <RatingBar meta={props.meta} onRate={props.onRate} onLabel={props.onLabel} />
        <div className="seg" role="group" aria-label={t("Ajuste")}>
          <button
            className={fit === "fit" ? "on" : ""}
            title={t("Ajustar")}
            aria-label={t("Ajustar")}
            onClick={() => {
              setFit("fit");
              props.onZoom(1);
              props.onPan({ x: 0, y: 0 });
            }}
          >
            <FitGlyph />
          </button>
          <button className={fit === "ratio" ? "on" : ""} title={t("Mantener relación")} aria-label={t("Mantener relación")} onClick={() => setFit("ratio")}>
            <RatioGlyph />
          </button>
          <button className={fit === "native" ? "on" : ""} title={t("Tamaño normal")} aria-label={t("Tamaño normal")} onClick={() => setFit("native")}>
            <NativeGlyph />
          </button>
        </div>
        {props.file.kind !== "video" && (
          <div className="seg" role="group" aria-label={t("Girar")}>
            <button title={t("Girar a la izquierda")} aria-label={t("Girar a la izquierda")} disabled={props.busy} onClick={() => props.onRotate("left")}>
              <RotateCcw size={16} strokeWidth={1.75} aria-hidden />
            </button>
            <button title={t("Girar a la derecha")} aria-label={t("Girar a la derecha")} disabled={props.busy} onClick={() => props.onRotate("right")}>
              <RotateCw size={16} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        )}
        <span key={props.covered ? "tapado" : "visible"} className="neon-frame viewer-frame">
        <button
          className="main-act primary"
          onClick={props.onEdit}
          disabled={!props.canEdit}
          title={props.file.kind === "video" ? t("Editar video: trozos y efectos (E)") : t("Editar (E)")}
        >
          <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden />
          <span>{t("Editar")}</span>
        </button>
        </span>
        <button className="icon-btn del" title={t("Eliminar")} aria-label={t("Eliminar")} disabled={props.busy} onClick={props.onDelete}>
          <Trash2 size={16} strokeWidth={1.75} aria-hidden />
        </button>
        {props.onStudio && (
          <button className="icon-btn" title={t("Abrir en el Studio (IA: prompts, motores, quitar fondo, ampliar…)")} aria-label={t("Abrir en el Studio")} onClick={props.onStudio}>
            <StudioGlyph />
          </button>
        )}
        <button className="icon-btn" title={t("Seleccionar las mejores: → me quedo, ← descarto · S")} aria-label={t("Seleccionar las mejores")} onClick={props.onCull}>
          <CullGlyph />
        </button>
        <button
          className={props.playing ? "icon-btn on" : "icon-btn"}
          title={props.playing ? t("Detener presentación") : t("Presentación")}
          aria-label={props.playing ? t("Detener presentación") : t("Presentación")}
          onClick={props.onTogglePlay}
        >
          {props.playing ? <Pause size={16} strokeWidth={1.75} aria-hidden /> : <Play size={16} strokeWidth={1.75} aria-hidden />}
        </button>
        <button
          className={props.filmstrip ? "icon-btn on" : "icon-btn"}
          title={props.filmstrip ? t("Ocultar tira") : t("Mostrar tira")}
          aria-label={props.filmstrip ? t("Ocultar tira") : t("Mostrar tira")}
          onClick={props.onToggleFilmstrip}
        >
          <Film size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className="stage-wrap">
      <div
        className={`stage ${fit}`}
        ref={stage}
        onPointerDown={(event) => {
          if (fit !== "fit" || props.zoom <= 1 || props.file.kind === "video") return;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            panX: props.pan.x,
            panY: props.pan.y,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          props.onPan({
            x: start.panX + event.clientX - start.x,
            y: start.panY + event.clientY - start.y,
          });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onDoubleClick={() => {
          // El doble clic en el video lo usa el propio reproductor (pantalla completa).
          if (props.file.kind === "video") return;
          props.onClose();
        }}
      >
        {props.file.kind === "video" ? (
          <video key={url} src={url} controls autoPlay />
        ) : (
          <img
            key={url}
            src={url}
            alt={props.file.name}
            draggable={false}
            style={fit === "fit" ? { transform: `translate(${props.pan.x}px, ${props.pan.y}px) scale(${props.zoom})` } : undefined}
          />
        )}
        {look && props.file.kind === "image" && (
          <LookPreview
            url={url}
            preset={look}
            amount={lookAmount}
            onReady={setLookReady}
            style={fit === "fit" ? { transform: `translate(${props.pan.x}px, ${props.pan.y}px) scale(${props.zoom})` } : undefined}
          />
        )}
      </div>
        {props.canEdit && props.file.kind === "image" && (
          <LookBar
            active={look}
            amount={lookAmount}
            ready={lookReady}
            busy={lookBusy || props.busy}
            onPick={(preset) => {
              setLook(preset);
              setLookReady(false);
              if (preset) {
                rememberLook(preset.id);
                setLookAmount(100);
              }
            }}
            onAmount={setLookAmount}
            onSave={(mode) => {
              if (!look) return;
              setLookBusy(true);
              props.onApplyLook(look, lookAmount, mode).finally(() => setLookBusy(false));
            }}
          />
        )}
        <button
          className="nav-arrow left"
          title={t("Anterior")}
          aria-label={t("Anterior")}
          disabled={!previous}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => previous && props.onFocus(previous.path)}
        >
          <ChevronGlyph dir="left" />
        </button>
        <button
          className="nav-arrow right"
          title={t("Siguiente")}
          aria-label={t("Siguiente")}
          disabled={!following}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => following && props.onFocus(following.path)}
        >
          <ChevronGlyph dir="right" />
        </button>
      </div>
      {props.filmstrip && (
        <div className="film">
          {props.files.map((entry) => (
            <FilmItem
              key={entry.path}
              entry={entry}
              selected={entry.path === props.file.path}
              edge={props.edge}
              src={props.thumbSrc(entry)}
              onFocus={props.onFocus}
              requestThumb={props.requestThumb}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function NativeGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <text x="8" y="11" textAnchor="middle" fontSize="7.5" fill="currentColor" fontFamily="Segoe UI, sans-serif">1:1</text>
    </svg>
  );
}

function FilmItem(props: {
  entry: Entry;
  edge: number;
  selected: boolean;
  src: string | undefined;
  onFocus: (path: string) => void;
  requestThumb: (entry: Entry, edge: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.entry.kind !== "image" && props.entry.kind !== "video") return;
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver((items) => {
      if (items.some((item) => item.isIntersecting)) props.requestThumb(props.entry, props.edge);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [props.entry.path, props.entry.modifiedMs, props.edge]);

  return (
    <button
      ref={ref}
      className={props.selected ? "selected" : ""}
      onClick={() => props.onFocus(props.entry.path)}
    >
      {props.src ? <img src={props.src} alt="" /> : <div className="thumb">{props.entry.kind === "video" ? "video" : ""}</div>}
      {props.entry.kind === "video" && <KindBadge kind="video" />}
    </button>
  );
}
