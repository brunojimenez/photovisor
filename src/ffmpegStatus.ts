/** Estado de FFmpeg para toda la app: se comprueba una vez al iniciar y se puede volver a comprobar desde Configuración. */
import { useSyncExternalStore } from "react";
import { type VideoTools, videoTools } from "./api";

export type FfmpegState =
  | { kind: "checking" }
  | { kind: "ok"; tools: VideoTools }
  | { kind: "missing"; error: string };

let state: FfmpegState = { kind: "checking" };
let pending: Promise<FfmpegState> | null = null;
const listeners = new Set<() => void>();

function emit(next: FfmpegState) {
  state = next;
  listeners.forEach((cb) => cb());
}

/** Pregunta al backend (que corre `ffmpeg -version`). Sin `force` reutiliza la respuesta anterior. */
export function checkFfmpeg(force = false): Promise<FfmpegState> {
  if (pending && !force) return pending;
  if (force) emit({ kind: "checking" });
  pending = videoTools()
    .then((tools): FfmpegState => ({ kind: "ok", tools }))
    .catch((e): FfmpegState => ({ kind: "missing", error: String(e) }))
    .then((next) => {
      emit(next);
      return next;
    });
  return pending;
}

export function useFfmpeg(): FfmpegState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

/** Enlace al código fuente de la versión exacta (la GPL obliga a ofrecerlo). Sin versión reconocible, la página de descargas. */
export function ffmpegSourceUrl(version: string) {
  const base = version.split("-")[0];
  return /^\d+(\.\d+)+$/.test(base) ? `https://ffmpeg.org/releases/ffmpeg-${base}.tar.xz` : "https://ffmpeg.org/download.html";
}
