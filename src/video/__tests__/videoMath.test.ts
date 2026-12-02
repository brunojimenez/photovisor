import { describe, expect, it } from "vitest";
import { ADJUST_ZERO } from "../../editor/editorAdjust";
import {
  EDIT_ZERO,
  addSeg,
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
  sideForRate,
  speechRanges,
  targetVideoK,
  zoneAmount,
  type Seg,
} from "../videoMath";

describe("tiempos", () => {
  it("formatea minutos y horas", () => {
    expect(fmtTime(0)).toBe("0:00.0");
    expect(fmtTime(62.54)).toBe("1:02.5");
    expect(fmtTime(3723.25, 2)).toBe("1:02:03.25");
    expect(fmtTime(-3)).toBe("0:00.0");
  });
});

describe("trozos", () => {
  it("agrega en cualquier orden y deja la lista ordenada", () => {
    let list: Seg[] = [];
    list = addSeg(list, 10, 5, 60, 1)!;
    list = addSeg(list, 1, 2, 60, 2)!;
    expect(list.map((s) => [s.id, s.start, s.end])).toEqual([
      [2, 1, 2],
      [1, 5, 10],
    ]);
    expect(addSeg(list, 3, 3.05, 60, 3)).toBeNull();
    expect(addSeg([], 50, 99, 60, 4)![0].end).toBe(60);
  });

  it("mueve un borde sin cruzar el otro", () => {
    const list: Seg[] = [{ id: 1, start: 5, end: 10, name: "" }];
    expect(moveEdge(list, 1, "start", 12, 60)[0].start).toBeCloseTo(9.9);
    expect(moveEdge(list, 1, "end", 2, 60)[0].end).toBeCloseTo(5.1);
    expect(moveEdge(list, 1, "end", 99, 60)[0].end).toBe(60);
  });

  it("la velocidad cambia la duración exportada", () => {
    expect(outDuration({ start: 10, end: 40 }, 2)).toBe(15);
  });
});

describe("mismas cuentas que video.rs", () => {
  it("rectángulos en píxeles pares", () => {
    expect(pxRect({ x: 0.25, y: 0, w: 0.5, h: 1 }, 1920, 1080)).toEqual({ x: 480, y: 0, w: 960, h: 1080 });
    expect(pxRect({ x: 0.333, y: 0.333, w: 0.333, h: 0.333 }, 1001, 999)).toEqual({ x: 332, y: 332, w: 334, h: 332 });
  });

  it("radio del difuminado y bloque del pixelado", () => {
    expect(zoneAmount("blur", 50, 1920, 1080)).toBeCloseTo(21.6);
    expect(zoneAmount("pixel", 100, 1920, 1080)).toBe(65);
    expect(zoneAmount("blur", 1, 100, 100)).toBe(1);
  });

  it("cuadro recortado y girado", () => {
    expect(framedSize({ crop: { x: 0.25, y: 0, w: 0.5, h: 1 }, rotate: 90 }, { width: 1920, height: 1080 })).toEqual({ w: 1080, h: 960 });
    expect(framedSize({ crop: null, rotate: 180 }, { width: 1920, height: 1080 })).toEqual({ w: 1920, h: 1080 });
  });

  it("tamaño final para X y GIF", () => {
    expect(outputSize({ w: 3840, h: 2160 }, 1920)).toEqual({ w: 1920, h: 1080 });
    expect(outputSize({ w: 1080, h: 1920 }, 480)).toEqual({ w: 270, h: 480 });
    expect(outputSize({ w: 640, h: 360 }, 1920)).toEqual({ w: 640, h: 360 });
  });

  it("solo quitar el audio no obliga a recodificar", () => {
    expect(needsEncode({ ...EDIT_ZERO, mute: true })).toBe(false);
    expect(needsEncode({ ...EDIT_ZERO, speed: 2 })).toBe(true);
    expect(needsEncode({ ...EDIT_ZERO, zones: [{ x: 0, y: 0, w: 0.1, h: 0.1, kind: "blur", strength: 10, shape: "rect", soft: 0 }] })).toBe(true);
  });
});

describe("LUT de color", () => {
  it("sin ajustes es la identidad", () => {
    const lut = makeLut({ ...ADJUST_ZERO }, 5);
    const text = cubeText(lut);
    const lines = text.trim().split("\n");
    expect(lines[1]).toBe("LUT_3D_SIZE 5");
    expect(lines).toHaveLength(2 + 125);
    expect(lines[2]).toBe("0.0000 0.0000 0.0000");
    expect(lines[3]).toBe("0.2510 0.0000 0.0000");
    expect(lines[2 + 5]).toBe("0.0000 0.2510 0.0000");
    expect(lines[lines.length - 1]).toBe("1.0000 1.0000 1.0000");
  });

  it("los ajustes de color cambian la LUT y los espaciales se ignoran", () => {
    const warm = makeLut({ ...ADJUST_ZERO, warmth: 60 }, 5);
    const mid = 4 * (2 + 2 * 5 + 2 * 25);
    expect(warm.data[mid]).toBeGreaterThan(warm.data[mid + 2]);
    const spatial = colorOnly({ ...ADJUST_ZERO, vignette: 80, sharp: 50, grain: 40, warmth: 10 });
    expect([spatial.vignette, spatial.sharp, spatial.grain, spatial.warmth]).toEqual([0, 0, 0, 10]);
  });
});

describe("funciones nuevas", () => {
  it("velocidad propia del trozo o la general", () => {
    expect(segSpeed({ speed: 0.5 }, 2)).toBe(0.5);
    expect(segSpeed({ speed: null }, 2)).toBe(2);
    expect(segSpeed({}, 1)).toBe(1);
  });

  it("efectos de audio, texto y estabilizar obligan a recodificar", () => {
    expect(needsEncode({ ...EDIT_ZERO, volume: 1.5 })).toBe(true);
    expect(needsEncode({ ...EDIT_ZERO, normalize: true })).toBe(true);
    expect(needsEncode({ ...EDIT_ZERO, stabilize: 30 })).toBe(true);
    expect(needsEncode({ ...EDIT_ZERO, texts: [{ png: "", start: 0, end: 1 }] })).toBe(true);
    expect(needsEncode(EDIT_ZERO)).toBe(false);
  });

  it("trozos por escena y sin silencios", () => {
    expect(scenesToRanges([4, 4.5, 9], 12)).toEqual([[0, 4], [4.5, 9], [9, 12]]);
    expect(speechRanges([[1.5, 2.75], [11, 12]], 12)).toEqual([[0, 1.5], [2.75, 11]]);
    expect(speechRanges([], 5)).toEqual([[0, 5]]);
    expect(speechRanges([[0, 0.4], [0.6, 5]], 5)).toEqual([]);
  });

  it("peso objetivo igual que en Rust", () => {
    const k = targetVideoK(15, 60, true)!;
    expect(k).toBeGreaterThanOrEqual(1850);
    expect(k).toBeLessThan(1900);
    expect(targetVideoK(1, 600, true)).toBeNull();
    expect(sideForRate(k, 1920)).toBe(1280);
    expect(sideForRate(400, 1920)).toBe(640);
    expect(sideForRate(5000, 1280)).toBe(1280);
  });
});