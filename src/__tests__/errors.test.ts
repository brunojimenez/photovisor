import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "../i18n";
import { tErr } from "../i18n/errors";

describe("tErr", () => {
  afterEach(() => setLang("es"));

  it("en español deja el mensaje igual", () => {
    setLang("es");
    expect(tErr("no es una carpeta")).toBe("no es una carpeta");
  });

  it("traduce un mensaje conocido entero", () => {
    setLang("en");
    expect(tErr("no es una carpeta")).toBe("it's not a folder");
  });

  it("traduce prefijo y resto por separado", () => {
    setLang("en");
    expect(tErr("trozo 3: este video no tiene audio")).toBe("clip 3: this video has no audio");
    expect(tErr("FFmpeg falló: Invalid data found")).toBe("FFmpeg failed: Invalid data found");
    expect(tErr("foto.jpg: no tiene nombre")).toBe("foto.jpg: it has no name");
  });

  it("deja el detalle del sistema entre paréntesis", () => {
    setLang("pt");
    expect(tErr("no se pudo mover la carpeta (Acceso denegado)")).toBe("não foi possível mover a pasta (Acceso denegado)");
  });

  it("no traduce «cancelado» ni lo que no conoce", () => {
    setLang("en");
    expect(tErr("cancelado")).toBe("cancelado");
    expect(tErr("El sistema no puede encontrar el archivo")).toBe("El sistema no puede encontrar el archivo");
  });
});
