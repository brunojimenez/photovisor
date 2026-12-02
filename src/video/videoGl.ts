import type { VideoZone } from "../api";
import { zoneAmount, type Lut } from "./videoMath";

/** Vista previa del video con WebGL2: color con la misma LUT que se exporta y zonas de difuminado o pixelado
 * con los mismos radios que FFmpeg (aproximados: `gblur` y `pixelize` no son idénticos a este shader).
 * El giro, el volteo y el recorte se ven con CSS sobre el canvas. */

export const MAX_ZONES = 8;

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D u_video;
uniform sampler3D u_lut;
uniform bool u_useLut;
uniform float u_lutSize;
uniform vec2 u_px;
uniform int u_zoneCount;
uniform vec4 u_zoneRect[${MAX_ZONES}];
uniform vec4 u_zoneParam[${MAX_ZONES}];
in vec2 v_uv;
out vec4 outColor;

vec3 src(vec2 uv, float lod) { return textureLod(u_video, uv, lod).rgb; }

vec3 grade(vec3 c) {
  if (!u_useLut) return c;
  vec3 coord = c * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
  return texture(u_lut, coord).rgb;
}

void main() {
  vec2 uv = v_uv;
  vec3 c = src(uv, 0.0);
  for (int i = 0; i < ${MAX_ZONES}; i++) {
    if (i >= u_zoneCount) break;
    vec4 r = u_zoneRect[i];
    if (uv.x < r.x || uv.y < r.y || uv.x > r.x + r.z || uv.y > r.y + r.w) continue;
    vec4 p = u_zoneParam[i];
    // Opacidad del efecto: misma fórmula que zone_alpha en video.rs (p.z = forma, p.w = borde 0–100).
    vec2 q = (uv - r.xy) / r.zw * 2.0 - 1.0;
    float edge = p.z > 0.5 ? 1.0 - length(q) : min(1.0 - abs(q.x), 1.0 - abs(q.y));
    float feather = clamp(p.w, 0.0, 100.0) / 100.0 * 0.5;
    float alpha = feather > 0.0 ? clamp(edge / feather, 0.0, 1.0) : (edge >= 0.0 ? 1.0 : 0.0);
    if (alpha <= 0.0) continue;
    vec3 orig = c;
    if (p.x > 0.5) {
      // Pixelado: promedio del bloque, con la grilla anclada en la esquina de la zona (como pixelize).
      vec2 block = p.y * u_px;
      vec2 cell = floor((uv - r.xy) / block);
      vec2 lo = r.xy + cell * block;
      vec2 hi = min(lo + block, r.xy + r.zw);
      vec3 acc = vec3(0.0);
      for (int sx = 0; sx < 4; sx++) {
        for (int sy = 0; sy < 4; sy++) {
          acc += src(mix(lo, hi, (vec2(float(sx), float(sy)) + 0.5) / 4.0), 0.0);
        }
      }
      c = acc / 16.0;
    } else {
      // Difuminado gaussiano aproximado: 7×7 muestras hasta 2 sigma, sobre un nivel de mipmap acorde.
      float sigma = p.y;
      float lod = max(0.0, log2(sigma / 3.0));
      vec3 acc = vec3(0.0);
      float total = 0.0;
      for (int dx = -3; dx <= 3; dx++) {
        for (int dy = -3; dy <= 3; dy++) {
          vec2 o = vec2(float(dx), float(dy)) * (2.0 / 3.0);
          float w = exp(-0.5 * dot(o, o));
          vec2 suv = clamp(uv + o * sigma * u_px, r.xy, r.xy + r.zw);
          acc += src(suv, lod) * w;
          total += w;
        }
      }
      c = acc / total;
    }
    c = mix(orig, c, alpha);
    break;
  }
  outColor = vec4(grade(c), 1.0);
}`;

function shader(gl: WebGL2RenderingContext, type: number, source: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

export class VideoGl {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private videoTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private lutSize = 0;
  private zones: VideoZone[] = [];
  private loc: Record<string, WebGLUniformLocation | null> = {};

  /** null si el equipo no tiene WebGL2: el editor muestra el video sin vista previa de color ni zonas. */
  static create(canvas: HTMLCanvasElement): VideoGl | null {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) return null;
    try {
      return new VideoGl(gl);
    } catch (err) {
      console.error("VideoGl", err);
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link");
    this.prog = prog;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    for (const name of ["u_video", "u_lut", "u_useLut", "u_lutSize", "u_px", "u_zoneCount", "u_zoneRect", "u_zoneParam"]) {
      this.loc[name] = gl.getUniformLocation(prog, name);
    }
    this.videoTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.lutTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.uniform1i(this.loc.u_video, 0);
    gl.uniform1i(this.loc.u_lut, 1);
  }

  setLut(lut: Lut | null) {
    const gl = this.gl;
    this.lutSize = lut ? lut.size : 0;
    if (!lut) return;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(lut.data.buffer));
  }

  setZones(zones: VideoZone[]) {
    this.zones = zones.slice(0, MAX_ZONES);
  }

  /** Dibuja el cuadro actual del video. No hace nada hasta que el video tenga datos.
   * `plain` lo dibuja sin color ni zonas (para comparar con el original). */
  draw(video: HTMLVideoElement, plain = false) {
    const gl = this.gl;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (video.readyState < 2 || !w || !h) return;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    const zones = plain ? [] : this.zones;
    const blur = zones.some((z) => z.kind === "blur");
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, blur ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (blur) gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(this.loc.u_useLut, this.lutSize > 0 && !plain ? 1 : 0);
    gl.uniform1f(this.loc.u_lutSize, this.lutSize || 1);
    gl.uniform2f(this.loc.u_px, 1 / w, 1 / h);
    const rects = new Float32Array(MAX_ZONES * 4);
    const params = new Float32Array(MAX_ZONES * 4);
    zones.forEach((z, i) => {
      rects.set([z.x, z.y, z.w, z.h], i * 4);
      params.set([z.kind === "pixel" ? 1 : 0, zoneAmount(z.kind, z.strength, w, h), z.shape === "ellipse" ? 1 : 0, z.soft ?? 0], i * 4);
    });
    gl.uniform1i(this.loc.u_zoneCount, zones.length);
    gl.uniform4fv(this.loc.u_zoneRect, rects);
    gl.uniform4fv(this.loc.u_zoneParam, params);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
