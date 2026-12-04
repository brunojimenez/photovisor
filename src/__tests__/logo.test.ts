import { describe, expect, it } from "vitest";
import { logoFileName, logoText } from "../editor/logoMark";

describe("logo de texto", () => {
  it("pone el prefijo elegido sin duplicar el que escribió el usuario", () => {
    expect(logoText({ prefix: "@", text: "bruno" })).toBe("@bruno");
    expect(logoText({ prefix: "@", text: "@bruno" })).toBe("@bruno");
    expect(logoText({ prefix: "u/", text: "u/bruno " })).toBe("u/bruno");
    expect(logoText({ prefix: "u/", text: "@bruno" })).toBe("u/bruno");
  });

  it("libre deja el texto tal cual y vacío no dibuja nada", () => {
    expect(logoText({ prefix: "", text: " © Bruno " })).toBe("© Bruno");
    expect(logoText({ prefix: "@", text: "  @ " })).toBe("");
  });

  it("sugiere un nombre de archivo limpio", () => {
    expect(logoFileName({ prefix: "@", text: "@José Pérez" })).toBe("logo-Jose-Perez.png");
    expect(logoFileName({ prefix: "@", text: "" })).toBe("logo.png");
  });
});
