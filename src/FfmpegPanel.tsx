import { useEffect, useState } from "react";
import { openFfmpegSource, openLicenses } from "./api";
import { checkFfmpeg, ffmpegSourceUrl, useFfmpeg } from "./ffmpegStatus";
import { t } from "./i18n";

/** Estado de FFmpeg en Configuración → Acerca de: versión, ruta, licencia y el enlace a su código fuente. */
export function FfmpegCard(props: { onError: (message: string) => void }) {
  const ff = useFfmpeg();
  return (
    <div className="about-ffmpeg">
      <div className="about-ffmpeg-head">
        <strong>FFmpeg</strong>
        <span className={`ff-dot ${ff.kind}`} aria-hidden />
        <span>{ff.kind === "ok" ? t("Funcionando") : ff.kind === "checking" ? t("Comprobando…") : t("No disponible")}</span>
        <span className="about-spacer" />
        <button type="button" className="text-btn" disabled={ff.kind === "checking"} onClick={() => void checkFfmpeg(true)}>
          {t("Volver a comprobar")}
        </button>
      </div>
      {ff.kind === "ok" && (
        <dl className="about-ffmpeg-facts">
          <dt>{t("Versión")}</dt>
          <dd>{ff.tools.version}</dd>
          <dt>{t("Ubicación")}</dt>
          <dd title={ff.tools.ffmpeg}>
            {ff.tools.bundled ? t("Incluido con PhotoVisor") : t("Del sistema")} · <span className="about-path">{ff.tools.ffmpeg}</span>
          </dd>
          <dt>{t("Licencia")}</dt>
          <dd>
            {ff.tools.gpl ? "GPL" : "LGPL"}
            {!ff.tools.vidstab && ` · ${t("sin estabilización (vid.stab)")}`}
          </dd>
        </dl>
      )}
      {ff.kind === "missing" && <p className="hint">{t("Sin FFmpeg no se puede guardar video, estabilizar ni recortar. Ver fotos y reproducir videos sigue funcionando.")}</p>}
      <div className="about-acts">
        {ff.kind === "ok" && (
          <button
            type="button"
            className="text-btn"
            title={ffmpegSourceUrl(ff.tools.version)}
            onClick={() => void openFfmpegSource(ffmpegSourceUrl(ff.tools.version)).catch((e) => props.onError(String(e)))}
          >
            {t("Código fuente de FFmpeg")}
          </button>
        )}
        <button type="button" className="text-btn" onClick={() => void openLicenses().catch((e) => props.onError(String(e)))}>
          {t("Ver licencias")}
        </button>
      </div>
    </div>
  );
}

/** Aviso al iniciar si FFmpeg falta o no responde. Sale una vez por sesión; «Volver a comprobar» lo cierra si se arregló. */
export function FfmpegMissingDialog() {
  const ff = useFfmpeg();
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    void checkFfmpeg();
  }, []);
  if (dismissed || ff.kind !== "missing") return null;
  return (
    <div className="scrim">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="ff-missing-title">
        <h3 id="ff-missing-title">{t("Falta FFmpeg")}</h3>
        <p>{t("PhotoVisor usa FFmpeg para guardar video, estabilizar, recortar y sacar las miniaturas de video. Ver fotos y reproducir videos sigue funcionando.")}</p>
        <p>{t("Para repararlo, reinstala PhotoVisor. También puedes instalar FFmpeg aparte:")}</p>
        <p>
          <code>winget install Gyan.FFmpeg.Essentials</code>
        </p>
        <p className="hint">{t("Detalle: {error}", { error: ff.error })}</p>
        <div className="dialog-actions">
          <button type="button" className="text-btn" onClick={() => setDismissed(true)}>
            {t("Seguir sin FFmpeg")}
          </button>
          <button type="button" className="text-btn primary" onClick={() => void checkFfmpeg(true)}>
            {t("Volver a comprobar")}
          </button>
        </div>
      </div>
    </div>
  );
}
