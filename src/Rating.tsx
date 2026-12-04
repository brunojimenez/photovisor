import type { Meta } from "./api";
import { N_, t, tn } from "./i18n";

export const LABELS = [
  { id: "rojo", name: N_("Rojo"), color: "#e5484d", key: "6" },
  { id: "amarillo", name: N_("Amarillo"), color: "#f2d13a", key: "7" },
  { id: "verde", name: N_("Verde"), color: "#4fbf67", key: "8" },
  { id: "azul", name: N_("Azul"), color: "#4a7cf0", key: "9" },
] as const;

export function labelColor(id: string) {
  return LABELS.find((label) => label.id === id)?.color;
}

function StarGlyph(props: { on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 1.8 9.9 5.9l4.4.5-3.3 3 .9 4.4L8 11.6l-3.9 2.2.9-4.4-3.3-3 4.4-.5z"
        fill={props.on ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Estrellas (1-5) y etiqueta de color. Pulsar la estrella actual, o la etiqueta actual, la quita. */
export function RatingBar(props: { meta?: Meta; onRate: (rating: number) => void; onLabel: (label: string) => void }) {
  const rating = props.meta?.rating ?? 0;
  const label = props.meta?.label ?? "";
  return (
    <div className="rating-bar" role="group" aria-label={t("Valoración y etiqueta")}>
      <div className="stars">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className={n <= rating ? "on" : ""}
            title={tn(n, "{n} estrella (tecla {n}). 0 las quita", "{n} estrellas (tecla {n}). 0 las quita")}
            aria-label={tn(n, "{n} estrella", "{n} estrellas")}
            onClick={() => props.onRate(n === rating ? 0 : n)}
          >
            <StarGlyph on={n <= rating} />
          </button>
        ))}
      </div>
      <div className="labels">
        {LABELS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={label === item.id ? "on" : ""}
            style={{ background: item.color }}
            title={t("{label} (tecla {key})", { label: t(item.name), key: item.key })}
            aria-label={t(item.name)}
            onClick={() => props.onLabel(label === item.id ? "" : item.id)}
          />
        ))}
      </div>
    </div>
  );
}

/** Marca pequeña sobre la miniatura: etiqueta y estrellas. */
export function Badge(props: { meta?: Meta }) {
  const rating = props.meta?.rating ?? 0;
  const color = labelColor(props.meta?.label ?? "");
  if (!rating && !color) return null;
  return (
    <span className="badge" aria-hidden="true">
      {color && <i style={{ background: color }} />}
      {rating > 0 && <span>{"★".repeat(rating)}</span>}
    </span>
  );
}
