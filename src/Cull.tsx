import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, CircleHelp, FolderInput, Eye, Filter, Trash2, Undo2, X } from "lucide-react";
import { findSimilar, mediaUrl, type Entry } from "./api";
import { burstAt, DROP, groupIndex, KEEP, MAYBE, nextUndecided, tally } from "./cullMath";
import { N_, t, tn } from "./i18n";

type Pick = typeof KEEP | typeof DROP | typeof MAYBE;
/** Una decisión, con las etiquetas que tenían antes para poder deshacerla. */
type Step = { index: number; prev: Record<string, string> };

const FLY_MS = 200;
const SWIPE_PX = 110;

/**
 * Modo Seleccionar: una foto a la vez, → me quedo, ← descarto, ↑ dudosa. Nada se borra mientras se elige:
 * las decisiones son etiquetas de color (verde, rojo, amarillo) y al final se decide qué hacer con ellas.
 */
export function Cull(props: {
  items: Entry[];
  labels: Record<string, string>;
  folder: string;
  dupMaxDist: number;
  onLabel: (paths: string[], label: string) => Promise<void>;
  onTrash: (paths: string[]) => Promise<void>;
  onShowKept: () => void;
  /** `pick`: elegir la carpeta con el selector de Windows; si no, «elegidas». */
  onMoveKept: (paths: string[], pick: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const { items } = props;
  // Copia local: las decisiones se ven al instante aunque el catálogo tarde.
  const [labels, setLabels] = useState<Record<string, string>>(() => ({ ...props.labels }));
  const [index, setIndex] = useState(() => nextUndecided(items, props.labels, 0));
  const [history, setHistory] = useState<Step[]>([]);
  const [fly, setFly] = useState<Pick | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [groupOf, setGroupOf] = useState<Record<string, number>>({});
  const [oneByOne, setOneByOne] = useState(false);
  const [busy, setBusy] = useState(false);
  // Repaso: recorrer con ← → lo ya decidido (lista fija al entrar, para que cambiar una marca no la saque).
  const [review, setReview] = useState<{ list: number[]; pos: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Ráfagas: la misma detección de duplicados, en segundo plano. Si falla, se sigue una por una.
  useEffect(() => {
    let alive = true;
    findSimilar(props.folder, props.dupMaxDist)
      .then((groups) => alive && setGroupOf(groupIndex(groups)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [props.folder, props.dupMaxDist]);

  const current = items[index];
  const burst = useMemo(() => (oneByOne ? [] : burstAt(items, index, groupOf, labels)), [items, index, groupOf, labels, oneByOne]);
  const counts = tally(items, labels);
  const done = index >= items.length;

  // Precarga de las dos siguientes fotos sin decidir.
  const preload = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const keep: string[] = [];
    let i = index;
    while (keep.length < 2) {
      i = nextUndecided(items, labels, i + 1);
      if (i >= items.length) break;
      if (items[i].kind === "image") keep.push(mediaUrl(items[i].path, items[i].modifiedMs));
    }
    const cache = preload.current;
    for (const [src, img] of cache) if (!keep.includes(src)) {
      img.src = "";
      cache.delete(src);
    }
    for (const src of keep) {
      if (cache.has(src)) continue;
      const img = new Image();
      img.src = src;
      img.decode().catch(() => undefined);
      cache.set(src, img);
    }
  }, [index, items, labels]);

  async function decide(paths: string[], pickOf: (path: string) => Pick, anim: Pick) {
    if (busy || fly) return;
    const prev: Record<string, string> = {};
    for (const path of paths) prev[path] = labels[path] ?? "";
    const next = { ...labels };
    for (const path of paths) next[path] = pickOf(path);
    setFly(anim);
    setDrag(null);
    window.setTimeout(() => {
      setLabels(next);
      setHistory((h) => [...h, { index, prev }]);
      setIndex(nextUndecided(items, next, index + 1));
      setFly(null);
      setOneByOne(false);
    }, FLY_MS);
    // Se guarda agrupado por etiqueta: una llamada por color.
    const byPick: Record<string, string[]> = {};
    for (const path of paths) (byPick[pickOf(path)] ??= []).push(path);
    for (const [label, list] of Object.entries(byPick)) await props.onLabel(list, label);
  }

  const pickOne = (pick: Pick) => current && void decide([current.path], () => pick, pick);
  const pickBest = (best: Entry) =>
    void decide(burst.map((e) => e.path), (path) => (path === best.path ? KEEP : DROP), KEEP);

  async function undo() {
    const step = history[history.length - 1];
    if (!step || fly) return;
    setHistory((h) => h.slice(0, -1));
    setLabels((l) => ({ ...l, ...step.prev }));
    setIndex(step.index);
    const byLabel: Record<string, string[]> = {};
    for (const [path, label] of Object.entries(step.prev)) (byLabel[label] ??= []).push(path);
    for (const [label, list] of Object.entries(byLabel)) await props.onLabel(list, label);
  }

  const pathsOf = (label: string) => items.filter((e) => labels[e.path] === label).map((e) => e.path);

  /** Repasa con las flechas las fotos con esas marcas, en el orden de la carpeta. */
  function startReview(which: string[]) {
    const list = items.flatMap((e, i) => (which.includes(labels[e.path]) ? [i] : []));
    if (list.length > 0) setReview({ list, pos: 0 });
  }

  /** Cambia la marca de la foto del repaso. No avanza: se ve el cambio y se sigue con las flechas. */
  async function remark(entry: Entry, label: Pick) {
    if (labels[entry.path] === label) return;
    setLabels((l) => ({ ...l, [entry.path]: label }));
    await props.onLabel([entry.path], label);
  }

  async function run(job: () => Promise<void>) {
    setBusy(true);
    try {
      await job();
    } finally {
      setBusy(false);
    }
  }

  const keyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyRef.current = (event) => {
    const ctrl = event.ctrlKey || event.metaKey;
    if (review) {
      const entry = items[review.list[review.pos]];
      const last = review.list.length - 1;
      if (event.key === "Escape") setReview(null);
      else if (ctrl || event.altKey) return;
      else if (event.key === "ArrowRight") setReview({ ...review, pos: Math.min(last, review.pos + 1) });
      else if (event.key === "ArrowLeft") setReview({ ...review, pos: Math.max(0, review.pos - 1) });
      else if (event.key === "Home") setReview({ ...review, pos: 0 });
      else if (event.key === "End") setReview({ ...review, pos: last });
      else if (event.key.toLowerCase() === "v") void remark(entry, KEEP);
      else if (event.key.toLowerCase() === "r") void remark(entry, DROP);
      else if (event.key.toLowerCase() === "a") void remark(entry, MAYBE);
      else if (event.key === " " && entry.kind === "video") {
        const video = videoRef.current;
        if (video) void (video.paused ? video.play() : video.pause());
      } else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") props.onClose();
    else if ((ctrl && event.key.toLowerCase() === "z") || event.key === "Backspace") void undo();
    else if (ctrl || event.altKey) return;
    else if (done) return;
    else if (burst.length > 0 && /^[1-9]$/.test(event.key) && Number(event.key) <= burst.length) pickBest(burst[Number(event.key) - 1]);
    else if (burst.length > 0 && event.key.toLowerCase() === "u") setOneByOne(true);
    else if (burst.length > 0) return;
    else if (event.key === "ArrowRight") pickOne(KEEP);
    else if (event.key === "ArrowLeft") pickOne(DROP);
    else if (event.key === "ArrowUp") pickOne(MAYBE);
    else if (event.key === " " && current?.kind === "video") {
      const video = videoRef.current;
      if (video) void (video.paused ? video.play() : video.pause());
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyRef.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const position = Math.min(index + 1, items.length);
  const tint = drag ? (drag.y < -60 && Math.abs(drag.y) > Math.abs(drag.x) ? MAYBE : drag.x > 30 ? KEEP : drag.x < -30 ? DROP : null) : null;

  return (
    <div className="cull" role="dialog" aria-modal="true" aria-label={t("Seleccionar fotos")}>
      <div className="cull-bar">
        <strong>{t("Seleccionar")}</strong>
        <span className="cull-count">
          {done ? items.length : position} / {items.length} · <b className="k">{t("{n} me quedo", { n: counts.keep })}</b> · <b className="d">{t("{n} descarto", { n: counts.drop })}</b>
          {counts.maybe > 0 && <> · <b className="m">{t("{n} dudosas", { n: counts.maybe })}</b></>}
        </span>
        <span className="cull-spacer" />
        <button className="icon-btn" title={t("Volver a la anterior · Ctrl+Z")} aria-label={t("Deshacer")} disabled={history.length === 0} onClick={() => void undo()}>
          <Undo2 size={16} strokeWidth={1.75} />
        </button>
        <button className="icon-btn" title={t("Salir · Esc (lo elegido queda guardado)")} aria-label={t("Salir")} onClick={props.onClose}>
          <X size={16} strokeWidth={1.75} />
        </button>
      </div>

      {review ? (
        <ReviewPane
          entry={items[review.list[review.pos]]}
          label={labels[items[review.list[review.pos]].path] ?? ""}
          pos={review.pos}
          total={review.list.length}
          videoRef={videoRef}
          onMove={(pos) => setReview({ ...review, pos: Math.max(0, Math.min(review.list.length - 1, pos)) })}
          onMark={(label) => void remark(items[review.list[review.pos]], label)}
          onBack={() => setReview(null)}
        />
      ) : done ? (
        <div className="cull-end">
          <h2>{t("Listo, revisaste las {n}", { n: items.length })}</h2>
          <p>
            <b className="k">{t("{n} me quedo", { n: counts.keep })}</b> · <b className="d">{t("{n} descarto", { n: counts.drop })}</b> · <b className="m">{t("{n} dudosas", { n: counts.maybe })}</b>
          </p>
          <div className="cull-end-groups">
            <section className="cull-end-group d">
              <h3><Trash2 size={16} /> {t("Descartadas · {n}", { n: counts.drop })}</h3>
              {counts.drop > 0 ? (
                <button className="danger" disabled={busy} onClick={() => void run(() => props.onTrash(pathsOf(DROP)))}>
                  <Trash2 size={16} /> {tn(counts.drop, "Enviar la descartada a la papelera", "Enviar las {n} a la papelera")}
                </button>
              ) : (
                <p className="cull-note">{t("No descartaste ninguna.")}</p>
              )}
            </section>
            <section className="cull-end-group k">
              <h3><Check size={16} /> {t("Me quedo · {n}", { n: counts.keep })}</h3>
              {counts.keep > 0 ? (
                <div className="cull-end-acts">
                  <button className="text-btn" onClick={props.onClose} title={t("Quedan en esta carpeta, marcadas en verde")}>
                    <Check size={16} /> {t("Dejarlas aquí")}
                  </button>
                  <button className="text-btn" disabled={busy} onClick={() => void run(() => props.onMoveKept(pathsOf(KEEP), true))}>
                    <FolderInput size={16} /> {t("Mover a una carpeta…")}
                  </button>
                  <button className="text-btn" disabled={busy} onClick={() => void run(() => props.onMoveKept(pathsOf(KEEP), false))}>
                    <FolderInput size={16} /> {t("Mover a «elegidas»")}
                  </button>
                  <button className="text-btn" onClick={props.onShowKept}>
                    <Filter size={16} /> {t("Ver solo estas")}
                  </button>
                </div>
              ) : (
                <p className="cull-note">{t("No marcaste ninguna para quedarte.")}</p>
              )}
            </section>
            <section className="cull-end-group r">
              <h3><Eye size={16} /> {t("Repasar con las flechas")}</h3>
              <div className="cull-end-acts">
                <button className="text-btn" onClick={() => startReview([KEEP, DROP, MAYBE])}>
                  <Eye size={16} /> {t("Todas ({n})", { n: counts.keep + counts.drop + counts.maybe })}
                </button>
                {counts.keep > 0 && (
                  <button className="text-btn" onClick={() => startReview([KEEP])}>
                    <Check size={16} /> {t("Las que me quedo")}
                  </button>
                )}
                {counts.drop > 0 && (
                  <button className="text-btn" onClick={() => startReview([DROP])}>
                    <X size={16} /> {t("Las descartadas")}
                  </button>
                )}
                {counts.maybe > 0 && (
                  <button className="text-btn" onClick={() => startReview([MAYBE])}>
                    <CircleHelp size={16} /> {t("Las dudosas")}
                  </button>
                )}
              </div>
            </section>
          </div>
          <p className="cull-note">{t("En el repaso, ← → avanzan y V R A cambian la marca. Las marcas son las etiquetas verde, rojo y amarillo de la grilla.")}</p>
        </div>
      ) : burst.length > 0 ? (
        <div className="cull-burst">
          <p className="cull-hint">
            {t("Ráfaga de {n} parecidas: elige la mejor (clic o 1–{n}); las demás quedan como descartadas. U para verlas una por una.", { n: burst.length })}
          </p>
          <div className={`cull-grid n${Math.min(burst.length, 6)}`}>
            {burst.map((entry, i) => (
              <button key={entry.path} onClick={() => pickBest(entry)} title={`${entry.name} · ${i + 1}`}>
                <img src={mediaUrl(entry.path, entry.modifiedMs)} alt={entry.name} draggable={false} />
                <span className="cull-num">{i + 1}</span>
                <span className="cull-name">{entry.name}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        current && (
          <div className="cull-stage">
            <div
              key={current.path}
              className={`cull-card${fly ? ` fly-${fly}` : ""}${tint ? ` tint-${tint}` : ""}`}
              style={drag && !fly ? { transform: `translate(${drag.x}px, ${drag.y}px) rotate(${drag.x / 30}deg)`, transition: "none" } : undefined}
              onPointerDown={(event) => {
                if (current.kind === "video" && (event.target as HTMLElement).tagName === "VIDEO") return;
                start.current = { x: event.clientX, y: event.clientY };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (start.current) setDrag({ x: event.clientX - start.current.x, y: event.clientY - start.current.y });
              }}
              onPointerUp={() => {
                const d = drag;
                start.current = null;
                if (!d) return;
                if (d.y < -SWIPE_PX && Math.abs(d.y) > Math.abs(d.x)) pickOne(MAYBE);
                else if (d.x > SWIPE_PX) pickOne(KEEP);
                else if (d.x < -SWIPE_PX) pickOne(DROP);
                else setDrag(null);
              }}
            >
              {current.kind === "video" ? (
                <video ref={videoRef} src={mediaUrl(current.path, current.modifiedMs)} controls preload="metadata" />
              ) : (
                <img src={mediaUrl(current.path, current.modifiedMs)} alt={current.name} draggable={false} />
              )}
              <span className="cull-stamp">{tint === KEEP || fly === KEEP ? t("Me quedo") : tint === DROP || fly === DROP ? t("Descarto") : tint === MAYBE || fly === MAYBE ? t("Dudosa") : ""}</span>
            </div>
            <p className="cull-name-line">{current.name}{current.kind === "video" && t(" · Espacio para reproducir")}</p>
          </div>
        )
      )}

      {!review && !done && burst.length === 0 && (
        <div className="cull-acts">
          <button className="cull-drop" title={t("Descarto · ←")} onClick={() => pickOne(DROP)}>
            <X size={22} /> <span>{t("Descarto")}</span> <kbd>←</kbd>
          </button>
          <button className="cull-maybe" title={t("Dudosa, la veo después · ↑")} onClick={() => pickOne(MAYBE)}>
            <CircleHelp size={20} /> <span>{t("Dudosa")}</span> <kbd>↑</kbd>
          </button>
          <button className="cull-keep" title={t("Me quedo · →")} onClick={() => pickOne(KEEP)}>
            <Check size={22} /> <span>{t("Me quedo")}</span> <kbd>→</kbd>
          </button>
        </div>
      )}
    </div>
  );
}

const MARK_TEXT: Record<string, string> = { [KEEP]: N_("Me quedo"), [DROP]: N_("Descarto"), [MAYBE]: N_("Dudosa") };

/** Repaso: una foto a la vez con su marca; ← → para moverse, los botones (o V R A) para cambiarla. */
function ReviewPane(props: {
  entry: Entry;
  label: string;
  pos: number;
  total: number;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onMove: (pos: number) => void;
  onMark: (label: Pick) => void;
  onBack: () => void;
}) {
  const { entry, label } = props;
  const mark = (pick: Pick, cls: string, icon: React.ReactNode, key: string) => (
    <button className={`${cls}${label === pick ? " on" : ""}`} aria-pressed={label === pick} title={`${t(MARK_TEXT[pick])} · ${key}`} onClick={() => props.onMark(pick)}>
      {icon} <span>{t(MARK_TEXT[pick])}</span> <kbd>{key}</kbd>
    </button>
  );
  return (
    <>
      <div className="cull-stage cull-review">
        <button className="cull-nav prev" disabled={props.pos === 0} aria-label={t("Anterior · ←")} title={t("Anterior · ←")} onClick={() => props.onMove(props.pos - 1)}>
          <ChevronLeft size={28} />
        </button>
        <div key={entry.path} className={`cull-card review${MARK_TEXT[label] ? ` mark-${label}` : ""}`}>
          {entry.kind === "video" ? (
            <video ref={props.videoRef} src={mediaUrl(entry.path, entry.modifiedMs)} controls preload="metadata" />
          ) : (
            <img src={mediaUrl(entry.path, entry.modifiedMs)} alt={entry.name} draggable={false} />
          )}
          {MARK_TEXT[label] && <span className="cull-badge">{t(MARK_TEXT[label])}</span>}
        </div>
        <button className="cull-nav next" disabled={props.pos === props.total - 1} aria-label={t("Siguiente · →")} title={t("Siguiente · →")} onClick={() => props.onMove(props.pos + 1)}>
          <ChevronRight size={28} />
        </button>
        <p className="cull-name-line">
          {t("Repaso {i} / {n}", { i: props.pos + 1, n: props.total })} · {entry.name} ·{" "}
          <button className="text-btn" onClick={props.onBack}>{t("Volver al resumen (Esc)")}</button>
        </p>
      </div>
      <div className="cull-acts">
        {mark(DROP, "cull-drop", <X size={22} />, "R")}
        {mark(MAYBE, "cull-maybe", <CircleHelp size={20} />, "A")}
        {mark(KEEP, "cull-keep", <Check size={22} />, "V")}
      </div>
    </>
  );
}
