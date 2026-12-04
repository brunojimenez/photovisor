import { getLang, t } from "./index";

const CLIP = /^trozo (\d+)$/;
const DETAIL = /^(.*) \(([^()]*)\)$/;

/**
 * Lleva al idioma de la interfaz un error que viene de Rust (allá se escriben en español).
 * - Mensaje conocido entero: se traduce tal cual.
 * - `prefijo: resto` (p. ej. «FFmpeg falló: …», «foto.jpg: no tiene nombre»): se traduce cada parte por separado.
 * - `mensaje (detalle)`: se traduce el mensaje y el detalle del sistema queda igual.
 * Lo que no esté en el diccionario (errores del sistema operativo, nombres de archivo) se deja como llegó.
 * «cancelado» nunca se traduce: el front lo compara para saber que el usuario canceló.
 */
export function tErr(message: string): string {
  if (getLang() === "es" || message === "cancelado") return message;
  const whole = t(message);
  if (whole !== message) return whole;
  const cut = message.indexOf(": ");
  if (cut > 0) {
    const head = message.slice(0, cut);
    const clip = CLIP.exec(head);
    return `${clip ? t("trozo {n}", { n: clip[1] }) : t(head)}: ${tErr(message.slice(cut + 2))}`;
  }
  const detail = DETAIL.exec(message);
  if (detail && t(detail[1]) !== detail[1]) return `${t(detail[1])} (${detail[2]})`;
  return message;
}
