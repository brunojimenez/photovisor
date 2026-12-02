/** Textos con tiempo: se dibujan en un PNG transparente del tamaño del cuadro (igual que la marca de agua). */

export type TextPos = "tl" | "tc" | "tr" | "ml" | "mc" | "mr" | "bl" | "bc" | "br";

export type VText = {
  id: number;
  text: string;
  /** Segundos del video original. */
  start: number;
  end: number;
  /** Alto de la letra en % del lado corto del cuadro. */
  size: number;
  pos: TextPos;
  color: string;
  /** Franja oscura detrás del texto. */
  box: boolean;
};

export const TEXT_POSITIONS: TextPos[] = ["tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"];

export function textVisible(t: Pick<VText, "start" | "end">, time: number) {
  return time >= t.start && time <= t.end;
}

/** Dibuja el texto en un cuadro de `w`×`h`. Margen del 5 %, contorno oscuro para que se lea sobre cualquier fondo. */
export function drawText(ctx: CanvasRenderingContext2D, w: number, h: number, t: VText) {
  const lines = t.text.split("\n").map((l) => l.trimEnd());
  if (lines.every((l) => !l)) return;
  const px = Math.max(8, (Math.min(w, h) * t.size) / 100);
  ctx.font = `700 ${px}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  const lineH = px * 1.2;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const blockW = Math.max(...widths);
  const blockH = lineH * lines.length;
  const margin = Math.min(w, h) * 0.05;
  const col = t.pos[1];
  const row = t.pos[0];
  const cx = col === "l" ? margin + blockW / 2 : col === "r" ? w - margin - blockW / 2 : w / 2;
  const top = row === "t" ? margin : row === "b" ? h - margin - blockH : (h - blockH) / 2;
  if (t.box) {
    const pad = px * 0.35;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    roundRect(ctx, cx - blockW / 2 - pad, top - pad * 0.6, blockW + pad * 2, blockH + pad * 1.2, pad * 0.6);
    ctx.fill();
  }
  ctx.textAlign = col === "l" ? "left" : col === "r" ? "right" : "center";
  const x = col === "l" ? cx - blockW / 2 : col === "r" ? cx + blockW / 2 : cx;
  ctx.lineJoin = "round";
  ctx.lineWidth = px * 0.14;
  ctx.strokeStyle = "rgba(0,0,0,0.85)";
  ctx.fillStyle = t.color;
  lines.forEach((line, i) => {
    const y = top + lineH * (i + 0.5);
    if (!t.box) ctx.strokeText(line, x, y);
    ctx.fillText(line, x, y);
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** PNG (data URL) del texto en un cuadro de `w`×`h`. */
export function textPng(t: VText, w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  drawText(ctx, w, h, t);
  return canvas.toDataURL("image/png");
}
