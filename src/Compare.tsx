import { useEffect, useRef, useState } from "react";
import { mediaUrl, type Entry } from "./api";
import { formatSize } from "./format";
import { t, tn } from "./i18n";
import { CheckGlyph, CloseGlyph, FitGlyph, TrashGlyph } from "./icons";

export const COMPARE_MAX = 4;
const ZOOM_MAX = 8;

/** Zoom con la rueda alrededor del cursor: el punto bajo el mouse queda quieto. `at` es relativo al centro del panel. */
export function zoomAround(zoom: number, pan: { x: number; y: number }, at: { x: number; y: number }, factor: number) {
  const next = Math.min(ZOOM_MAX, Math.max(1, zoom * factor));
  if (next === 1) return { zoom: 1, pan: { x: 0, y: 0 } };
  const k = next / zoom;
  return { zoom: next, pan: { x: at.x - (at.x - pan.x) * k, y: at.y - (at.y - pan.y) * k } };
}

/**
 * Hasta 4 fotos lado a lado con zoom y desplazamiento sincronizados: lo que haces en una se repite en todas.
 * Sirve para elegir la mejor de una ráfaga: «Quedarme con esta» marca las demás y el botón de arriba las manda a la papelera.
 */
export function Compare(props: { files: Entry[]; onClose: () => void; onTrash: (paths: string[]) => Promise<void> }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [discard, setDiscard] = useState<string[]>([]);
  const [dims, setDims] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const n = props.files.length;

  const toggle = (path: string) =>
    setDiscard((list) => (list.includes(path) ? list.filter((p) => p !== path) : [...list, path]));
  const keepOnly = (path: string) => setDiscard(props.files.map((f) => f.path).filter((p) => p !== path));
  const fit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  async function trash() {
    if (discard.length === 0 || busy) return;
    setBusy(true);
    try {
      await props.onTrash(discard);
      setDiscard([]);
    } finally {
      setBusy(false);
    }
  }

  // Esc cierra, 1-4 marca o desmarca esa foto, 0 vuelve a ajustar, Supr manda las marcadas a la papelera.
  const keyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyRef.current = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") props.onClose();
    else if (event.key === "0") fit();
    else if (event.key === "Delete") void trash();
    else if (/^[1-4]$/.test(event.key) && Number(event.key) <= n) toggle(props.files[Number(event.key) - 1].path);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyRef.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  function centerOf(el: HTMLElement, event: { clientX: number; clientY: number }) {
    const box = el.getBoundingClientRect();
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 };
  }

  return (
    <div className="compare" role="dialog" aria-modal="true" aria-label={t("Comparar fotos")}>
      <div className="compare-bar">
        <strong>{t("Comparar {n} fotos", { n })}</strong>
        <span className="compare-zoom">{Math.round(zoom * 100)} %</span>
        <button className="icon-btn" title={t("Ajustar a la ventana · 0")} aria-label={t("Ajustar")} disabled={zoom === 1} onClick={fit}>
          <FitGlyph />
        </button>
        <span className="compare-hint">{t("Rueda para acercar, arrastra para mover. Las {n} se mueven juntas.", { n })}</span>
        <span className="compare-spacer" />
        {discard.length > 0 && (
          <button className="danger" disabled={busy} title={t("Las marcadas van a la papelera · Supr")} onClick={() => void trash()}>
            <TrashGlyph /> {tn(discard.length, "Enviar {n} a la papelera", "Enviar {n} a la papelera")}
          </button>
        )}
        <button className="icon-btn" title={t("Cerrar · Esc")} aria-label={t("Cerrar")} onClick={props.onClose}>
          <CloseGlyph />
        </button>
      </div>
      <div className={`compare-panes n${n}`}>
        {props.files.map((entry, i) => {
          const out = discard.includes(entry.path);
          return (
            <figure key={entry.path} className={out ? "out" : ""}>
              <div
                className={`compare-stage${zoom > 1 ? " zoomed" : ""}`}
                onWheel={(event) => {
                  const next = zoomAround(zoom, pan, centerOf(event.currentTarget, event), event.deltaY < 0 ? 1.2 : 1 / 1.2);
                  setZoom(next.zoom);
                  setPan(next.pan);
                }}
                onDoubleClick={(event) => {
                  if (zoom > 1) return fit();
                  const next = zoomAround(1, { x: 0, y: 0 }, centerOf(event.currentTarget, event), 3);
                  setZoom(next.zoom);
                  setPan(next.pan);
                }}
                onPointerDown={(event) => {
                  if (zoom <= 1) return;
                  drag.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const start = drag.current;
                  if (start) setPan({ x: start.panX + event.clientX - start.x, y: start.panY + event.clientY - start.y });
                }}
                onPointerUp={() => (drag.current = null)}
              >
                <img
                  src={mediaUrl(entry.path, entry.modifiedMs)}
                  alt={entry.name}
                  draggable={false}
                  style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                  onLoad={(event) => {
                    const img = event.currentTarget;
                    setDims((d) => ({ ...d, [entry.path]: `${img.naturalWidth}×${img.naturalHeight}` }));
                  }}
                />
                <span className="compare-num">{i + 1}</span>
              </div>
              <figcaption>
                <span className="compare-name" title={entry.name}>{entry.name}</span>
                <small>{[dims[entry.path], formatSize(entry.size)].filter(Boolean).join(" · ")}</small>
                <button className="compare-keep" title={t("Marca las demás para la papelera")} onClick={() => keepOnly(entry.path)}>
                  <CheckGlyph /> {t("Quedarme con esta")}
                </button>
                <button className={`compare-out${out ? " on" : ""}`} title={`${out ? t("Desmarcar") : t("Marcar para la papelera")} · ${i + 1}`} aria-pressed={out} onClick={() => toggle(entry.path)}>
                  <TrashGlyph />
                </button>
              </figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
