import { describe, expect, it } from "vitest";
import { en } from "../i18n/en";
import { pt } from "../i18n/pt";
import { setLang, t, tn } from "../i18n";

/** Todos los textos que el código pasa a `t(...)` o `tn(...)` como literal. */
function usedTexts() {
  // Vite junta el código fuente como texto (sin node:fs, que el tsconfig del front no trae).
  const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../__tests__/**", "!../**/__tests__/**", "!../i18n/**"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const str = String.raw`("(?:[^"\\]|\\.)*")`;
  const one = new RegExp(String.raw`\b(?:t|N_)\(\s*` + str, "g");
  const two = new RegExp(String.raw`\btn\([^,()]+(?:\([^()]*\))?[^,()]*,\s*` + str + String.raw`\s*,\s*` + str, "g");
  const out = new Map<string, string>();
  for (const [file, code] of Object.entries(sources)) {
    for (const match of code.matchAll(one)) out.set(JSON.parse(match[1]), file);
    for (const match of code.matchAll(two)) {
      out.set(JSON.parse(match[1]), file);
      out.set(JSON.parse(match[2]), file);
    }
  }
  return out;
}

describe("traducciones", () => {
  const used = usedTexts();

  it("encuentra los textos del código", () => expect(used.size).toBeGreaterThan(200));

  it.each([
    ["inglés", en],
    ["portugués", pt],
  ])("todo texto de la interfaz está en %s", (_, dict) => {
    const missing = [...used.keys()].filter((text) => !(text in dict));
    expect(missing).toEqual([]);
  });

  it.each([
    ["inglés", en],
    ["portugués", pt],
  ])("las variables {x} de %s calzan con el español", (_, dict) => {
    const vars = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const wrong = Object.entries(dict).filter(([es, tr]) => vars(es).join() !== vars(tr).join());
    expect(wrong).toEqual([]);
  });

  it("rellena variables y elige plural", () => {
    setLang("es");
    expect(t("Hola {nombre}", { nombre: "Ana" })).toBe("Hola Ana");
    expect(tn(1, "{n} foto", "{n} fotos")).toBe("1 foto");
    expect(tn(3, "{n} foto", "{n} fotos")).toBe("3 fotos");
  });

  it("el prefijo de contexto no se muestra y separa traducciones", () => {
    setLang("es");
    expect(t("editor|Cortar")).toBe("Cortar");
    setLang("en");
    expect(t("editor|Cortar")).not.toBe(t("Cortar"));
    setLang("es");
  });
});
