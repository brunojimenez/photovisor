/** Leyenda rápida para toda la app: reemplaza el `title` nativo de Windows (que tarda ~1 s y se ve gris)
 * por una etiqueta propia que aparece a los 250 ms. No hay que tocar los componentes: mientras el mouse está encima
 * se le quita el `title` al elemento (para que no salga el nativo) y se le devuelve al salir. */

const DELAY = 250;
const GAP = 8;

let tip: HTMLDivElement | null = null;
let target: HTMLElement | null = null;
let saved = "";
let timer = 0;

function ensureTip() {
  if (tip) return tip;
  tip = document.createElement("div");
  tip.className = "qtip";
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  return tip;
}

function place(el: HTMLElement, text: string) {
  const box = ensureTip();
  box.textContent = text;
  box.style.left = "0px";
  box.style.top = "0px";
  box.classList.add("on");
  const r = el.getBoundingClientRect();
  const t = box.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Abajo del elemento; si no cabe, arriba.
  let top = r.bottom + GAP;
  if (top + t.height > vh - 4) top = r.top - GAP - t.height;
  let left = r.left + r.width / 2 - t.width / 2;
  left = Math.max(4, Math.min(vw - t.width - 4, left));
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(Math.max(4, top))}px`;
}

function release() {
  window.clearTimeout(timer);
  if (target && saved && !target.hasAttribute("title")) target.setAttribute("title", saved);
  target = null;
  saved = "";
  tip?.classList.remove("on");
}

function onOver(event: PointerEvent) {
  if (event.pointerType === "touch") return;
  const el = (event.target as Element | null)?.closest<HTMLElement>("[title]");
  if (el === target) return;
  release();
  if (!el) return;
  const text = el.getAttribute("title")?.trim();
  if (!text) return;
  target = el;
  saved = text;
  el.removeAttribute("title");
  timer = window.setTimeout(() => {
    if (target === el && el.isConnected) place(el, text);
  }, DELAY);
}

function onOut(event: PointerEvent) {
  if (!target) return;
  const to = event.relatedTarget as Node | null;
  if (to && target.contains(to)) return;
  release();
}

export function installQuickTip() {
  document.addEventListener("pointerover", onOver, true);
  document.addEventListener("pointerout", onOut, true);
  // Al hacer clic, escribir o desplazarse, la leyenda estorba: se va.
  for (const type of ["pointerdown", "keydown", "wheel"] as const) {
    document.addEventListener(type, () => tip?.classList.remove("on"), true);
  }
  window.addEventListener("blur", release);
}
