//! Video: cortar trozos y aplicarles efectos con FFmpeg.
//!
//! FFmpeg viaja con el instalador como sidecar de Tauri (`bundle.externalBin`): queda junto al ejecutable.
//! Se busca, en este orden, en `PHOTOVISOR_FFMPEG` (para probar otra versión), junto al ejecutable y en el PATH.
//! `ffprobe` se busca al lado. `scripts/ffmpeg-sidecar.ps1` deja los binarios en `src-tauri/binaries/`.
//!
//! Formatos de exportación:
//! - `copy`: sin recodificar. Instantáneo y sin pérdida, pero el corte cae en el keyframe más cercano.
//!   Solo admite quitar el audio: cualquier otro efecto obliga a recodificar.
//! - `x`: MP4 H.264 + AAC pensado para x.com (lado largo ≤ 1920, ≤ 60 fps). Corte exacto.
//! - `gif`: GIF animado de 15 fps, lado largo ≤ 480, con paleta propia.
//!
//! Los efectos (`Edit`) valen para todos los trozos. Las zonas y el recorte vienen normalizados (0–1)
//! respecto del cuadro tal como se ve (ya girado según los metadatos), igual que en la vista previa.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MIN_SEGMENT: f64 = 0.05;
const WM_FILE: &str = "marca.png";
const LUT_FILE: &str = "look.cube";
const SRT_FILE: &str = "subtitulos.srt";

static CANCEL: AtomicBool = AtomicBool::new(false);
static WORK_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Tools {
    pub ffmpeg: String,
    pub ffprobe: String,
    pub version: String,
    /// Encoder H.264 del modo `x`: `libx264` si está, si no el de Windows (`h264_mf`).
    pub h264: String,
    /// Build GPL (`--enable-gpl`): trae x264 y vid.stab, y obliga a ofrecer su código fuente.
    pub gpl: bool,
    /// Estabilizar necesita vid.stab (`--enable-libvidstab`).
    pub vidstab: bool,
    /// El FFmpeg que viene con PhotoVisor (junto al ejecutable) y no uno del sistema.
    pub bundled: bool,
}

/// Lo que dice `ffmpeg -version`: la versión corta («9.0.2-full_build-www.gyan.dev») y con qué se compiló.
#[derive(Debug, PartialEq)]
pub struct BuildInfo {
    pub version: String,
    pub gpl: bool,
    pub vidstab: bool,
}

pub fn build_info(version_out: &str) -> BuildInfo {
    let first = version_out.lines().next().unwrap_or("");
    let version = first
        .strip_prefix("ffmpeg version ")
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or(first.trim())
        .to_string();
    let config = version_out.lines().find(|line| line.trim_start().starts_with("configuration:")).unwrap_or("");
    let has = |flag: &str| config.split_whitespace().any(|word| word == flag);
    BuildInfo {
        version,
        gpl: has("--enable-gpl"),
        vidstab: has("--enable-libvidstab"),
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub duration: f64,
    /// Tamaño como se ve (si el video trae rotación en los metadatos, ya viene girado).
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    /// WebView2 no lo reproduce (MKV, AVI, HEVC, 10 bits…): hay que preparar una copia de vista previa.
    pub needs_preview: bool,
}

/// Códecs y contenedores que WebView2 reproduce sin extensiones de Windows.
const WEB_CODECS: [&str; 4] = ["h264", "vp8", "vp9", "av1"];
const WEB_EXT: [&str; 4] = ["mp4", "m4v", "mov", "webm"];

fn web_playable(codec: &str, pix_fmt: &str) -> bool {
    WEB_CODECS.contains(&codec) && (pix_fmt.is_empty() || pix_fmt == "yuv420p" || pix_fmt == "yuvj420p")
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub name: Option<String>,
    /// Velocidad propia del trozo (cámara lenta, por ejemplo). Sin valor usa la de `Edit`.
    #[serde(default)]
    pub speed: Option<f64>,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Copy,
    X,
    Gif,
    /// Solo el audio, en MP3.
    Audio,
}

/// Un texto que aparece entre `start` y `end` (segundos del video original). `png` es un PNG
/// transparente del tamaño del cuadro recortado y girado, como la marca de agua.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct TimedText {
    pub png: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ZoneKind {
    Blur,
    Pixel,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ZoneShape {
    #[default]
    Rect,
    Ellipse,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Zone {
    #[serde(flatten)]
    pub rect: Rect,
    pub kind: ZoneKind,
    /// 1–100.
    pub strength: f64,
    #[serde(default)]
    pub shape: ZoneShape,
    /// Borde: 0 = duro, 100 = muy suave.
    #[serde(default)]
    pub soft: f64,
}

impl Zone {
    /// Un rectángulo de borde duro se pega tal cual; el resto necesita máscara.
    pub fn needs_mask(&self) -> bool {
        self.shape == ZoneShape::Ellipse || self.soft > 0.0
    }
}

/// Opacidad (0–1) de la zona en un punto, con `u` y `v` de −1 a 1 desde el centro. Misma fórmula que el
/// shader de la vista previa (`videoGl.ts`).
pub fn zone_alpha(shape: ZoneShape, soft: f64, u: f64, v: f64) -> f64 {
    let edge = match shape {
        ZoneShape::Ellipse => 1.0 - (u * u + v * v).sqrt(),
        ZoneShape::Rect => (1.0 - u.abs()).min(1.0 - v.abs()),
    };
    let feather = soft.clamp(0.0, 100.0) / 100.0 * 0.5;
    if feather <= 0.0 {
        if edge >= 0.0 { 1.0 } else { 0.0 }
    } else {
        (edge / feather).clamp(0.0, 1.0)
    }
}

/// Máscara en grises del tamaño de la zona (blanco = efecto completo).
pub fn zone_mask(shape: ZoneShape, soft: f64, w: u32, h: u32) -> image::GrayImage {
    image::GrayImage::from_fn(w, h, |x, y| {
        let u = (x as f64 + 0.5) / w as f64 * 2.0 - 1.0;
        let v = (y as f64 + 0.5) / h as f64 * 2.0 - 1.0;
        image::Luma([(zone_alpha(shape, soft, u, v) * 255.0).round() as u8])
    })
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Edit {
    pub mute: bool,
    /// Giro en grados, a la derecha: 0, 90, 180 o 270.
    pub rotate: u16,
    pub flip_h: bool,
    pub flip_v: bool,
    pub speed: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub crop: Option<Rect>,
    pub zones: Vec<Zone>,
    /// PNG transparente (base64) del tamaño del cuadro ya recortado y girado.
    pub watermark: Option<String>,
    /// LUT 3D en formato `.cube` (texto).
    pub lut: Option<String>,
    /// Ruta de un `.srt` para quemar los subtítulos.
    pub subtitles: Option<String>,
    /// Volumen: 1 = igual, 0–3.
    pub volume: f64,
    /// Emparejar el volumen (EBU R128, `loudnorm`).
    pub normalize: bool,
    pub texts: Vec<TimedText>,
    /// Estabilizar: 0 = no, 1–100 = cuánto se suaviza el movimiento de la cámara.
    pub stabilize: f64,
    /// En cámara lenta, inventar los cuadros intermedios (`minterpolate`). Mucho más lento de guardar.
    pub smooth_slow: bool,
}

impl Default for Edit {
    fn default() -> Self {
        Edit {
            mute: false,
            rotate: 0,
            flip_h: false,
            flip_v: false,
            speed: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            crop: None,
            zones: Vec::new(),
            watermark: None,
            lut: None,
            subtitles: None,
            volume: 1.0,
            normalize: false,
            texts: Vec::new(),
            stabilize: 0.0,
            smooth_slow: false,
        }
    }
}

impl Edit {
    /// ¿Algo que obligue a recodificar? Quitar el audio no cuenta: se puede sin recodificar.
    pub fn needs_encode(&self) -> bool {
        self.rotate % 360 != 0
            || self.flip_h
            || self.flip_v
            || (self.speed - 1.0).abs() > 1e-6
            || self.fade_in > 0.0
            || self.fade_out > 0.0
            || self.crop.is_some()
            || !self.zones.is_empty()
            || self.watermark.is_some()
            || self.lut.is_some()
            || self.subtitles.is_some()
            || (self.volume() - 1.0).abs() > 1e-6
            || self.normalize
            || !self.texts.is_empty()
            || self.stabilize > 0.0
    }

    fn speed(&self) -> f64 {
        if self.speed.is_finite() && self.speed > 0.0 { self.speed } else { 1.0 }
    }

    /// Velocidad con que sale un trozo: la suya si tiene, si no la general.
    pub fn speed_of(&self, segment: &Segment) -> f64 {
        match segment.speed {
            Some(speed) if speed.is_finite() && speed > 0.0 => speed,
            _ => self.speed(),
        }
    }

    fn volume(&self) -> f64 {
        if self.volume.is_finite() && self.volume >= 0.0 { self.volume } else { 1.0 }
    }

    pub fn validate(&self) -> Result<(), String> {
        if ![0, 90, 180, 270].contains(&(self.rotate % 360)) {
            return Err("el giro debe ser 0, 90, 180 o 270".into());
        }
        if !(0.25..=4.0).contains(&self.speed()) {
            return Err("la velocidad va de 0,25× a 4×".into());
        }
        if self.volume() > 3.0 {
            return Err("el volumen va de 0 a 300 %".into());
        }
        if !(0.0..=100.0).contains(&self.stabilize) {
            return Err("estabilizar va de 0 a 100".into());
        }
        if self.texts.len() > 8 {
            return Err("hasta 8 textos".into());
        }
        if self.texts.iter().any(|t| !(t.start.is_finite() && t.end.is_finite()) || t.end <= t.start) {
            return Err("un texto termina antes de empezar".into());
        }
        if !(self.fade_in.is_finite() && self.fade_out.is_finite()) || self.fade_in < 0.0 || self.fade_out < 0.0 {
            return Err("fundido inválido".into());
        }
        let ok = |r: &Rect| {
            [r.x, r.y, r.w, r.h].iter().all(|v| v.is_finite())
                && r.x >= 0.0
                && r.y >= 0.0
                && r.w > 0.005
                && r.h > 0.005
                && r.x + r.w <= 1.0001
                && r.y + r.h <= 1.0001
        };
        if let Some(crop) = &self.crop {
            if !ok(crop) {
                return Err("recorte fuera del cuadro".into());
            }
        }
        if self.zones.len() > 8 {
            return Err("hasta 8 zonas".into());
        }
        for zone in &self.zones {
            if !ok(&zone.rect) || !(1.0..=100.0).contains(&zone.strength) || !(0.0..=100.0).contains(&zone.soft) {
                return Err("zona fuera del cuadro".into());
            }
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub mode: Mode,
    #[serde(default)]
    pub join: bool,
    #[serde(default)]
    pub edit: Edit,
    /// Lado largo máximo del MP4 (por omisión 1920). El GIF siempre va a 480.
    #[serde(default)]
    pub max_side: Option<u32>,
    /// Peso objetivo de cada archivo en MB (o del archivo unido). Usa dos pasadas con libx264.
    #[serde(default)]
    pub target_mb: Option<f64>,
    /// Calidad del MP4 sin peso objetivo (CRF de libx264, por omisión 20; menos = mejor).
    #[serde(default)]
    pub crf: Option<u8>,
}

/// Cómo se codifica un trozo: encoder, tasa de bits (con peso objetivo) y pasada.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Enc<'a> {
    pub h264: &'a str,
    /// kbit/s del video cuando hay peso objetivo.
    pub video_k: Option<u32>,
    /// 0 = una sola pasada; 1 o 2 = pasada de un par (libx264).
    pub pass: u8,
    /// Lado largo máximo efectivo.
    pub max_side: Option<u32>,
}

impl<'a> From<&'a str> for Enc<'a> {
    fn from(h264: &'a str) -> Self {
        Enc { h264, video_k: None, pass: 0, max_side: None }
    }
}

/// Bitrate de audio del MP4.
const AUDIO_K: u32 = 128;

/// kbit/s de video para que `seconds` de salida pesen `target_mb` (MiB), dejando lugar al audio y al
/// contenedor. `None` si ni con el mínimo cabe.
pub fn target_video_k(target_mb: f64, seconds: f64, audio: bool) -> Option<u32> {
    if !(target_mb.is_finite() && target_mb > 0.0 && seconds > 0.0) {
        return None;
    }
    let total_k = target_mb * 1024.0 * 1024.0 * 8.0 * 0.96 / seconds / 1000.0;
    let video_k = total_k - if audio { AUDIO_K as f64 } else { 0.0 };
    (video_k >= 120.0).then(|| video_k.floor() as u32)
}

/// Con pocos bits, menos píxeles se ven mejor: el lado largo baja según la tasa.
pub fn side_for_rate(video_k: u32, max_side: u32) -> u32 {
    let by_rate = match video_k {
        0..=499 => 640,
        500..=999 => 854,
        1000..=1999 => 1280,
        _ => u32::MAX,
    };
    max_side.min(by_rate)
}

fn hidden(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null());
    command
}

fn find_exe(name: &str) -> Option<PathBuf> {
    let file = format!("{name}.exe");
    if let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) {
        let path = dir.join(&file);
        if path.is_file() {
            return Some(path);
        }
    }
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).map(|dir| dir.join(&file)).find(|path| path.is_file())
}

pub fn locate_ffmpeg() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PHOTOVISOR_FFMPEG").map(PathBuf::from) {
        if path.is_file() {
            return Some(path);
        }
    }
    find_exe("ffmpeg")
}

fn locate_ffprobe(ffmpeg: &Path) -> Option<PathBuf> {
    let beside = ffmpeg.with_file_name("ffprobe.exe");
    if beside.is_file() {
        return Some(beside);
    }
    // En los enlaces de winget, ffmpeg.exe apunta a la carpeta real del paquete.
    if let Ok(real) = std::fs::canonicalize(ffmpeg) {
        let beside = real.with_file_name("ffprobe.exe");
        if beside.is_file() {
            return Some(beside);
        }
    }
    find_exe("ffprobe")
}

/// De la salida de `ffmpeg -encoders`, el H.264 que conviene: libx264 (mejor calidad por peso) o el de Windows.
pub fn pick_h264(encoders: &str) -> Option<&'static str> {
    let has = |name: &str| encoders.lines().any(|line| line.split_whitespace().nth(1) == Some(name));
    if has("libx264") {
        Some("libx264")
    } else if has("h264_mf") {
        Some("h264_mf")
    } else {
        None
    }
}

pub fn tools() -> Result<Tools, String> {
    let ffmpeg = locate_ffmpeg().ok_or("falta FFmpeg")?;
    let ffprobe = locate_ffprobe(&ffmpeg).ok_or("falta ffprobe")?;
    let out = hidden(&ffmpeg)
        .args(["-hide_banner", "-version"])
        .output()
        .map_err(|e| format!("FFmpeg no responde: {e}"))?;
    if !out.status.success() {
        return Err("FFmpeg no responde".to_string());
    }
    let info = build_info(&String::from_utf8_lossy(&out.stdout));
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .is_some_and(|dir| ffmpeg.parent() == Some(dir.as_path()));
    let encoders = hidden(&ffmpeg).args(["-hide_banner", "-encoders"]).output().map_err(|e| e.to_string())?;
    let h264 = pick_h264(&String::from_utf8_lossy(&encoders.stdout))
        .ok_or("Este FFmpeg no trae un encoder H.264 (libx264 ni h264_mf).")?;
    Ok(Tools {
        ffmpeg: ffmpeg.to_string_lossy().to_string(),
        ffprobe: ffprobe.to_string_lossy().to_string(),
        version: info.version,
        h264: h264.to_string(),
        gpl: info.gpl,
        vidstab: info.vidstab,
        bundled,
    })
}

fn rate(value: &str) -> Option<f64> {
    let (num, den) = value.split_once('/').unwrap_or((value, "1"));
    let num: f64 = num.parse().ok()?;
    let den: f64 = den.parse().ok()?;
    (den > 0.0 && num > 0.0).then(|| num / den)
}

/// Lee la salida JSON de ffprobe (`-show_format -show_streams`).
pub fn parse_probe(json: &str) -> Result<Probe, String> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let streams = value["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64().unwrap_or(0) == 0)
        .ok_or("el archivo no tiene video")?;
    let mut width = video["width"].as_u64().unwrap_or(0) as u32;
    let mut height = video["height"].as_u64().unwrap_or(0) as u32;
    let rotation = video["side_data_list"]
        .as_array()
        .and_then(|list| list.iter().find_map(|d| d["rotation"].as_f64()))
        .or_else(|| video["tags"]["rotate"].as_str().and_then(|r| r.parse().ok()))
        .unwrap_or(0.0);
    if (rotation.abs().round() as i64) % 180 == 90 {
        std::mem::swap(&mut width, &mut height);
    }
    let fps = video["avg_frame_rate"]
        .as_str()
        .and_then(rate)
        .or_else(|| video["r_frame_rate"].as_str().and_then(rate))
        .filter(|f| *f < 1000.0)
        .unwrap_or(30.0);
    let duration = value["format"]["duration"]
        .as_str()
        .and_then(|d| d.parse().ok())
        .or_else(|| video["duration"].as_str().and_then(|d| d.parse().ok()))
        .unwrap_or(0.0);
    if width == 0 || height == 0 {
        return Err("no pude leer el tamaño del video".into());
    }
    let codec = video["codec_name"].as_str().unwrap_or("");
    let pix_fmt = video["pix_fmt"].as_str().unwrap_or("");
    Ok(Probe {
        duration,
        width,
        height,
        fps,
        has_audio: streams.iter().any(|s| s["codec_type"] == "audio"),
        needs_preview: !codec.is_empty() && !web_playable(codec, pix_fmt),
    })
}

pub fn probe(tools: &Tools, input: &Path) -> Result<Probe, String> {
    let mut found = probe_raw(tools, input)?;
    let ext = input.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    found.needs_preview |= !WEB_EXT.contains(&ext.as_str());
    Ok(found)
}

fn probe_raw(tools: &Tools, input: &Path) -> Result<Probe, String> {
    let out = hidden(Path::new(&tools.ffprobe))
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(input)
        .output()
        .map_err(|e| format!("no pude ejecutar ffprobe: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("FFmpeg no puede leer este archivo: {}", err.lines().last().unwrap_or("").trim()));
    }
    parse_probe(&String::from_utf8_lossy(&out.stdout))
}

fn seconds(value: f64) -> String {
    format!("{:.3}", value.max(0.0))
}

fn even(value: f64) -> u32 {
    ((value / 2.0).round() as u32 * 2).max(2)
}

fn even_floor(value: f64) -> u32 {
    (value.max(0.0) / 2.0).floor() as u32 * 2
}

/// Rectángulo normalizado → píxeles pares dentro de un cuadro de `w`×`h`.
pub fn px_rect(r: &Rect, w: u32, h: u32) -> (u32, u32, u32, u32) {
    let x = even_floor(r.x * w as f64).min(w.saturating_sub(2));
    let y = even_floor(r.y * h as f64).min(h.saturating_sub(2));
    let cw = even(r.w * w as f64).min(w - x).max(2);
    let ch = even(r.h * h as f64).min(h - y).max(2);
    (x, y, cw, ch)
}

/// Radio del difuminado (sigma de `gblur`) y lado del bloque del pixelado, en píxeles del cuadro.
/// La vista previa usa las mismas fórmulas (`src/video/videoMath.ts`).
pub fn zone_amount(kind: ZoneKind, strength: f64, w: u32, h: u32) -> f64 {
    let side = w.min(h) as f64;
    let k = strength.clamp(1.0, 100.0) / 100.0;
    match kind {
        ZoneKind::Blur => (k * 0.04 * side).max(1.0),
        ZoneKind::Pixel => (k * 0.06 * side).round().max(2.0),
    }
}

/// Tamaño del cuadro después de recortar y girar (antes de achicar para X o GIF).
pub fn framed_size(edit: &Edit, probe: &Probe) -> (u32, u32) {
    let (mut w, mut h) = match &edit.crop {
        Some(crop) => {
            let (_, _, cw, ch) = px_rect(crop, probe.width, probe.height);
            (cw, ch)
        }
        None => (probe.width, probe.height),
    };
    if edit.rotate % 180 == 90 {
        std::mem::swap(&mut w, &mut h);
    }
    (w, h)
}

/// Archivos auxiliares que el grafo de filtros lee desde la carpeta de trabajo.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WorkFiles {
    pub watermark: bool,
    pub lut: bool,
    pub subtitles: bool,
    /// Bit `i` encendido: la zona `i` tiene máscara (`zona{i}.png`).
    pub masks: u8,
    /// Cuántos textos con tiempo hay (`texto{i}.png`).
    pub texts: u8,
    /// Hay un `estab.trf` de la pasada de detección: se estabiliza antes de todo.
    pub stabilize: bool,
}

fn mask_file(i: usize) -> String {
    format!("zona{i}.png")
}

fn text_file(i: usize) -> String {
    format!("texto{i}.png")
}

const STAB_FILE: &str = "estab.trf";

/// Entradas extra después del video: una máscara por zona que la necesita (repetida mientras dure el
/// trozo), la marca de agua y los textos. El grafo las numera en ese mismo orden.
fn extra_inputs(work: WorkFiles, length: f64) -> Vec<String> {
    let mut args = Vec::new();
    for i in 0..8 {
        if work.masks & (1 << i) != 0 {
            args.extend(["-loop".to_string(), "1".into(), "-t".into(), seconds(length + 1.0), "-i".into(), mask_file(i)]);
        }
    }
    if work.watermark {
        args.extend(["-i".to_string(), WM_FILE.to_string()]);
    }
    for i in 0..work.texts as usize {
        args.extend(["-i".to_string(), text_file(i)]);
    }
    args
}

/// Grafo de efectos que dependen del cuadro (estabilizar, zonas, recorte, giro, color, marca y textos).
/// Sirve para exportar y para guardar un fotograma. Termina en la etiqueta `[sp]`. `offset` es el
/// segundo del original donde parte la entrada: los textos se prenden en `t + offset`.
fn spatial_graph(edit: &Edit, probe: &Probe, work: WorkFiles, offset: f64) -> Vec<String> {
    let (w, h) = (probe.width, probe.height);
    let mut parts = Vec::new();
    let mut cur = "0:v".to_string();
    let mut input = 1;
    if work.stabilize {
        let smoothing = (5.0 + edit.stabilize.clamp(1.0, 100.0) * 0.55).round() as u32;
        parts.push(format!(
            "[0:v]vidstabtransform=input={STAB_FILE}:smoothing={smoothing}:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.3[st]"
        ));
        cur = "st".into();
    }
    for (i, zone) in edit.zones.iter().enumerate() {
        let (x, y, zw, zh) = px_rect(&zone.rect, w, h);
        let effect = match zone.kind {
            ZoneKind::Blur => format!("gblur=sigma={:.1}", zone_amount(zone.kind, zone.strength, w, h)),
            ZoneKind::Pixel => {
                let side = zone_amount(zone.kind, zone.strength, w, h) as u32;
                format!("pixelize=w={side}:h={side}")
            }
        };
        if work.masks & (1 << i) != 0 {
            parts.push(format!(
                "[{cur}]split[zb{i}][zs{i}];[zs{i}]crop={zw}:{zh}:{x}:{y},{effect},format=yuva444p[ze{i}];\
                 [{input}:v]format=gray,scale={zw}:{zh}[zm{i}];[ze{i}][zm{i}]alphamerge[zf{i}];\
                 [zb{i}][zf{i}]overlay={x}:{y}[z{i}]"
            ));
            input += 1;
        } else {
            parts.push(format!(
                "[{cur}]split[zb{i}][zs{i}];[zs{i}]crop={zw}:{zh}:{x}:{y},{effect}[zf{i}];[zb{i}][zf{i}]overlay={x}:{y}[z{i}]"
            ));
        }
        cur = format!("z{i}");
    }
    let mut chain: Vec<String> = Vec::new();
    if let Some(crop) = &edit.crop {
        let (x, y, cw, ch) = px_rect(crop, w, h);
        chain.push(format!("crop={cw}:{ch}:{x}:{y}"));
    }
    match edit.rotate % 360 {
        90 => chain.push("transpose=clock".into()),
        180 => chain.push("hflip,vflip".into()),
        270 => chain.push("transpose=cclock".into()),
        _ => {}
    }
    if edit.flip_h {
        chain.push("hflip".into());
    }
    if edit.flip_v {
        chain.push("vflip".into());
    }
    if work.lut {
        chain.push(format!("lut3d=file={LUT_FILE}:interp=tetrahedral"));
    }
    if chain.is_empty() {
        chain.push("null".into());
    }
    let texts: Vec<&TimedText> = edit.texts.iter().take(work.texts as usize).collect();
    if !work.watermark && texts.is_empty() {
        parts.push(format!("[{cur}]{}[sp]", chain.join(",")));
        return parts;
    }
    let (fw, fh) = framed_size(edit, probe);
    parts.push(format!("[{cur}]{}[base]", chain.join(",")));
    cur = "base".into();
    if work.watermark {
        let out = if texts.is_empty() { "sp" } else { "wmo" };
        parts.push(format!("[{input}:v]scale={fw}:{fh},format=rgba[wm];[{cur}][wm]overlay=0:0:format=auto[{out}]"));
        input += 1;
        cur = out.into();
    }
    for (i, text) in texts.iter().enumerate() {
        let out = if i + 1 == texts.len() { "sp".to_string() } else { format!("tx{i}o") };
        parts.push(format!(
            "[{input}:v]scale={fw}:{fh},format=rgba[tx{i}];[{cur}][tx{i}]overlay=0:0:format=auto:enable='between(t,{:.3},{:.3})'[{out}]",
            text.start - offset,
            text.end - offset
        ));
        input += 1;
        cur = out;
    }
    parts
}

fn atempo_chain(speed: f64) -> Vec<String> {
    let mut rest = speed;
    let mut out = Vec::new();
    while rest > 2.0 {
        out.push("atempo=2".to_string());
        rest /= 2.0;
    }
    while rest < 0.5 {
        out.push("atempo=0.5".to_string());
        rest /= 0.5;
    }
    if (rest - 1.0).abs() > 1e-6 {
        out.push(format!("atempo={rest:.4}"));
    }
    out
}

/// Fundidos ajustados a la duración del trozo ya acelerado: juntos no pueden pasar del trozo.
fn fades(edit: &Edit, out_duration: f64) -> (f64, f64) {
    let fade_in = edit.fade_in.min(out_duration);
    let fade_out = edit.fade_out.min((out_duration - fade_in).max(0.0));
    (fade_in, fade_out)
}

/// Desde esta velocidad el trozo va sin sonido (4× y 8×).
pub const SILENT_FROM: f64 = 3.0;
/// Velocidad máxima de un trozo (la general llega a 4×).
pub const SEG_MAX_SPEED: f64 = 8.0;

/// Filtros de audio: velocidad, volumen, normalizar y fundidos.
fn audio_filters(edit: &Edit, speed: f64, out_duration: f64) -> Vec<String> {
    let (fade_in, fade_out) = fades(edit, out_duration);
    let mut audio = atempo_chain(speed);
    if speed > SILENT_FROM {
        // Tan rápido el sonido no se entiende: el trozo va en silencio, pero conserva la pista de audio
        // (mismo formato que los demás trozos, para poder unirlos sin recodificar).
        audio.push("volume=0".into());
        return audio;
    }
    if (edit.volume() - 1.0).abs() > 1e-6 {
        audio.push(format!("volume={:.2}", edit.volume()));
    }
    if edit.normalize {
        // loudnorm sube la muestra a 192 kHz: se vuelve a 48 kHz.
        audio.push("loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000".into());
    }
    if fade_in > 0.0 {
        audio.push(format!("afade=t=in:st=0:d={fade_in:.3}"));
    }
    if fade_out > 0.0 {
        audio.push(format!("afade=t=out:st={:.3}:d={fade_out:.3}", out_duration - fade_out));
    }
    audio
}

/// Pasada de detección de la estabilización: escribe `estab.trf` en la carpeta de trabajo.
pub fn detect_args(input: &Path, segment: &Segment) -> Vec<String> {
    let mut args = base_input(segment, input);
    args.extend([
        "-map".to_string(),
        "0:v:0".into(),
        "-vf".into(),
        format!("vidstabdetect=shakiness=8:accuracy=15:result={STAB_FILE}"),
        "-f".into(),
        "null".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
        "NUL".into(),
    ]);
    args
}

fn base_input(segment: &Segment, input: &Path) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-y".into(),
        "-ss".into(),
        seconds(segment.start),
        "-to".into(),
        seconds(segment.end),
        "-i".into(),
        input.to_string_lossy().to_string(),
    ]
}

/// Argumentos de FFmpeg para un trozo. Los archivos auxiliares (marca, LUT, subtítulos) se leen con
/// nombre relativo: FFmpeg corre con la carpeta de trabajo como directorio actual.
pub fn export_args<'a>(
    input: &Path,
    segment: &Segment,
    output: &Path,
    opts: &ExportOptions,
    probe: &Probe,
    work: WorkFiles,
    enc: impl Into<Enc<'a>>,
) -> Result<Vec<String>, String> {
    let enc: Enc = enc.into();
    let h264 = enc.h264;
    if !(segment.start.is_finite() && segment.end.is_finite()) || segment.end - segment.start < MIN_SEGMENT {
        return Err(format!("trozo inválido: {:.3} → {:.3}", segment.start, segment.end));
    }
    let edit = &opts.edit;
    edit.validate()?;
    let speed = edit.speed_of(segment);
    if !(0.25..=SEG_MAX_SPEED).contains(&speed) {
        return Err("la velocidad de un trozo va de 0,25× a 8×".into());
    }
    let out_duration = (segment.end - segment.start) / speed;
    let mut args = base_input(segment, input);
    if opts.mode == Mode::Audio {
        if !probe.has_audio {
            return Err("este video no tiene audio".into());
        }
        if edit.mute {
            return Err("el audio está quitado: desmarca «quitar el audio» para guardarlo".into());
        }
        args.extend(["-map", "0:a:0", "-vn"].map(String::from));
        let audio = audio_filters(edit, speed, out_duration);
        if !audio.is_empty() {
            args.extend(["-af".to_string(), audio.join(",")]);
        }
        args.extend(["-c:a", "libmp3lame", "-q:a", "2"].map(String::from));
    } else if opts.mode == Mode::Copy {
        if edit.needs_encode() || (speed - 1.0).abs() > 1e-6 {
            return Err("el modo rápido no recodifica: para aplicar efectos usa «Para X»".into());
        }
        args.extend(["-map", "0:v?"].map(String::from));
        if !edit.mute {
            args.extend(["-map", "0:a?"].map(String::from));
        }
        args.extend(["-c", "copy", "-avoid_negative_ts", "make_zero"].map(String::from));
    } else {
        args.extend(extra_inputs(work, segment.end - segment.start));
        let (fade_in, fade_out) = fades(edit, out_duration);
        let mut graph = spatial_graph(edit, probe, work, segment.start);
        let long = if opts.mode == Mode::Gif { 480 } else { enc.max_side.or(opts.max_side).unwrap_or(1920) };
        let mut tail = vec![format!(
            "scale='min({long},iw)':'min({long},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos"
        )];
        if work.subtitles {
            tail.push(format!("setpts=PTS+{:.3}/TB,subtitles=filename={SRT_FILE},setpts=PTS-STARTPTS", segment.start));
        }
        if (speed - 1.0).abs() > 1e-6 {
            tail.push(format!("setpts=PTS/{speed:.4}"));
            if speed < 1.0 && edit.smooth_slow && opts.mode != Mode::Gif {
                let fps = probe.fps.clamp(1.0, 60.0);
                tail.push(format!("minterpolate=fps={fps:.3}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1"));
            }
        }
        if fade_in > 0.0 {
            tail.push(format!("fade=t=in:st=0:d={fade_in:.3}"));
        }
        if fade_out > 0.0 {
            tail.push(format!("fade=t=out:st={:.3}:d={fade_out:.3}", out_duration - fade_out));
        }
        if opts.mode == Mode::Gif {
            tail.push("fps=15".into());
            graph.push(format!(
                "[sp]{},split[ga][gb];[ga]palettegen=stats_mode=diff[gp];[gb][gp]paletteuse=dither=bayer:bayer_scale=4[vout]",
                tail.join(",")
            ));
        } else {
            tail.push("format=yuv420p".into());
            graph.push(format!("[sp]{}[vout]", tail.join(",")));
        }
        args.extend(["-filter_complex".to_string(), graph.join(";"), "-map".into(), "[vout]".into()]);
        match opts.mode {
            Mode::Gif => args.extend(["-an", "-loop", "0"].map(String::from)),
            _ => {
                args.extend(["-fpsmax", "60", "-c:v"].map(String::from));
                args.push(h264.to_string());
                match (enc.video_k, h264 == "libx264") {
                    (Some(k), true) => {
                        args.extend(["-preset", "medium", "-profile:v", "high", "-b:v"].map(String::from));
                        args.push(format!("{k}k"));
                        if enc.pass > 0 {
                            args.extend(["-pass".to_string(), enc.pass.to_string(), "-passlogfile".into(), "pase".into()]);
                        }
                    }
                    (Some(k), false) => args.extend(["-b:v".to_string(), format!("{k}k")]),
                    (None, true) => {
                        let crf = opts.crf.unwrap_or(20).clamp(12, 35);
                        let preset = if crf < 20 { "medium" } else { "veryfast" };
                        args.extend(["-preset", preset, "-crf"].map(String::from));
                        args.push(crf.to_string());
                        args.extend(["-profile:v", "high"].map(String::from));
                    }
                    (None, false) => args.extend(["-b:v", "8M"].map(String::from)),
                }
                if enc.pass == 1 {
                    // Primera pasada: solo mide el video, no escribe nada.
                    args.extend(["-an", "-f", "null", "-progress", "pipe:1", "-nostats", "NUL"].map(String::from));
                    return Ok(args);
                }
                if probe.has_audio && !edit.mute {
                    let audio = audio_filters(edit, speed, out_duration);
                    args.extend(["-map", "0:a:0"].map(String::from));
                    if !audio.is_empty() {
                        args.extend(["-af".to_string(), audio.join(",")]);
                    }
                    args.extend(["-c:a".to_string(), "aac".into(), "-b:a".into(), format!("{AUDIO_K}k")]);
                } else {
                    args.push("-an".into());
                }
                args.extend(["-movflags", "+faststart"].map(String::from));
            }
        }
    }
    args.extend(["-progress", "pipe:1", "-nostats"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    Ok(args)
}

/// Fracción avanzada a partir de una línea de `-progress` (`out_time_us=…`). FFmpeg también escribe
/// `out_time_ms`, que pese al nombre viene en microsegundos.
pub fn progress_fraction(line: &str, duration: f64) -> Option<f64> {
    let value = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="))?;
    let micros: f64 = value.trim().parse().ok()?;
    if duration <= 0.0 {
        return None;
    }
    Some((micros / 1_000_000.0 / duration).clamp(0.0, 1.0))
}

/// Tope mientras FFmpeg corre: el 100 % lo marca solo `run_keep` cuando termina bien.
pub const RUNNING_MAX: f64 = 0.99;

/// Filtra el avance de una etapa para que la barra nunca retroceda. Al partir, FFmpeg a veces informa
/// un `out_time` inflado (sobre todo con `-ss` o filtros de audio) y después uno menor: se ignora lo
/// que baja y lo que no avanza, y nada pasa de `RUNNING_MAX` hasta que el proceso termina.
#[derive(Default)]
pub struct Monotonic {
    best: f64,
}

impl Monotonic {
    pub fn feed(&mut self, fraction: f64) -> Option<f64> {
        let fraction = fraction.clamp(0.0, RUNNING_MAX);
        (fraction > self.best).then(|| {
            self.best = fraction;
            fraction
        })
    }
}

/// Un nombre que escribió el usuario, sin los caracteres que Windows no acepta en un archivo.
pub fn clean_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
        .collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    cleaned.trim_matches(['.', ' ']).chars().take(80).collect()
}

fn ext_for(input: &Path, mode: Mode) -> String {
    match mode {
        Mode::Copy => input.extension().and_then(|value| value.to_str()).unwrap_or("mp4").to_lowercase(),
        Mode::X => "mp4".to_string(),
        Mode::Gif => "gif".to_string(),
        Mode::Audio => "mp3".to_string(),
    }
}

/// «video - Gol.mp4» si el trozo tiene nombre; si no, «video - trozo 01.mp4».
pub fn segment_name(input: &Path, index: usize, segment: &Segment, mode: Mode) -> String {
    let stem = input.file_stem().and_then(|value| value.to_str()).unwrap_or("video");
    let label = segment
        .name
        .as_deref()
        .map(clean_name)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| format!("trozo {:02}", index + 1));
    format!("{stem} - {label}.{}", ext_for(input, mode))
}

/// Pide detener la exportación en curso (si hay una).
pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

fn run(ffmpeg: &Path, args: &[String], cwd: &Path, duration: f64, on_progress: impl FnMut(f64)) -> Result<(), String> {
    run_keep(ffmpeg, args, cwd, duration, on_progress, |_| false).map(|_| ())
}

/// Como `run`, pero devuelve las líneas de stderr para las que `keep` dice que sí.
fn run_keep(
    ffmpeg: &Path,
    args: &[String],
    cwd: &Path,
    duration: f64,
    mut on_progress: impl FnMut(f64),
    keep: fn(&str) -> bool,
) -> Result<Vec<String>, String> {
    let mut child = hidden(ffmpeg)
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("no pude ejecutar FFmpeg: {e}"))?;
    let stderr = child.stderr.take().expect("stderr piped");
    let tail = std::thread::spawn(move || {
        let mut last: VecDeque<String> = VecDeque::new();
        let mut kept = Vec::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if keep(&line) {
                kept.push(line.clone());
            }
            if last.len() == 6 {
                last.pop_front();
            }
            last.push_back(line);
        }
        (last, kept)
    });
    let stdout = child.stdout.take().expect("stdout piped");
    let mut cancelled = false;
    let mut gate = Monotonic::default();
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if CANCEL.load(Ordering::SeqCst) {
            let _ = child.kill();
            cancelled = true;
            break;
        }
        if let Some(fraction) = progress_fraction(&line, duration).and_then(|f| gate.feed(f)) {
            on_progress(fraction);
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let (last, kept) = tail.join().unwrap_or_default();
    if cancelled || CANCEL.load(Ordering::SeqCst) {
        return Err("cancelado".into());
    }
    if status.success() {
        on_progress(1.0);
        Ok(kept)
    } else {
        Err(format!("FFmpeg falló: {}", Vec::from(last).join(" | ")))
    }
}

/// Carpeta temporal con los archivos auxiliares; se borra sola al terminar.
struct WorkDir {
    dir: PathBuf,
    files: WorkFiles,
}

impl WorkDir {
    fn new(edit: &Edit, probe: &Probe) -> Result<Self, String> {
        let seq = WORK_SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("photovisor-video-{}-{seq}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut files = WorkFiles::default();
        for (i, zone) in edit.zones.iter().enumerate().take(8) {
            if zone.needs_mask() {
                let (_, _, zw, zh) = px_rect(&zone.rect, probe.width, probe.height);
                zone_mask(zone.shape, zone.soft, zw, zh)
                    .save(dir.join(mask_file(i)))
                    .map_err(|e| format!("máscara de zona: {e}"))?;
                files.masks |= 1 << i;
            }
        }
        use base64::Engine;
        if let Some(png) = &edit.watermark {
            let bytes = base64::engine::general_purpose::STANDARD.decode(png).map_err(|e| format!("marca de agua: {e}"))?;
            std::fs::write(dir.join(WM_FILE), bytes).map_err(|e| e.to_string())?;
            files.watermark = true;
        }
        for (i, text) in edit.texts.iter().enumerate().take(8) {
            let bytes = base64::engine::general_purpose::STANDARD.decode(&text.png).map_err(|e| format!("texto: {e}"))?;
            std::fs::write(dir.join(text_file(i)), bytes).map_err(|e| e.to_string())?;
            files.texts = i as u8 + 1;
        }
        if let Some(lut) = &edit.lut {
            std::fs::write(dir.join(LUT_FILE), lut).map_err(|e| e.to_string())?;
            files.lut = true;
        }
        if let Some(srt) = &edit.subtitles {
            std::fs::copy(srt, dir.join(SRT_FILE)).map_err(|e| format!("subtítulos: {e}"))?;
            files.subtitles = true;
        }
        Ok(Self { dir, files })
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Exporta los trozos en `out_dir`: uno por archivo o, con `join`, todos en uno.
/// `on_progress(índice, fracción)` avisa el avance del trozo en curso.
pub fn export(
    tools: &Tools,
    input: &Path,
    segments: &[Segment],
    opts: &ExportOptions,
    out_dir: &Path,
    mut on_progress: impl FnMut(usize, f64),
) -> Result<Vec<PathBuf>, String> {
    if segments.is_empty() {
        return Err("no hay trozos marcados".into());
    }
    if opts.join && opts.mode == Mode::Gif {
        return Err("los GIF se exportan uno por trozo".into());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let probe = probe(tools, input)?;
    let work = WorkDir::new(&opts.edit, &probe)?;
    let ffmpeg = PathBuf::from(&tools.ffmpeg);
    let ext = ext_for(input, opts.mode);
    let edit = &opts.edit;
    let video_out = opts.mode == Mode::X;
    let out_len = |s: &Segment| (s.end - s.start) / edit.speed_of(s);
    // Peso objetivo: con unir, los bits se reparten en el total; si no, cada archivo pesa lo pedido.
    let audio = probe.has_audio && !edit.mute;
    let rate_for = |seconds: f64| -> Result<Option<u32>, String> {
        match opts.target_mb.filter(|_| video_out) {
            None => Ok(None),
            Some(mb) => target_video_k(mb, seconds, audio)
                .map(Some)
                .ok_or_else(|| format!("{} dura demasiado para pesar {mb} MB: elige un destino más grande o acorta", fmt_len(seconds))),
        }
    };
    let joined_rate = if opts.join { rate_for(segments.iter().map(out_len).sum())? } else { None };
    let stabilize = video_out && edit.stabilize > 0.0;
    let mut done = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        let output = if opts.join {
            work.dir.join(format!("parte{index:03}.{ext}"))
        } else {
            crate::files::unique_name(out_dir, std::ffi::OsStr::new(&segment_name(input, index, segment, opts.mode)), false)
        };
        let video_k = if opts.join { joined_rate } else { rate_for(out_len(segment))? };
        let two_pass = video_k.is_some() && tools.h264 == "libx264";
        let max_side = video_k.map(|k| side_for_rate(k, opts.max_side.unwrap_or(1920)));
        let passes: Vec<u8> = if two_pass { vec![1, 2] } else { vec![0] };
        let steps = passes.len() + stabilize as usize;
        let duration = out_len(segment);
        let mut step = 0usize;
        let mut report = |fraction: f64, step: usize| on_progress(index, (step as f64 + fraction) / steps as f64);
        let fail = |err: String, output: &Path| {
            let _ = std::fs::remove_file(output);
            if err == "cancelado" { err } else { format!("trozo {}: {err}", index + 1) }
        };
        let mut files = work.files;
        if stabilize {
            let source = segment.end - segment.start;
            run(&ffmpeg, &detect_args(input, segment), &work.dir, source, |f| report(f, 0)).map_err(|e| fail(e, &output))?;
            files.stabilize = true;
            step = 1;
        }
        for pass in passes {
            let enc = Enc { h264: &tools.h264, video_k, pass, max_side };
            let args = export_args(input, segment, &output, opts, &probe, files, enc)?;
            let at = step;
            run(&ffmpeg, &args, &work.dir, duration, |f| report(f, at)).map_err(|e| fail(e, &output))?;
            step += 1;
        }
        done.push(output);
    }
    if !opts.join {
        return Ok(done);
    }
    let stem = input.file_stem().and_then(|value| value.to_str()).unwrap_or("video");
    let list: String = done
        .iter()
        .map(|part| format!("file '{}'\n", part.file_name().unwrap().to_string_lossy()))
        .collect();
    std::fs::write(work.dir.join("lista.txt"), list).map_err(|e| e.to_string())?;
    let output = crate::files::unique_name(out_dir, std::ffi::OsStr::new(&format!("{stem} - unidos.{ext}")), false);
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", "lista.txt", "-c", "copy"]
        .map(String::from)
        .to_vec();
    if ext == "mp4" || ext == "mov" || ext == "m4v" {
        args.extend(["-movflags", "+faststart"].map(String::from));
    }
    args.extend(["-progress", "pipe:1", "-nostats"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    if let Err(err) = run(&ffmpeg, &args, &work.dir, 0.0, |_| {}) {
        let _ = std::fs::remove_file(&output);
        return Err(if err == "cancelado" { err } else { format!("al unir: {err}") });
    }
    Ok(vec![output])
}

/// «video - cuadro 01m02.5s.jpg».
pub fn frame_name(input: &Path, time: f64) -> String {
    let stem = input.file_stem().and_then(|value| value.to_str()).unwrap_or("video");
    let minutes = (time / 60.0).floor();
    format!("{stem} - cuadro {:02}m{:04.1}s.jpg", minutes as u64, time - minutes * 60.0)
}

pub fn frame_args(input: &Path, time: f64, edit: &Edit, probe: &Probe, work: WorkFiles, output: &Path) -> Result<Vec<String>, String> {
    if !time.is_finite() || time < 0.0 {
        return Err("tiempo inválido".into());
    }
    edit.validate()?;
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-ss"].map(String::from).to_vec();
    args.push(seconds(time));
    args.extend(["-i".to_string(), input.to_string_lossy().to_string()]);
    args.extend(extra_inputs(work, 0.0));
    let mut graph = spatial_graph(edit, probe, work, time);
    graph.push("[sp]format=yuvj444p[vout]".into());
    args.extend(["-filter_complex".to_string(), graph.join(";"), "-map".into(), "[vout]".into()]);
    args.extend(["-frames:v", "1", "-q:v", "2", "-update", "1"].map(String::from));
    args.push(output.to_string_lossy().to_string());
    Ok(args)
}

/// Guarda el cuadro del instante `time` como JPG junto al video, con los efectos de cuadro aplicados
/// (zonas, recorte, giro, color y marca). Devuelve la ruta.
pub fn save_frame(tools: &Tools, input: &Path, time: f64, edit: &Edit, out_dir: &Path) -> Result<PathBuf, String> {
    let probe = probe(tools, input)?;
    let mut spatial = edit.clone();
    spatial.subtitles = None;
    let work = WorkDir::new(&spatial, &probe)?;
    let output = crate::files::unique_name(out_dir, std::ffi::OsStr::new(&frame_name(input, time)), false);
    let args = frame_args(input, time.min((probe.duration - 0.05).max(0.0)), &spatial, &probe, work.files, &output)?;
    let out = hidden(Path::new(&tools.ffmpeg)).args(&args).current_dir(&work.dir).output().map_err(|e| e.to_string())?;
    if !out.status.success() || !output.is_file() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("no pude guardar el cuadro: {}", err.lines().last().unwrap_or("").trim()));
    }
    Ok(output)
}

/// Un cuadro por cada tramo del video, buscados por separado (búsqueda rápida al keyframe) y puestos
/// en fila. Así siempre salen `count` cuadros, aunque el video sea corto o tenga pocos keyframes.
pub fn strip_args(input: &Path, probe: &Probe, count: u32, height: u32) -> Vec<String> {
    let duration = probe.duration.max(0.1);
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-v", "error"].map(String::from).to_vec();
    let mut graph = Vec::new();
    for i in 0..count {
        let t = duration * (i as f64 + 0.5) / count as f64;
        args.extend(["-noaccurate_seek".to_string(), "-ss".into(), seconds(t), "-i".into(), input.to_string_lossy().to_string()]);
        // Cada búsqueda deja su cuadro con otro tiempo: se llevan a 0 para que hstack los junte.
        graph.push(format!("[{i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=-2:{height},setsar=1[s{i}]"));
    }
    let labels: String = (0..count).map(|i| format!("[s{i}]")).collect();
    graph.push(format!("{labels}hstack=inputs={count},format=yuvj420p[strip]"));
    args.extend([
        "-filter_complex".to_string(),
        graph.join(";"),
        "-map".into(),
        "[strip]".into(),
        "-frames:v".into(),
        "1".into(),
        "-an".into(),
        "-f".into(),
        "image2pipe".into(),
        "-c:v".into(),
        "mjpeg".into(),
        "-q:v".into(),
        "5".into(),
        "pipe:1".into(),
    ]);
    args
}

/// Tira de `count` cuadros (JPG) para la línea de tiempo. Solo decodifica keyframes: es rápida.
pub fn strip(tools: &Tools, input: &Path, count: u32, height: u32) -> Result<Vec<u8>, String> {
    let probe = probe(tools, input)?;
    let mut child = hidden(Path::new(&tools.ffmpeg))
        .args(strip_args(input, &probe, count.clamp(4, 60), height.clamp(24, 120)))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    child.stdout.take().expect("stdout piped").read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let _ = child.wait();
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return Err("no pude sacar la tira de cuadros".into());
    }
    Ok(bytes)
}

/// En qué segundo se saca la miniatura: al 10 % del video, para saltarse el negro del primer cuadro.
/// Con un video de menos de un segundo se queda en el inicio.
pub fn poster_time(duration: f64) -> f64 {
    if duration.is_finite() && duration >= 1.0 { duration * 0.1 } else { 0.0 }
}

/// Un cuadro como JPG que cabe en `edge`×`edge` (sin agrandar). Busca al keyframe más cercano: es rápido.
pub fn poster_args(input: &Path, time: f64, edge: u32) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-v", "error", "-noaccurate_seek", "-ss"].map(String::from).to_vec();
    args.extend([seconds(time), "-i".into(), input.to_string_lossy().to_string()]);
    args.extend([
        "-frames:v".to_string(),
        "1".into(),
        "-an".into(),
        "-vf".into(),
        format!("scale='min(iw,{edge})':'min(ih,{edge})':force_original_aspect_ratio=decrease,setsar=1,format=yuvj420p"),
        "-f".into(),
        "image2pipe".into(),
        "-c:v".into(),
        "mjpeg".into(),
        "-q:v".into(),
        "4".into(),
        "pipe:1".into(),
    ]);
    args
}

/// FFmpeg y ffprobe para las miniaturas, buscados una sola vez (sin `-version` ni `-encoders`, que son lentos).
fn poster_tools() -> Option<&'static (PathBuf, PathBuf)> {
    static TOOLS: std::sync::OnceLock<Option<(PathBuf, PathBuf)>> = std::sync::OnceLock::new();
    TOOLS
        .get_or_init(|| {
            let ffmpeg = locate_ffmpeg()?;
            let ffprobe = locate_ffprobe(&ffmpeg)?;
            Some((ffmpeg, ffprobe))
        })
        .as_ref()
}

fn run_jpeg(program: &Path, args: &[String]) -> Option<Vec<u8>> {
    let out = hidden(program).args(args).stderr(Stdio::null()).output().ok()?;
    let bytes = out.stdout;
    (bytes.len() > 4 && bytes[0] == 0xFF && bytes[1] == 0xD8).then_some(bytes)
}

/// Miniatura de un video con FFmpeg, del tamaño pedido. `None` si no hay FFmpeg o no pudo leerlo
/// (entonces se usa la de Windows).
pub fn poster(input: &Path, edge: u32) -> Option<Vec<u8>> {
    let (ffmpeg, ffprobe) = poster_tools()?;
    let duration = hidden(ffprobe)
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1"])
        .arg(input)
        .stderr(Stdio::null())
        .output()
        .ok()
        .and_then(|out| String::from_utf8_lossy(&out.stdout).trim().parse::<f64>().ok())
        .unwrap_or(0.0);
    let time = poster_time(duration);
    run_jpeg(ffmpeg, &poster_args(input, time, edge)).or_else(|| {
        // Algunos archivos no permiten buscar: se prueba con el primer cuadro.
        (time > 0.0).then(|| run_jpeg(ffmpeg, &poster_args(input, 0.0, edge))).flatten()
    })
}

/// «2:05» para los mensajes.
fn fmt_len(seconds: f64) -> String {
    let s = seconds.max(0.0).round() as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

/// Cortes sugeridos: cambios de escena (segundos) y silencios (inicio, fin).
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Suggestions {
    pub scenes: Vec<f64>,
    pub silences: Vec<(f64, f64)>,
}

pub fn suggest_args(input: &Path, has_audio: bool, threshold: f64) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-i"].map(String::from).to_vec();
    args.push(input.to_string_lossy().to_string());
    // Se analiza en chico: el cambio de escena no necesita detalle y así va mucho más rápido.
    args.extend([
        "-map".to_string(),
        "0:v:0".into(),
        "-vf".into(),
        format!("scale=192:-2,select='gt(scene,{threshold:.2})',showinfo"),
    ]);
    if has_audio {
        args.extend(["-map", "0:a:0", "-af", "silencedetect=n=-35dB:d=0.6"].map(String::from));
    }
    args.extend(["-f", "null", "-progress", "pipe:1", "-nostats", "NUL"].map(String::from));
    args
}

fn suggest_line(line: &str) -> bool {
    (line.contains("Parsed_showinfo") && line.contains("pts_time:")) || line.contains("silence_start:") || line.contains("silence_end:")
}

fn number_after(line: &str, key: &str) -> Option<f64> {
    let rest = &line[line.find(key)? + key.len()..];
    let token: String = rest.trim_start().chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();
    token.parse().ok()
}

/// Lee las líneas de `showinfo` y `silencedetect`. Un silencio que no termina llega hasta `duration`.
pub fn parse_suggestions(lines: &[String], duration: f64) -> Suggestions {
    let mut out = Suggestions::default();
    let mut open: Option<f64> = None;
    for line in lines {
        if line.contains("Parsed_showinfo") {
            if let Some(t) = number_after(line, "pts_time:") {
                if t > 0.3 && out.scenes.last().is_none_or(|last| t - last > 0.5) {
                    out.scenes.push(t);
                }
            }
        } else if let Some(t) = number_after(line, "silence_start:") {
            open = Some(t.max(0.0));
        } else if let Some(t) = number_after(line, "silence_end:") {
            out.silences.push((open.take().unwrap_or(0.0), t));
        }
    }
    if let Some(start) = open {
        out.silences.push((start, duration));
    }
    out
}

/// Recorre el video entero buscando cambios de escena y silencios. Avisa el avance y se puede cancelar.
pub fn suggest(tools: &Tools, input: &Path, threshold: f64, on_progress: impl FnMut(f64)) -> Result<Suggestions, String> {
    CANCEL.store(false, Ordering::SeqCst);
    let probe = probe(tools, input)?;
    let args = suggest_args(input, probe.has_audio, threshold.clamp(0.1, 0.9));
    let cwd = input.parent().unwrap_or(Path::new("."));
    let lines = run_keep(Path::new(&tools.ffmpeg), &args, cwd, probe.duration, on_progress, suggest_line)?;
    Ok(parse_suggestions(&lines, probe.duration))
}

/// Nombre de la copia de vista previa: cambia si el video cambia.
pub fn preview_name(input: &Path, mtime: u64) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.to_string_lossy().to_lowercase().as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}_{mtime}.mp4")
}

/// Solo nombres que hizo `preview_name` (para servirlos sin dejar pasar rutas).
pub fn is_preview_name(name: &str) -> bool {
    name.strip_suffix(".mp4")
        .is_some_and(|stem| !stem.is_empty() && stem.chars().all(|c| c.is_ascii_hexdigit() || c == '_'))
}

pub fn preview_args(input: &Path, has_audio: bool, output: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(input.to_string_lossy().to_string());
    args.extend(["-map", "0:v:0"].map(String::from));
    if has_audio {
        args.extend(["-map", "0:a:0"].map(String::from));
    }
    // 720p liviano, con un keyframe cada medio segundo para que buscar sea instantáneo.
    args.extend(
        [
            "-vf",
            "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "26",
            "-g",
            "15",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
        ]
        .map(String::from),
    );
    args.push(output.to_string_lossy().to_string());
    args
}

/// Copia de vista previa (H.264 720p) para videos que WebView2 no reproduce. Queda en `dir`; se
/// guardan las 6 más recientes. Devuelve el nombre del archivo.
pub fn make_preview(tools: &Tools, input: &Path, mtime: u64, dir: &Path, on_progress: impl FnMut(f64)) -> Result<String, String> {
    let name = preview_name(input, mtime);
    let output = dir.join(&name);
    if output.is_file() {
        crate::cache::touch(&output);
        return Ok(name);
    }
    if !tools.h264.eq("libx264") {
        return Err("para la vista previa hace falta un FFmpeg con libx264".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    CANCEL.store(false, Ordering::SeqCst);
    let probe = probe(tools, input)?;
    let partial = dir.join(format!("{name}.part.mp4"));
    let args = preview_args(input, probe.has_audio, &partial);
    if let Err(err) = run(Path::new(&tools.ffmpeg), &args, dir, probe.duration, on_progress) {
        let _ = std::fs::remove_file(&partial);
        return Err(err);
    }
    std::fs::rename(&partial, &output).map_err(|e| e.to_string())?;
    // Limpieza: solo las 6 copias más recientes.
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut found: Vec<(std::time::SystemTime, PathBuf)> = entries
            .flatten()
            .filter(|e| e.file_name().to_str().is_some_and(is_preview_name))
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .collect();
        found.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old) in found.into_iter().skip(6) {
            let _ = std::fs::remove_file(old);
        }
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lee_version_y_licencia_de_ffmpeg() {
        let gpl = "ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers
built with gcc 16.2.0
configuration: --enable-gpl --enable-version3 --enable-libx264 --enable-libvidstab
libavutil 60.1.100";
        assert_eq!(
            build_info(gpl),
            BuildInfo { version: "9.0.2-full_build-www.gyan.dev".into(), gpl: true, vidstab: true }
        );
        let lgpl = "ffmpeg version 7.1 Copyright (c) 2000-2024
configuration: --enable-shared --enable-libvpx";
        assert_eq!(build_info(lgpl), BuildInfo { version: "7.1".into(), gpl: false, vidstab: false });
        assert_eq!(build_info("").version, "");
    }

    fn seg(start: f64, end: f64) -> Segment {
        Segment { start, end, name: None, speed: None }
    }

    fn probe_hd() -> Probe {
        Probe { duration: 60.0, width: 1920, height: 1080, fps: 30.0, has_audio: true, needs_preview: false }
    }

    fn eo(mode: Mode, join: bool, edit: Edit) -> ExportOptions {
        ExportOptions { mode, join, edit, max_side: None, target_mb: None, crf: None }
    }

    #[test]
    fn audio_volumen_normalizar_y_mp3() {
        let edit = Edit { volume: 1.5, normalize: true, speed: 2.0, ..Edit::default() };
        let joined = args(Mode::Audio, edit.clone(), WorkFiles::default());
        assert!(joined.contains("-map 0:a:0 -vn -af atempo=2.0000,volume=1.50,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000 -c:a libmp3lame -q:a 2"), "{joined}");
        assert!(!joined.contains("filter_complex"));
        let x = args(Mode::X, edit.clone(), WorkFiles::default());
        assert!(x.contains("-af atempo=2.0000,volume=1.50,loudnorm"));
        assert!(Edit { volume: 0.5, ..Edit::default() }.needs_encode());
        assert_eq!(segment_name(Path::new("C:/v/a.mov"), 0, &seg(0.0, 1.0), Mode::Audio), "a - trozo 01.mp3");
        let mute = export_args(Path::new("a"), &seg(0.0, 2.0), Path::new("b"), &opts(Mode::Audio, Edit { mute: true, ..Edit::default() }), &probe_hd(), WorkFiles::default(), "libx264");
        assert!(mute.is_err());
    }

    #[test]
    fn textos_con_tiempo_relativo_al_trozo() {
        let text = |start, end| TimedText { png: String::new(), start, end };
        let edit = Edit { texts: vec![text(2.0, 3.0), text(0.0, 10.0)], ..Edit::default() };
        let work = WorkFiles { watermark: true, texts: 2, ..WorkFiles::default() };
        let joined = args(Mode::X, edit, work);
        assert!(joined.contains("-i marca.png -i texto0.png -i texto1.png -filter_complex"), "{joined}");
        assert!(joined.contains("[base][wm]overlay=0:0:format=auto[wmo]"));
        assert!(joined.contains("[2:v]scale=1920:1080,format=rgba[tx0];[wmo][tx0]overlay=0:0:format=auto:enable='between(t,0.500,1.500)'[tx0o]"));
        assert!(joined.contains("[tx0o][tx1]overlay=0:0:format=auto:enable='between(t,-1.500,8.500)'[sp]"));
    }

    #[test]
    fn camara_lenta_por_trozo() {
        let slow = Segment { speed: Some(0.5), ..seg(1.5, 4.5) };
        let edit = Edit { speed: 2.0, smooth_slow: true, ..Edit::default() };
        assert_eq!(edit.speed_of(&slow), 0.5);
        assert_eq!(edit.speed_of(&seg(0.0, 1.0)), 2.0);
        let joined = export_args(Path::new("a.mp4"), &slow, Path::new("b"), &opts(Mode::X, edit), &probe_hd(), WorkFiles::default(), "libx264")
            .unwrap()
            .join(" ");
        assert!(joined.contains("setpts=PTS/0.5000,minterpolate=fps=30.000:mi_mode=mci"), "{joined}");
        assert!(joined.contains("-af atempo=0.5000"));
        let copy = export_args(Path::new("a.mp4"), &slow, Path::new("b"), &opts(Mode::Copy, Edit::default()), &probe_hd(), WorkFiles::default(), "libx264");
        assert!(copy.is_err());
    }

    #[test]
    fn peso_objetivo_dos_pasadas_y_menos_pixeles() {
        // 15 MB en 60 s: ~1886 kbit/s de video.
        let k = target_video_k(15.0, 60.0, true).unwrap();
        assert!((1850..1900).contains(&k), "{k}");
        assert_eq!(target_video_k(1.0, 600.0, true), None);
        assert_eq!(side_for_rate(k, 1920), 1280);
        assert_eq!(side_for_rate(400, 1920), 640);
        assert_eq!(side_for_rate(5000, 1280), 1280);
        let o = opts(Mode::X, Edit::default());
        let enc = |pass| Enc { h264: "libx264", video_k: Some(900), pass, max_side: Some(854) };
        let one = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b.mp4"), &o, &probe_hd(), WorkFiles::default(), enc(1)).unwrap().join(" ");
        assert!(one.contains("scale='min(854,iw)'"));
        assert!(one.contains("-preset medium -profile:v high -b:v 900k -pass 1 -passlogfile pase -an -f null"), "{one}");
        assert!(one.ends_with("NUL") && !one.contains("b.mp4"));
        let two = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b.mp4"), &o, &probe_hd(), WorkFiles::default(), enc(2)).unwrap().join(" ");
        assert!(two.contains("-b:v 900k -pass 2 -passlogfile pase -map 0:a:0") && two.ends_with("b.mp4"));
        let best = ExportOptions { crf: Some(18), max_side: Some(4096), ..o };
        let joined = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b.mp4"), &best, &probe_hd(), WorkFiles::default(), "libx264").unwrap().join(" ");
        assert!(joined.contains("scale='min(4096,iw)'") && joined.contains("-preset medium -crf 18"));
    }

    #[test]
    fn estabilizar_va_primero() {
        let edit = Edit { stabilize: 100.0, rotate: 90, ..Edit::default() };
        let work = WorkFiles { stabilize: true, ..WorkFiles::default() };
        let joined = args(Mode::X, edit, work);
        assert!(joined.contains("[0:v]vidstabtransform=input=estab.trf:smoothing=60:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.3[st];[st]transpose=clock[sp]"), "{joined}");
        let detect = detect_args(Path::new("a.mp4"), &seg(1.0, 2.0)).join(" ");
        assert!(detect.contains("-ss 1.000 -to 2.000 -i a.mp4 -map 0:v:0 -vf vidstabdetect=shakiness=8:accuracy=15:result=estab.trf -f null"));
    }

    #[test]
    fn sugerencias_de_escena_y_silencio() {
        let lines: Vec<String> = [
            "[Parsed_showinfo_2 @ 0000] n:   0 pts:  48048 pts_time:0.1 duration: 1001",
            "[Parsed_showinfo_2 @ 0000] n:   1 pts: 192192 pts_time:4.004 duration: 1001",
            "[Parsed_showinfo_2 @ 0000] n:   2 pts: 200000 pts_time:4.2 duration: 1001",
            "[silencedetect @ 0000] silence_start: 1.5",
            "[silencedetect @ 0000] silence_end: 2.75 | silence_duration: 1.25",
            "[Parsed_showinfo_2 @ 0000] n:   3 pts: 900000 pts_time:9.5",
            "[silencedetect @ 0000] silence_start: 11",
        ]
        .map(String::from)
        .to_vec();
        assert!(lines.iter().all(|l| suggest_line(l)));
        assert!(!suggest_line("[Parsed_showinfo_2 @ 0000] color_range:tv"));
        let found = parse_suggestions(&lines, 12.0);
        assert_eq!(found.scenes, vec![4.004, 9.5]);
        assert_eq!(found.silences, vec![(1.5, 2.75), (11.0, 12.0)]);
        let a = suggest_args(Path::new("a.mp4"), true, 0.3).join(" ");
        assert!(a.contains("-vf scale=192:-2,select='gt(scene,0.30)',showinfo -map 0:a:0 -af silencedetect=n=-35dB:d=0.6 -f null"));
        assert!(!suggest_args(Path::new("a.mp4"), false, 0.3).join(" ").contains("silencedetect"));
    }

    #[test]
    fn vista_previa_para_lo_que_webview_no_reproduce() {
        assert!(web_playable("h264", "yuv420p") && web_playable("vp9", ""));
        assert!(!web_playable("hevc", "yuv420p") && !web_playable("h264", "yuv420p10le"));
        let name = preview_name(Path::new("C:/V/a.mkv"), 42);
        assert!(name.ends_with("_42.mp4") && is_preview_name(&name));
        assert_eq!(name, preview_name(Path::new("c:/v/A.MKV"), 42));
        for bad in ["../x.mp4", "a.mp4.part.mp4", ".mp4", "abc.exe"] {
            assert!(!is_preview_name(bad), "{bad}");
        }
        let a = preview_args(Path::new("a.mkv"), true, Path::new("o.mp4")).join(" ");
        assert!(a.contains("-map 0:v:0 -map 0:a:0") && a.contains("-g 15") && a.ends_with("o.mp4"));
        let json = r#"{"streams":[{"codec_type":"video","codec_name":"hevc","pix_fmt":"yuv420p","width":8,"height":8}],"format":{"duration":"1"}}"#;
        assert!(parse_probe(json).unwrap().needs_preview);
    }

    fn opts(mode: Mode, edit: Edit) -> ExportOptions {
        eo(mode, false, edit)
    }

    fn args(mode: Mode, edit: Edit, work: WorkFiles) -> String {
        export_args(Path::new("C:/v/a.mov"), &seg(1.5, 4.5), Path::new("C:/v/out"), &opts(mode, edit), &probe_hd(), work, "libx264")
            .unwrap()
            .join(" ")
    }

    #[test]
    fn copy_no_recodifica_y_corta_antes_de_abrir() {
        let joined = args(Mode::Copy, Edit::default(), WorkFiles::default());
        assert!(joined.starts_with("-hide_banner -nostdin -y -ss 1.500 -to 4.500 -i C:/v/a.mov"));
        assert!(joined.contains("-map 0:v? -map 0:a? -c copy"));
        assert!(!joined.contains("-c:v") && !joined.contains("filter_complex"));
        assert!(joined.ends_with("C:/v/out"));
    }

    #[test]
    fn copy_puede_quitar_el_audio_pero_no_efectos() {
        let muted = args(Mode::Copy, Edit { mute: true, ..Edit::default() }, WorkFiles::default());
        assert!(!muted.contains("0:a"));
        let rotated = Edit { rotate: 90, ..Edit::default() };
        let err = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b"), &opts(Mode::Copy, rotated), &probe_hd(), WorkFiles::default(), "libx264");
        assert!(err.unwrap_err().contains("Para X"));
    }

    #[test]
    fn modo_x_basico() {
        let joined = args(Mode::X, Edit::default(), WorkFiles::default());
        assert!(joined.contains("-filter_complex [0:v]null[sp];[sp]scale='min(1920,iw)'"));
        assert!(joined.contains("format=yuv420p[vout] -map [vout] -fpsmax 60 -c:v libx264 -preset veryfast -crf 20"));
        assert!(joined.contains("-map 0:a:0 -c:a aac -b:a 128k -movflags +faststart"));
        let mf = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b"), &opts(Mode::X, Edit::default()), &probe_hd(), WorkFiles::default(), "h264_mf")
            .unwrap()
            .join(" ");
        assert!(mf.contains("-c:v h264_mf -b:v 8M") && !mf.contains("-crf"));
    }

    #[test]
    fn sin_pista_de_audio_no_se_mapea() {
        let probe = Probe { has_audio: false, ..probe_hd() };
        let joined = export_args(Path::new("a.mp4"), &seg(0.0, 2.0), Path::new("b"), &opts(Mode::X, Edit::default()), &probe, WorkFiles::default(), "libx264")
            .unwrap()
            .join(" ");
        assert!(joined.contains(" -an ") && !joined.contains("0:a"));
    }

    #[test]
    fn giro_volteo_y_recorte_en_pixeles_pares() {
        let edit = Edit {
            rotate: 90,
            flip_h: true,
            crop: Some(Rect { x: 0.25, y: 0.0, w: 0.5, h: 1.0 }),
            ..Edit::default()
        };
        let joined = args(Mode::X, edit.clone(), WorkFiles::default());
        assert!(joined.contains("[0:v]crop=960:1080:480:0,transpose=clock,hflip[sp]"), "{joined}");
        assert_eq!(framed_size(&edit, &probe_hd()), (1080, 960));
        assert_eq!(px_rect(&Rect { x: 0.333, y: 0.333, w: 0.333, h: 0.333 }, 1001, 999), (332, 332, 334, 332));
    }

    #[test]
    fn zonas_de_difuminado_y_pixelado() {
        let edit = Edit {
            zones: vec![
                Zone { rect: Rect { x: 0.0, y: 0.0, w: 0.5, h: 0.5 }, kind: ZoneKind::Blur, strength: 50.0, shape: ZoneShape::Rect, soft: 0.0 },
                Zone { rect: Rect { x: 0.5, y: 0.5, w: 0.25, h: 0.25 }, kind: ZoneKind::Pixel, strength: 100.0, shape: ZoneShape::Rect, soft: 0.0 },
            ],
            ..Edit::default()
        };
        let joined = args(Mode::X, edit, WorkFiles::default());
        assert!(joined.contains("[0:v]split[zb0][zs0];[zs0]crop=960:540:0:0,gblur=sigma=21.6[zf0];[zb0][zf0]overlay=0:0[z0]"), "{joined}");
        assert!(joined.contains("[z0]split[zb1][zs1];[zs1]crop=480:270:960:540,pixelize=w=65:h=65[zf1];[zb1][zf1]overlay=960:540[z1]"));
        assert!(joined.contains("[z1]null[sp]"));
    }

    #[test]
    fn zonas_ovaladas_o_suaves_usan_mascara_y_corren_el_indice_de_la_marca() {
        let zone = |shape, soft| Zone { rect: Rect { x: 0.0, y: 0.0, w: 0.5, h: 0.5 }, kind: ZoneKind::Blur, strength: 50.0, shape, soft };
        let edit = Edit { zones: vec![zone(ZoneShape::Rect, 0.0), zone(ZoneShape::Ellipse, 30.0)], ..Edit::default() };
        assert!(!edit.zones[0].needs_mask() && edit.zones[1].needs_mask());
        let work = WorkFiles { watermark: true, masks: 0b10, ..WorkFiles::default() };
        let joined = export_args(Path::new("a.mp4"), &seg(1.0, 3.0), Path::new("b"), &opts(Mode::X, edit), &probe_hd(), work, "libx264")
            .unwrap()
            .join(" ");
        assert!(joined.contains("-i a.mp4 -loop 1 -t 3.000 -i zona1.png -i marca.png -filter_complex"), "{joined}");
        assert!(joined.contains("[zb0][zf0]overlay=0:0[z0]"));
        assert!(joined.contains("gblur=sigma=21.6,format=yuva444p[ze1];[1:v]format=gray,scale=960:540[zm1];[ze1][zm1]alphamerge[zf1]"));
        assert!(joined.contains("[2:v]scale=1920:1080,format=rgba[wm]"));
    }

    #[test]
    fn opacidad_de_la_zona_segun_forma_y_borde() {
        assert_eq!(zone_alpha(ZoneShape::Rect, 0.0, 0.99, 0.99), 1.0);
        assert_eq!(zone_alpha(ZoneShape::Ellipse, 0.0, 0.8, 0.8), 0.0);
        assert_eq!(zone_alpha(ZoneShape::Ellipse, 0.0, 0.0, 0.0), 1.0);
        let soft = zone_alpha(ZoneShape::Ellipse, 100.0, 0.75, 0.0);
        assert!((soft - 0.5).abs() < 1e-9, "{soft}");
        let mask = zone_mask(ZoneShape::Ellipse, 50.0, 40, 20);
        assert_eq!(mask.dimensions(), (40, 20));
        assert_eq!(mask.get_pixel(20, 10)[0], 255);
        assert_eq!(mask.get_pixel(0, 0)[0], 0);
    }

    #[test]
    fn marca_de_agua_color_y_subtitulos_desde_la_carpeta_de_trabajo() {
        let edit = Edit { rotate: 270, ..Edit::default() };
        let work = WorkFiles { watermark: true, lut: true, subtitles: true, ..WorkFiles::default() };
        let joined = args(Mode::X, edit, work);
        assert!(joined.contains("-i C:/v/a.mov -i marca.png -filter_complex"));
        assert!(joined.contains("[0:v]transpose=cclock,lut3d=file=look.cube:interp=tetrahedral[base]"));
        assert!(joined.contains("[1:v]scale=1080:1920,format=rgba[wm];[base][wm]overlay=0:0:format=auto[sp]"));
        assert!(joined.contains("setpts=PTS+1.500/TB,subtitles=filename=subtitulos.srt,setpts=PTS-STARTPTS"));
    }

    #[test]
    fn velocidad_y_fundidos_en_video_y_audio() {
        let edit = Edit { speed: 3.0, fade_in: 0.5, fade_out: 0.5, ..Edit::default() };
        let joined = args(Mode::X, edit, WorkFiles::default());
        assert!(joined.contains("setpts=PTS/3.0000,fade=t=in:st=0:d=0.500,fade=t=out:st=0.500:d=0.500"), "{joined}");
        assert!(joined.contains("-af atempo=2,atempo=1.5000,afade=t=in:st=0:d=0.500,afade=t=out:st=0.500:d=0.500"));
        assert_eq!(atempo_chain(0.25), vec!["atempo=0.5", "atempo=0.5000"]);
        assert_eq!(atempo_chain(4.0), vec!["atempo=2", "atempo=2.0000"]);
        assert!(atempo_chain(1.0).is_empty());
        let long = Edit { fade_in: 5.0, fade_out: 5.0, ..Edit::default() };
        assert_eq!(fades(&long, 3.0), (3.0, 0.0));
    }

    #[test]
    fn miniatura_al_diez_por_ciento_y_sin_agrandar() {
        assert_eq!(poster_time(120.0), 12.0);
        assert_eq!(poster_time(0.5), 0.0, "un clip cortísimo usa el inicio");
        assert_eq!(poster_time(f64::NAN), 0.0);
        let args = poster_args(Path::new(r"C:\v\a.mp4"), 12.0, 480);
        let at = |flag: &str| args.iter().position(|a| a == flag).map(|i| args[i + 1].clone());
        assert_eq!(at("-ss").as_deref(), Some("12.000"));
        assert!(args.iter().position(|a| a == "-ss") < args.iter().position(|a| a == "-i"), "busca antes de abrir: rápido");
        let vf = at("-vf").unwrap();
        assert!(vf.contains("min(iw,480)") && vf.contains("force_original_aspect_ratio=decrease"), "{vf}");
        assert_eq!(at("-frames:v").as_deref(), Some("1"));
    }

    #[test]
    fn trozo_rapido_va_en_silencio_con_pista() {
        let fast = |speed| Segment { speed: Some(speed), ..seg(0.0, 16.0) };
        let edit = Edit { volume: 2.0, normalize: true, fade_in: 1.0, ..Edit::default() };
        let joined = export_args(Path::new("a.mp4"), &fast(8.0), Path::new("b"), &opts(Mode::X, edit.clone()), &probe_hd(), WorkFiles::default(), "libx264")
            .unwrap()
            .join(" ");
        assert!(joined.contains("setpts=PTS/8.0000"), "{joined}");
        assert!(joined.contains("-map 0:a:0 -af atempo=2,atempo=2,atempo=2.0000,volume=0 -c:a aac"), "{joined}");
        let two = export_args(Path::new("a.mp4"), &fast(2.0), Path::new("b"), &opts(Mode::X, edit.clone()), &probe_hd(), WorkFiles::default(), "libx264")
            .unwrap()
            .join(" ");
        assert!(two.contains("volume=2.00") && !two.contains("volume=0 "), "{two}");
        let too_fast = export_args(Path::new("a.mp4"), &fast(16.0), Path::new("b"), &opts(Mode::X, edit), &probe_hd(), WorkFiles::default(), "libx264");
        assert!(too_fast.is_err());
    }

    #[test]
    fn gif_con_paleta_y_sin_audio() {
        let joined = args(Mode::Gif, Edit::default(), WorkFiles::default());
        assert!(joined.contains("scale='min(480,iw)'"));
        assert!(joined.contains("fps=15,split[ga][gb];[ga]palettegen=stats_mode=diff[gp];[gb][gp]paletteuse"));
        assert!(joined.contains("-an -loop 0") && !joined.contains("libx264"));
    }

    #[test]
    fn efectos_invalidos_se_rechazan() {
        let bad = [
            Edit { rotate: 45, ..Edit::default() },
            Edit { speed: 10.0, ..Edit::default() },
            Edit { fade_in: -1.0, ..Edit::default() },
            Edit { crop: Some(Rect { x: 0.8, y: 0.0, w: 0.5, h: 1.0 }), ..Edit::default() },
        ];
        for edit in bad {
            assert!(edit.validate().is_err(), "{edit:?}");
        }
        for bad in [seg(3.0, 3.0), seg(5.0, 2.0), seg(f64::NAN, 2.0)] {
            assert!(export_args(Path::new("a"), &bad, Path::new("b"), &opts(Mode::Copy, Edit::default()), &probe_hd(), WorkFiles::default(), "libx264").is_err());
        }
    }

    #[test]
    fn elige_libx264_y_si_no_el_de_windows() {
        let both = " V....D libx264              libx264 H.264\n V....D h264_mf              H264 via MediaFoundation\n";
        assert_eq!(pick_h264(both), Some("libx264"));
        let mf = " V....D h264_mf              H264 via MediaFoundation\n V....D libx264rgb           RGB\n";
        assert_eq!(pick_h264(mf), Some("h264_mf"));
        assert_eq!(pick_h264(" V....D mpeg4   MPEG-4\n"), None);
    }

    #[test]
    fn progreso_desde_out_time() {
        assert_eq!(progress_fraction("out_time_us=1500000", 3.0), Some(0.5));
        assert_eq!(progress_fraction("out_time_ms=9000000", 3.0), Some(1.0));
        assert_eq!(progress_fraction("out_time_us=N/A", 3.0), None);
        assert_eq!(progress_fraction("frame=12", 3.0), None);
        assert_eq!(progress_fraction("out_time_us=100", 0.0), None);
    }

    #[test]
    fn la_barra_no_retrocede_ni_llega_a_100_antes_de_terminar() {
        let mut gate = Monotonic::default();
        // Lo que vio el usuario: 100 % al partir y luego 80 %.
        assert_eq!(gate.feed(1.0), Some(RUNNING_MAX), "un out_time inflado no marca 100 %");
        assert_eq!(gate.feed(0.8), None, "no retrocede");
        assert_eq!(gate.feed(0.99), None, "igual tampoco avisa");

        let mut gate = Monotonic::default();
        assert_eq!(gate.feed(0.2), Some(0.2));
        assert_eq!(gate.feed(0.1), None);
        assert_eq!(gate.feed(0.5), Some(0.5));
        assert_eq!(gate.feed(-1.0), None);
    }

    #[test]
    fn nombres_de_archivos() {
        let named = Segment { start: 0.0, end: 1.0, name: Some("  Gol: el 2/3 ".into()), speed: None };
        assert_eq!(segment_name(Path::new("C:/v/Viaje.MOV"), 0, &seg(0.0, 1.0), Mode::Copy), "Viaje - trozo 01.mov");
        assert_eq!(segment_name(Path::new("C:/v/Viaje.MOV"), 11, &seg(0.0, 1.0), Mode::X), "Viaje - trozo 12.mp4");
        assert_eq!(segment_name(Path::new("C:/v/Viaje.MOV"), 0, &named, Mode::Gif), "Viaje - Gol el 2 3.gif");
        assert_eq!(clean_name("..."), "");
        assert_eq!(frame_name(Path::new("C:/v/a.mp4"), 62.54), "a - cuadro 01m02.5s.jpg");
    }

    #[test]
    fn lee_ffprobe_con_rotacion_y_caratula() {
        let json = r#"{"streams":[
            {"codec_type":"video","width":300,"height":300,"avg_frame_rate":"0/0","r_frame_rate":"90000/1","disposition":{"attached_pic":1}},
            {"codec_type":"video","width":1920,"height":1080,"avg_frame_rate":"30000/1001","disposition":{"attached_pic":0},
             "side_data_list":[{"rotation":-90}]},
            {"codec_type":"audio"}],
            "format":{"duration":"12.5"}}"#;
        let p = parse_probe(json).unwrap();
        assert_eq!((p.width, p.height, p.has_audio), (1080, 1920, true));
        assert!((p.fps - 29.97).abs() < 0.01 && (p.duration - 12.5).abs() < 1e-9);
        assert!(parse_probe(r#"{"streams":[{"codec_type":"audio"}],"format":{}}"#).is_err());
    }

    #[test]
    fn la_interfaz_manda_json_en_camel_case() {
        let json = r#"{"mode":"x","join":true,"edit":{"flipH":true,"fadeIn":1,"zones":[{"x":0,"y":0,"w":0.5,"h":0.5,"kind":"pixel","strength":40}]}}"#;
        let opts: ExportOptions = serde_json::from_str(json).unwrap();
        assert!(opts.join && opts.edit.flip_h && opts.edit.speed == 1.0);
        assert_eq!(opts.edit.zones[0].kind, ZoneKind::Pixel);
        let plain: ExportOptions = serde_json::from_str(r#"{"mode":"copy"}"#).unwrap();
        assert_eq!(plain.edit, Edit::default());
    }

    #[test]
    fn tira_y_fotograma() {
        let strip = strip_args(Path::new("a.mp4"), &probe_hd(), 4, 54).join(" ");
        assert!(strip.contains("-noaccurate_seek -ss 7.500 -i a.mp4 -noaccurate_seek -ss 22.500 -i a.mp4"), "{strip}");
        assert!(strip.contains("[3:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=-2:54,setsar=1[s3];[s0][s1][s2][s3]hstack=inputs=4,format=yuvj420p[strip] -map [strip] -frames:v 1"));
        let frame = frame_args(Path::new("a.mp4"), 2.0, &Edit { rotate: 180, ..Edit::default() }, &probe_hd(), WorkFiles::default(), Path::new("f.jpg"))
            .unwrap()
            .join(" ");
        assert!(frame.contains("-ss 2.000 -i a.mp4 -filter_complex [0:v]hflip,vflip[sp];[sp]format=yuvj444p[vout]"));
        assert!(frame.contains("-frames:v 1 -q:v 2"));
    }

    /// Exporta de verdad con el FFmpeg instalado, en todos los formatos y con todos los efectos:
    /// `$env:PV_VIDEO_MUESTRA="C:\ruta\video.mp4"; cargo test -- --ignored video_real --nocapture`
    #[test]
    #[ignore]
    fn video_real_en_todos_los_formatos() {
        let input = PathBuf::from(std::env::var("PV_VIDEO_MUESTRA").expect("falta PV_VIDEO_MUESTRA"));
        let tools = tools().expect("FFmpeg");
        let p = probe(&tools, &input).expect("probe");
        println!("probe {p:?}");
        let out = std::env::temp_dir().join(format!("pv_trozos_{}", std::process::id()));
        std::fs::create_dir_all(&out).unwrap();
        let segments = [seg(0.5, 2.0), Segment { start: 3.0, end: 4.0, name: Some("final".into()), speed: None }];
        let srt = out.join("sub.srt");
        std::fs::write(&srt, "1\n00:00:00,000 --> 00:00:10,000\nHola PhotoVisor\n").unwrap();
        let wm = {
            let img = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 0, 0, 128]));
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(img).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.encode(png)
        };
        let full = Edit {
            rotate: 90,
            flip_v: true,
            speed: 1.5,
            fade_in: 0.3,
            fade_out: 0.3,
            crop: Some(Rect { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }),
            zones: vec![
                Zone { rect: Rect { x: 0.0, y: 0.0, w: 0.3, h: 0.3 }, kind: ZoneKind::Blur, strength: 60.0, shape: ZoneShape::Rect, soft: 0.0 },
                Zone { rect: Rect { x: 0.6, y: 0.6, w: 0.3, h: 0.3 }, kind: ZoneKind::Pixel, strength: 60.0, shape: ZoneShape::Ellipse, soft: 40.0 },
            ],
            watermark: Some(wm),
            lut: Some(identity_cube(2)),
            subtitles: Some(srt.to_string_lossy().to_string()),
            ..Edit::default()
        };
        let cases = [
            ("copy", eo(Mode::Copy, false, Edit::default())),
            ("copy unidos", eo(Mode::Copy, true, Edit { mute: true, ..Edit::default() })),
            ("x con todo", eo(Mode::X, false, full.clone())),
            ("x unidos", eo(Mode::X, true, full.clone())),
            ("gif", eo(Mode::Gif, false, full.clone())),
            ("audio", eo(Mode::Audio, false, Edit { volume: 1.5, normalize: true, fade_in: 0.2, ..Edit::default() })),
            ("x peso 1 MB estabilizado", ExportOptions { target_mb: Some(1.0), ..eo(Mode::X, true, Edit { stabilize: 50.0, ..full.clone() }) }),
            ("x maxima calidad", ExportOptions { crf: Some(18), max_side: Some(4096), ..eo(Mode::X, false, Edit::default()) }),
        ];
        let text = TimedText { png: full.watermark.clone().unwrap(), start: 0.8, end: 1.6 };
        let slow = [Segment { speed: Some(0.5), ..seg(0.5, 1.5) }, seg(3.0, 4.0)];
        let mut runs: Vec<(&str, ExportOptions, &[Segment])> = cases
            .into_iter()
            .filter(|(_, o)| o.mode != Mode::Audio || p.has_audio)
            .map(|(l, o)| (l, o, &segments[..]))
            .collect();
        runs.push(("x camara lenta suave y texto", eo(Mode::X, true, Edit { smooth_slow: true, texts: vec![text], ..Edit::default() }), &slow[..]));
        for (label, opts, segments) in runs {
            let started = std::time::Instant::now();
            let mut last = (0, 0.0);
            let files = export(&tools, &input, segments, &opts, &out, |index, fraction| last = (index, fraction)).unwrap_or_else(|e| panic!("{label}: {e}"));
            println!("{label} en {:?}: {files:?}", started.elapsed());
            assert_eq!(files.len(), if opts.join { 1 } else { 2 }, "{label}");
            assert_eq!(last, (1, 1.0), "{label}");
            for file in &files {
                let size = std::fs::metadata(file).unwrap().len();
                assert!(size > 1000, "{file:?} vacío");
                if let Some(mb) = opts.target_mb {
                    // En un trozo de un par de segundos el peso no se puede afinar: solo se informa.
                    println!("  pesa {:.2} MB (objetivo {mb})", size as f64 / 1048576.0);
                }
            }
        }
        // Peso objetivo en un video largo (`PV_VIDEO_LARGO`): 60 s en 4 MB.
        if let Ok(long) = std::env::var("PV_VIDEO_LARGO") {
            let opts = ExportOptions { target_mb: Some(4.0), max_side: Some(1280), ..eo(Mode::X, false, Edit::default()) };
            let files = export(&tools, Path::new(&long), &[seg(10.0, 70.0)], &opts, &out, |_, _| {}).expect("largo");
            let size = std::fs::metadata(&files[0]).unwrap().len() as f64 / 1048576.0;
            println!("largo: pesa {size:.2} MB (objetivo 4)");
            assert!(size <= 4.0 * 1.03 && size > 4.0 * 0.6, "{size}");
        }
        let found = suggest(&tools, &input, 0.3, |_| {}).expect("sugerencias");
        println!("sugerencias {found:?}");
        let name = make_preview(&tools, &input, 1, &out.join("vistas"), |_| {}).expect("vista previa");
        assert!(out.join("vistas").join(&name).is_file());
        let frame = save_frame(&tools, &input, 1.0, &full, &out).expect("cuadro");
        let img = image::open(&frame).unwrap();
        println!("cuadro {frame:?} {}x{}", img.width(), img.height());
        let (fw, fh) = framed_size(&full, &p);
        assert_eq!((img.width(), img.height()), (fw, fh));
        let tira = strip(&tools, &input, 12, 48).expect("tira");
        let tira = image::load_from_memory(&tira).unwrap();
        println!("tira {}x{}", tira.width(), tira.height());
        assert_eq!(tira.height(), 48);
        if let Ok(keep) = std::env::var("PV_VIDEO_SALIDA_DIR") {
            let _ = std::fs::create_dir_all(&keep);
            for entry in std::fs::read_dir(&out).unwrap().flatten() {
                let _ = std::fs::copy(entry.path(), Path::new(&keep).join(entry.file_name()));
            }
        }
        let _ = std::fs::remove_dir_all(&out);
    }

    fn identity_cube(n: usize) -> String {
        let mut out = format!("LUT_3D_SIZE {n}\n");
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    let v = |c: usize| c as f64 / (n - 1) as f64;
                    out.push_str(&format!("{:.4} {:.4} {:.4}\n", v(r), v(g), v(b)));
                }
            }
        }
        out
    }
}
