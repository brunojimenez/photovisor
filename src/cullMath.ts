import type { Entry } from "./api";

/** Modo Seleccionar: las decisiones se guardan con las etiquetas de color que ya existen. */
export const KEEP = "verde";
export const DROP = "rojo";
export const MAYBE = "amarillo";
const PICKS: string[] = [KEEP, DROP, MAYBE];

export const isDecided = (label: string | undefined) => !!label && PICKS.includes(label);

/** Primera posición desde `from` (incluida) sin decidir. `items.length` si ya no queda ninguna. */
export function nextUndecided(items: Entry[], labels: Record<string, string>, from: number) {
  for (let i = Math.max(0, from); i < items.length; i++) if (!isDecided(labels[items[i].path])) return i;
  return items.length;
}

export function tally(items: Entry[], labels: Record<string, string>) {
  let keep = 0;
  let drop = 0;
  let maybe = 0;
  for (const item of items) {
    const label = labels[item.path];
    if (label === KEEP) keep++;
    else if (label === DROP) drop++;
    else if (label === MAYBE) maybe++;
  }
  return { keep, drop, maybe, pending: items.length - keep - drop - maybe };
}

/** Grupo de duplicados de cada ruta (de `findSimilar`). */
export function groupIndex(groups: string[][]) {
  const map: Record<string, number> = {};
  groups.forEach((group, i) => group.forEach((path) => (map[path] = i)));
  return map;
}

/**
 * Ráfaga que parte en `index`: fotos seguidas, sin decidir, del mismo grupo de parecidas. Vacía si la foto
 * no tiene gemelas al lado. Hasta `max`; el resto de la ráfaga sale en la siguiente vuelta.
 */
export function burstAt(items: Entry[], index: number, groupOf: Record<string, number>, labels: Record<string, string>, max = 6) {
  const first = items[index];
  const group = first ? groupOf[first.path] : undefined;
  if (group === undefined || first.kind !== "image") return [];
  const out: Entry[] = [];
  for (let i = index; i < items.length && out.length < max; i++) {
    const item = items[i];
    if (item.kind !== "image" || groupOf[item.path] !== group || isDecided(labels[item.path])) break;
    out.push(item);
  }
  return out.length >= 2 ? out : [];
}
