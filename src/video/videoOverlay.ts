/** Opacidad de la viñeta en un punto, con `nx`/`ny` de −1 a 1 desde el centro y `amount` de −100 a 100.
 * Más suave que la del editor de fotos: el centro queda limpio hasta un 30 % del radio, la curva crece casi lineal
 * con el slider y al máximo la esquina queda en 75 % (nunca negro o blanco puro). */
export function vignetteAlpha(nx: number, ny: number, amount: number) {
  const punch = Math.min(1, Math.abs(amount) / 100);
  if (!punch) return 0;
  const t = Math.max(0, Math.min(1, (Math.sqrt(nx * nx + ny * ny) - 0.3) / 1.0));
  const edge = t * t * (3 - 2 * t);
  return Math.min(0.75, (punch * 0.55 + punch * punch * 0.2) * edge);
}

/** Viñeta como capa transparente: oscurecer `c·(1−k)` es poner negro con opacidad k encima,
 * y aclarar `c + (255−c)·k` es poner blanco con opacidad k. */
export function drawVignette(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number) {
  if (!amount || w < 1 || h < 1) return;
  const shade = amount > 0 ? 0 : 255;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const img = ctx.createImageData(w, h);
  const data = img.data;
  for (let y = 0, p = 0; y < h; y++) {
    const ny = (y - cy) / (cy || 1);
    for (let x = 0; x < w; x++, p += 4) {
      const k = vignetteAlpha((x - cx) / (cx || 1), ny, amount);
      data[p] = shade;
      data[p + 1] = shade;
      data[p + 2] = shade;
      data[p + 3] = Math.round(k * 255);
    }
  }
  // putImageData pisa lo que haya: se dibuja en un lienzo aparte y se compone encima.
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  layer.getContext("2d")?.putImageData(img, 0, 0);
  ctx.drawImage(layer, 0, 0);
}
