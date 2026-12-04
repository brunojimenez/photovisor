import { useSyncExternalStore } from "react";
import { en } from "./en";
import { pt } from "./pt";

/**
 * Traducciones al estilo gettext: el texto en español es la clave. `t("Editar")` devuelve «Edit» en inglés y
 * el mismo texto en español. Así el código se sigue leyendo en español y no hay que inventar nombres de claves.
 *
 * - Variables: `t("Mover las {n} a «elegidas»", { n: 3 })`.
 * - Contexto: si un mismo texto en español se traduce distinto según dónde va, se antepone `contexto|`
 *   (`t("editor|Cortar")`). En español se muestra sin el prefijo.
 * - Plurales: `tn(n, "{n} foto", "{n} fotos")`; las dos formas van en los diccionarios.
 * - Un test (`i18n.test.ts`) revisa que todo `t(...)`/`tn(...)` del código esté traducido en inglés y portugués.
 */
export type Lang = "es" | "en" | "pt";
export type LangPref = Lang | "auto";

const DICTS: Record<Exclude<Lang, "es">, Record<string, string>> = { en, pt };
const LOCALES: Record<Lang, string> = { es: "es-CL", en: "en-US", pt: "pt-BR" };

/** Idioma de Windows (WebView2 lo expone en `navigator.languages`). Si no lo tenemos, inglés. */
export function systemLang(): Lang {
  const all = typeof navigator === "undefined" ? [] : [...(navigator.languages ?? []), navigator.language];
  for (const tag of all) {
    const base = (tag ?? "").slice(0, 2).toLowerCase();
    if (base === "es" || base === "en" || base === "pt") return base;
  }
  return "en";
}

let current: Lang = systemLang();
const listeners = new Set<() => void>();

export function getLang() {
  return current;
}

export function setLang(pref: LangPref) {
  const next = pref === "auto" ? systemLang() : pref;
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (next === current) return;
  current = next;
  listeners.forEach((listener) => listener());
}

/** Para Intl: fechas, números y comparaciones de texto. */
export function locale() {
  return LOCALES[current];
}

function fill(text: string, vars?: Record<string, string | number>) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

/** Saca el prefijo de contexto (`editor|`) de una clave. */
const bare = (text: string) => text.replace(/^[a-z]+\|/, "");

export function t(text: string, vars?: Record<string, string | number>) {
  const out = current === "es" ? bare(text) : (DICTS[current][text] ?? bare(text));
  return fill(out, vars);
}

/** Singular o plural según `n`; `{n}` queda disponible en los dos textos. */
export function tn(n: number, one: string, other: string, vars?: Record<string, string | number>) {
  return t(n === 1 ? one : other, { n, ...vars });
}

/** Re-renderiza el componente cuando cambia el idioma. */
export function useLang() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** Marca un texto para traducir sin traducirlo todavía (tablas fijas); se traduce al mostrarlo con `t(texto)`. */
export const N_ = (text: string) => text;
