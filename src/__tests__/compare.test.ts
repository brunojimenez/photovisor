import { describe, expect, it } from "vitest";
import { zoomAround } from "../Compare";

describe("zoomAround", () => {
  it("deja quieto el punto bajo el cursor", () => {
    const at = { x: 100, y: -40 };
    const r = zoomAround(1, { x: 0, y: 0 }, at, 2);
    expect(r.zoom).toBe(2);
    // En pantalla un punto p de la imagen está en pan + p·zoom. El que estaba bajo el cursor (p = at) sigue ahí.
    expect(r.pan.x + at.x * 2).toBeCloseTo(at.x);
    expect(r.pan.y + at.y * 2).toBeCloseTo(at.y);
    expect(r.pan).toEqual({ x: -100, y: 40 });
  });

  it("al volver a 1 queda centrada y no pasa de 8×", () => {
    expect(zoomAround(1.1, { x: 30, y: 30 }, { x: 0, y: 0 }, 0.5)).toEqual({ zoom: 1, pan: { x: 0, y: 0 } });
    expect(zoomAround(6, { x: 0, y: 0 }, { x: 0, y: 0 }, 2).zoom).toBe(8);
  });
});
