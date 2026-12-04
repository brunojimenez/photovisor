import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { updateCheck, updateInstall, updatesSupported } from "./api";
import { t } from "./i18n";

/** «Buscar actualizaciones» en Acerca de. No aparece en la build de Microsoft Store, que se actualiza desde la Store. */
export function UpdateButton(props: { onMessage: (message: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void updatesSupported().then(setSupported).catch(() => setSupported(false));
  }, []);
  if (!supported) return null;

  async function run() {
    setBusy(true);
    try {
      const update = await updateCheck();
      if (!update) {
        props.onMessage(t("Ya tienes la última versión."));
        return;
      }
      const yes = await ask(
        [t("Hay una versión nueva: {v}.", { v: update.version }), update.notes, t("PhotoVisor se cerrará para instalarla.")].filter(Boolean).join("\n\n"),
        { title: t("Actualizar PhotoVisor"), okLabel: t("Instalar"), cancelLabel: t("Ahora no") },
      );
      if (yes) await updateInstall();
    } catch (error) {
      props.onMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" className="text-btn" disabled={busy} onClick={() => void run()}>
      {busy ? t("Buscando…") : t("Buscar actualizaciones")}
    </button>
  );
}
