/** Logo de texto para la marca de agua: «@usuario» o «u/usuario» con ícono, contorno, fondo, marco y sombra, dibujado en un PNG sin fondo. */
import { fillMark, fluentImage, makeInk, markWidth } from "./editorMark";
import { drawLucide, lucideNode } from "./lucideStickers";

export type LogoPrefix = "" | "@" | "u/";
export type LogoBg = "none" | "pill" | "tag";

export type LogoSpec = {
  prefix: LogoPrefix;
  text: string;
  font: string;
  color: string;
  look: "solid" | "gradient" | "rainbow";
  color2: string;
  palette: string;
  /** Emoji ("fe:nombre") o ícono de líneas a la izquierda del texto; "" sin ícono. */
  icon: string;
  /** Contorno de las letras y el ícono, 0-100. */
  outline: number;
  outlineColor: string;
  bg: LogoBg;
  bgColor: string;
  /** Opacidad del fondo, 0-100. */
  bgAlpha: number;
  /** Marco alrededor del fondo, 0-100. Sin fondo no se dibuja. */
  border: number;
  borderColor: string;
  shadow: number;
};

export const LOGO_DEFAULT: LogoSpec = {
  prefix: "@",
  text: "",
  font: "Segoe UI",
  color: "#ffffff",
  look: "solid",
  color2: "#ff4fa3",
  palette: "rainbow",
  icon: "",
  outline: 0,
  outlineColor: "#000000",
  bg: "none",
  bgColor: "#000000",
  bgAlpha: 45,
  border: 0,
  borderColor: "#ffffff",
  shadow: 30,
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function hex(value: string, fallback: string) {
  return HEX.test(value) ? value : fallback;
}

function rgba(color: string, alpha: number) {
  const c = hex(color, "#000000");
  const n = parseInt(c.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, alpha))})`;
}

/** Texto final del logo. Con prefijo, quita una «@» o «u/» que el usuario haya escrito para que no salga doble. */
export function logoText(spec: Pick<LogoSpec, "prefix" | "text">) {
  const raw = spec.text.trim();
  if (!spec.prefix) return raw;
  const name = raw.replace(/^(@|u\/)\s*/i, "").trim();
  return name ? spec.prefix + name : "";
}

/** Nombre de archivo sugerido: logo-usuario.png. */
export function logoFileName(spec: Pick<LogoSpec, "prefix" | "text">) {
  const slug = logoText({ prefix: "", text: spec.text.replace(/^(@|u\/)/i, "") })
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `logo${slug ? `-${slug}` : ""}.png`;
}

function hasIcon(icon: string) {
  return icon.startsWith("fe:") || !!lucideNode(icon);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Dibuja el logo en un canvas transparente justo de su tamaño (más el margen de la sombra).
 * `px` es la altura de la letra: 160 da un PNG nítido para usar grande en fotos de 4K.
 * Devuelve null si no hay texto ni ícono.
 */
export function renderLogo(spec: LogoSpec, px = 160): HTMLCanvasElement | null {
  const text = logoText(spec);
  const icon = spec.icon && hasIcon(spec.icon) ? spec.icon : "";
  if (!text && !icon) return null;

  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) return null;
  const tw = text ? markWidth(probe, text, px, spec.font) : 0;
  const side = icon ? px * 1.05 : 0;
  const gap = icon && text ? px * 0.3 : 0;
  const ow = Math.round((spec.outline / 100) * px * 0.12);
  const cw = Math.ceil(side + gap + tw + ow * 2 + 2);
  const ch = Math.ceil(px * 1.25 + ow * 2);

  // 1) contenido (ícono + texto) en su propio canvas, para sacar de ahí la silueta del contorno
  const content = document.createElement("canvas");
  content.width = cw;
  content.height = ch;
  const cx = content.getContext("2d");
  if (!cx) return null;
  const base = hex(spec.color, "#ffffff");
  const ink = makeInk(cx, spec, base);
  const mid = ch / 2;
  let x = ow + 1;
  if (icon) {
    if (icon.startsWith("fe:")) {
      const im = fluentImage(icon.slice(3));
      if (im) cx.drawImage(im, x, mid - side / 2, side, side);
    } else {
      cx.save();
      drawLucide(cx, icon, x + side / 2, mid, side, ink);
      cx.restore();
    }
    x += side + gap;
  }
  if (text) {
    cx.fillStyle = ink(x, mid - px / 2, x + tw, mid + px / 2);
    fillMark(cx, text, x, mid, px, spec.font);
  }

  // 2) silueta del contorno: el mismo dibujo pintado de un solo color
  let ring: HTMLCanvasElement | null = null;
  if (ow > 0) {
    ring = document.createElement("canvas");
    ring.width = cw;
    ring.height = ch;
    const rx = ring.getContext("2d");
    if (rx) {
      rx.drawImage(content, 0, 0);
      rx.globalCompositeOperation = "source-in";
      rx.fillStyle = hex(spec.outlineColor, "#000000");
      rx.fillRect(0, 0, cw, ch);
    }
  }

  // 3) composición final: fondo con marco, contorno y contenido
  const withBg = spec.bg !== "none";
  const padX = withBg ? px * 0.5 : 0;
  const padY = withBg ? px * 0.22 : 0;
  const bw = withBg ? Math.round((spec.border / 100) * px * 0.12) : 0;
  const boxW = cw + padX * 2 + bw * 2;
  const boxH = ch + padY * 2 + bw * 2;
  const s = spec.shadow / 100;
  const blur = px * s * 0.3;
  const offY = px * s * 0.08;
  const margin = Math.ceil(blur * 1.6 + offY + 2);

  const out = document.createElement("canvas");
  out.width = Math.ceil(boxW + margin * 2);
  out.height = Math.ceil(boxH + margin * 2);
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.translate(margin, margin);
  const shade = () => {
    if (s <= 0) return;
    ctx.shadowColor = `rgba(0,0,0,${0.25 + s * 0.5})`;
    ctx.shadowBlur = blur;
    ctx.shadowOffsetY = offY;
  };

  if (withBg) {
    const r = spec.bg === "pill" ? boxH / 2 : px * 0.16;
    ctx.save();
    shade();
    roundRect(ctx, 0, 0, boxW, boxH, r);
    ctx.fillStyle = rgba(spec.bgColor, spec.bgAlpha / 100);
    ctx.fill();
    ctx.restore();
    if (bw > 0) {
      ctx.save();
      roundRect(ctx, bw / 2, bw / 2, boxW - bw, boxH - bw, Math.max(0, r - bw / 2));
      ctx.lineWidth = bw;
      ctx.strokeStyle = hex(spec.borderColor, "#ffffff");
      ctx.stroke();
      ctx.restore();
    }
  }

  const left = padX + bw;
  const top = padY + bw;
  ctx.save();
  if (!withBg) shade();
  if (ring) {
    // la silueta corrida en círculo arma el contorno; la sombra va solo en la primera capa
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      ctx.drawImage(ring, left + Math.cos(a) * ow, top + Math.sin(a) * ow);
      if (i === 0) {
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
    }
  }
  ctx.drawImage(content, left, top);
  ctx.restore();
  return out;
}
