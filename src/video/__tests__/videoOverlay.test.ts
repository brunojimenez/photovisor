import { describe, expect, it } from "vitest";
import { vignetteAlpha } from "../videoOverlay";

describe("vignetteAlpha", () => {
  it("deja el centro limpio y no hace nada en 0", () => {
    expect(vignetteAlpha(0, 0, 100)).toBe(0);
    expect(vignetteAlpha(0.25, 0, 100)).toBe(0);
    expect(vignetteAlpha(1, 1, 0)).toBe(0);
  });

  it("es suave en valores bajos y nunca tapa del todo", () => {
    expect(vignetteAlpha(1, 1, 15)).toBeLessThan(0.1);
    expect(vignetteAlpha(1, 1, 50)).toBeLessThan(0.35);
    expect(vignetteAlpha(1, 1, 100)).toBe(0.75);
    expect(vignetteAlpha(1, 1, -100)).toBe(0.75);
  });

  it("crece hacia la orilla y con el valor", () => {
    expect(vignetteAlpha(0.6, 0, 60)).toBeLessThan(vignetteAlpha(1, 0, 60));
    expect(vignetteAlpha(1, 0, 30)).toBeLessThan(vignetteAlpha(1, 0, 60));
  });
});
