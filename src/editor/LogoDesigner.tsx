import { save } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { savePng } from "../api";
import { t } from "../i18n";
import { installedFonts, onFluentReady, wmFont } from "./editorMark";
import { Card, OptRow } from "./EditorUi";
import { LOGO_DEFAULT, type LogoBg, type LogoPrefix, type LogoSpec, logoFileName, renderLogo } from "./logoMark";
import { lucideNode } from "./lucideStickers";
import { FLUENT_CHR, IconBrowser, LookPicker, StickSwatches } from "./StickerUi";

const KEY = "photovisor.logo";

/** El último logo queda guardado: el usuario se escribe una vez. */
function loadLogo(): LogoSpec {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...LOGO_DEFAULT, ...(JSON.parse(raw) as Partial<LogoSpec>) };
  } catch {
    // un valor dañado vuelve al logo por defecto
  }
  return LOGO_DEFAULT;
}

type Backdrop = "checker" | "light" | "dark";

/**
 * Diseñador de logo de texto (@usuario, u/usuario) sobre un lienzo sin fondo.
 * «Guardar como PNG» lo deja en disco para otras fotos; «Usar como marca de agua» lo pasa a la marca en modo imagen.
 */
export function LogoDesigner(props: { onClose: () => void; onUse: (file: File) => void }) {
  const [spec, setSpec] = useState<LogoSpec>(loadLogo);
  const [tick, setTick] = useState(0);
  const [backdrop, setBackdrop] = useState<Backdrop>("checker");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<LogoSpec>) => {
    setSpec((s) => ({ ...s, ...patch }));
    setNote(null);
  };

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(spec));
  }, [spec]);
  // los emojis a color llegan después: se vuelve a dibujar cuando cargan
  useEffect(() => onFluentReady(() => setTick((n) => n + 1)), []);
  useEffect(() => textRef.current?.focus(), []);

  const logo = useMemo(() => renderLogo(spec), [spec, tick]);
  const preview = useMemo(() => logo?.toDataURL("image/png") ?? "", [logo]);

  // Esc cierra solo el diseñador, no el editor que está detrás
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  function pickIcon(ch: string) {
    if (ch.startsWith("fe:") || lucideNode(ch)) {
      set({ icon: spec.icon === ch ? "" : ch });
      return;
    }
    const add = FLUENT_CHR.get(ch) ?? ch;
    set({ text: (spec.text + add).slice(0, 40) });
  }

  async function saveFile() {
    if (!logo || busy) return;
    const path = await save({ defaultPath: logoFileName(spec), filters: [{ name: "PNG", extensions: ["png"] }] });
    if (!path) return;
    setBusy(true);
    try {
      const where = await savePng(path, logo.toDataURL("image/png").split(",")[1]);
      setNote({ text: t("Guardado en {path}", { path: where }) });
    } catch (e) {
      setNote({ text: String(e), err: true });
    } finally {
      setBusy(false);
    }
  }

  function use() {
    if (!logo) return;
    logo.toBlob((blob) => {
      if (!blob) return;
      props.onUse(new File([blob], logoFileName(spec), { type: "image/png" }));
      props.onClose();
    }, "image/png");
  }

  const prefixes: [LogoPrefix, string][] = [
    ["@", "@" + t("usuario")],
    ["u/", "u/" + t("usuario")],
    ["", t("Libre")],
  ];
  const backgrounds: [LogoBg, string][] = [
    ["none", t("Ninguno")],
    ["pill", t("Píldora")],
    ["tag", t("logo|Etiqueta")],
  ];

  return (
    <div className="scrim" onPointerDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div className="dialog logo-dlg" role="dialog" aria-modal="true" aria-label={t("Crear logo")}>
        <div className="logo-head">
          <strong>{t("Crear logo")}</strong>
          <span className="hint">{t("Se guarda como PNG sin fondo y sirve de marca de agua en cualquier foto o video.")}</span>
        </div>
        <div className="logo-body">
          <div className="logo-side">
            <div className={`logo-preview ${backdrop}`}>
              {preview ? <img src={preview} alt={t("Vista previa del logo")} /> : <span className="hint">{t("Escribe tu usuario o elige un ícono.")}</span>}
            </div>
            <div className="editor-seg" role="group" aria-label={t("Fondo de prueba")}>
              {([["checker", t("Cuadros")], ["light", t("Claro")], ["dark", t("Oscuro")]] as const).map(([id, name]) => (
                <button key={id} type="button" className={backdrop === id ? "on" : ""} onClick={() => setBackdrop(id)}>
                  {name}
                </button>
              ))}
            </div>
            <p className="hint">{t("Pruébalo sobre fondo claro y oscuro: el contorno o la píldora lo hacen legible en los dos.")}</p>
            {note && <p className={note.err ? "logo-note err" : "logo-note"}>{note.text}</p>}
          </div>
          <div className="logo-tools">
            <Card title={t("Texto")}>
              <div className="editor-seg" role="group" aria-label={t("Formato")}>
                {prefixes.map(([id, name]) => (
                  <button key={id || "free"} type="button" className={spec.prefix === id ? "on" : ""} onClick={() => set({ prefix: id })}>
                    {name}
                  </button>
                ))}
              </div>
              <input
                ref={textRef}
                className="editor-wm-text"
                value={spec.text}
                maxLength={40}
                placeholder={spec.prefix ? t("tuUsuario") : t("Tu marca")}
                onChange={(e) => set({ text: e.target.value })}
              />
              <select className="editor-font" title={t("Fuente")} aria-label={t("Fuente")} value={wmFont(spec.font)} onChange={(e) => set({ font: e.target.value })}>
                {installedFonts().map((font) => (
                  <option key={font} value={font} style={{ fontFamily: `"${font}"` }}>
                    {font}
                  </option>
                ))}
              </select>
            </Card>
            <Card title={t("Color y estilo")}>
              <LookPicker look={spec.look} color={spec.color} color2={spec.color2} palette={spec.palette} onChange={(patch) => set(patch)} />
            </Card>
            <IconBrowser isOn={(ch) => spec.icon === ch} onPick={pickIcon} ink={{ look: spec.look, c1: spec.color, c2: spec.color2, palette: spec.palette }} />
            {spec.icon && (
              <button type="button" className="btn-ghost" onClick={() => set({ icon: "" })}>
                {t("Quitar ícono")}
              </button>
            )}
            <Card title={t("Contorno")}>
              <OptRow label={t("Grosor")} value={spec.outline} min={0} max={100} def={LOGO_DEFAULT.outline} onChange={(n) => set({ outline: n })} />
              {spec.outline > 0 && <StickSwatches label={t("Color")} value={spec.outlineColor} onPick={(hex) => set({ outlineColor: hex })} />}
            </Card>
            <Card title={t("Fondo y marco")}>
              <div className="editor-seg" role="group" aria-label={t("Fondo")}>
                {backgrounds.map(([id, name]) => (
                  <button key={id} type="button" className={spec.bg === id ? "on" : ""} onClick={() => set({ bg: id })}>
                    {name}
                  </button>
                ))}
              </div>
              {spec.bg !== "none" && (
                <>
                  <StickSwatches label={t("Fondo")} value={spec.bgColor} onPick={(hex) => set({ bgColor: hex })} />
                  <OptRow label={t("Opacidad")} value={spec.bgAlpha} min={0} max={100} def={LOGO_DEFAULT.bgAlpha} onChange={(n) => set({ bgAlpha: n })} />
                  <OptRow label={t("Marco")} value={spec.border} min={0} max={100} def={LOGO_DEFAULT.border} onChange={(n) => set({ border: n })} />
                  {spec.border > 0 && <StickSwatches label={t("Marco")} value={spec.borderColor} onPick={(hex) => set({ borderColor: hex })} />}
                </>
              )}
            </Card>
            <Card title={t("Sombra")}>
              <OptRow label={t("Sombra")} value={spec.shadow} min={0} max={100} def={LOGO_DEFAULT.shadow} onChange={(n) => set({ shadow: n })} />
            </Card>
          </div>
        </div>
        <div className="dialog-actions">
          <button type="button" className="text-btn" onClick={props.onClose}>
            {t("Cerrar")}
          </button>
          <button type="button" className="text-btn" disabled={!logo || busy} onClick={() => void saveFile()}>
            {t("Guardar como PNG")}
          </button>
          <button type="button" className="text-btn primary" disabled={!logo} onClick={use}>
            {t("Usar como marca de agua")}
          </button>
        </div>
      </div>
    </div>
  );
}
