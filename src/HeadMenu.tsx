import { useEffect, useRef, useState, type ReactNode } from "react";

/** Botón de la barra con un menú desplegable. Se cierra al elegir, con Esc o al hacer clic afuera. */
export function HeadMenu(props: { icon: ReactNode; title: string; children: (close: () => void) => ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="menu-anchor" ref={ref}>
      <button className={`${props.className ?? ""} ${open ? "on" : ""}`} title={open ? undefined : props.title} aria-label={props.title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {props.icon}
      </button>
      {open && (
        <div className="menu head-menu" role="menu">
          {props.children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Fila de menú: ícono, texto y atajo a la derecha. */
export function MenuItem(props: { icon?: ReactNode; label: string; kbd?: string; on?: boolean; danger?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button className={`mi ${props.on ? "on" : ""} ${props.danger ? "warn" : ""}`} role="menuitem" disabled={props.disabled} onClick={props.onClick}>
      <span className="mi-ico">{props.icon}</span>
      <span className="mi-label">{props.label}</span>
      {props.kbd && <kbd>{props.kbd}</kbd>}
    </button>
  );
}
