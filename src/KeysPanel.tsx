import { useEffect } from "react";
import { N_, t } from "./i18n";

const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: N_("Navegar"),
    keys: [
      [N_("Flechas"), N_("Moverse entre archivos")],
      [N_("Mayús + flechas"), N_("Ampliar la selección")],
      ["Enter", N_("Abrir")],
      ["Alt + ↑", N_("Carpeta de arriba")],
      ["Alt + ← / →", N_("Atrás / adelante")],
      ["F5", N_("Refrescar la lista")],
    ],
  },
  {
    title: N_("Archivos"),
    keys: [
      ["Ctrl + A", N_("Seleccionar todo")],
      ["Ctrl + C / X / V", N_("Copiar, cortar, pegar")],
      ["F2", N_("Cambiar nombre")],
      [N_("Supr"), N_("A la papelera")],
      [N_("Mayús + Supr"), N_("Borrar sin papelera")],
      [N_("Ctrl + Mayús + N"), N_("Nueva carpeta")],
    ],
  },
  {
    title: N_("Fotos"),
    keys: [
      ["E", N_("Editar foto o video")],
      ["C", N_("Comparar 2 a 4 fotos elegidas")],
      ["S", N_("Seleccionar las mejores (→ me quedo, ← descarto, ↑ dudosa)")],
      ["1 – 5", N_("Estrellas (0 las quita)")],
      ["6 – 9", N_("Etiqueta de color")],
      ["Ctrl + ← / →", N_("Girar")],
      ["Ctrl + ↑", N_("Voltear vertical")],
      [N_("Ctrl + Mayús + ←"), N_("Voltear horizontal")],
    ],
  },
  {
    title: N_("Visor"),
    keys: [
      ["← / →", N_("Anterior / siguiente")],
      ["↑ / ↓", N_("Acercar / alejar")],
      [N_("Espacio"), N_("Presentación")],
      ["Esc", N_("Volver a la lista")],
    ],
  },
];

/** Panel con los atajos de teclado del explorador y el visor. Se abre con «?». */
export function KeysPanel(props: { onClose: () => void }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "?") {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [props]);
  return (
    <div className="scrim" onPointerDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div className="dialog keys-panel" role="dialog" aria-modal="true" aria-label={t("Atajos de teclado")}>
        <h3>{t("Atajos de teclado")}</h3>
        <div className="keys-grid">
          {GROUPS.map((group) => (
            <section key={group.title}>
              <h4>{t(group.title)}</h4>
              <dl>
                {group.keys.map(([k, what]) => (
                  <div key={k}>
                    <dt>
                      <kbd>{t(k)}</kbd>
                    </dt>
                    <dd>{t(what)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="keys-foot">{t("El editor de video tiene los suyos: botón «?» sobre el video.")}</p>
      </div>
    </div>
  );
}
