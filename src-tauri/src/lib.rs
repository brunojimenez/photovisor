mod applog;
mod backup;
mod cache;
mod catalog;
mod codec;
mod config;
mod extras;
mod files;
mod thumbs;
mod updater;
mod video;
mod watch;

use base64::{engine::general_purpose::STANDARD, Engine};
use catalog::{Catalog, Meta};
use files::{BatchReport, FileInfo, FolderView};
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use tauri::Emitter;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::Manager;

// ---------- aplicaciones amigas (PhotoVisor <-> Studio) ----------
// Cada una deja una ficha en %LOCALAPPDATA%\amigas\ al arrancar; la otra la lee para saber si existe.
// PhotoVisor no habla con ComfyUI ni con el API del estudio: solo abre el Studio con una foto.

fn friends_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|dir| PathBuf::from(dir).join("amigas"))
}

fn announce_photovisor(version: &str) {
    let (Some(dir), Ok(exe)) = (friends_dir(), std::env::current_exe()) else {
        return;
    };
    let card = serde_json::json!({
        "name": "PhotoVisor",
        "exe": exe.to_string_lossy(),
        "version": version,
        "dev": cfg!(debug_assertions),
    });
    if std::fs::create_dir_all(&dir).is_ok() {
        let _ = std::fs::write(dir.join("photovisor.json"), serde_json::to_vec_pretty(&card).unwrap_or_default());
    }
}

/// El .exe del Studio de escritorio, si está instalado.
fn studio_exe() -> Option<PathBuf> {
    let text = std::fs::read_to_string(friends_dir()?.join("studio.json")).ok()?;
    let card: serde_json::Value = serde_json::from_str(&text).ok()?;
    let exe = PathBuf::from(card.get("exe")?.as_str()?);
    exe.is_file().then_some(exe)
}

#[derive(serde::Serialize, Clone)]
struct LaunchArgs {
    path: Option<String>,
    edit: bool,
}

fn parse_args(argv: &[String]) -> LaunchArgs {
    LaunchArgs {
        path: files::path_from_args(argv.iter().skip(1).cloned()),
        edit: argv.iter().skip(1).any(|arg| arg == "--edit"),
    }
}

/// Lo que pidió quien abrió PhotoVisor: un archivo o carpeta y, con `--edit`, entrar directo al editor.
#[tauri::command]
fn launch_args() -> LaunchArgs {
    parse_args(&std::env::args().collect::<Vec<_>>())
}

/// ¿Está el Studio en este PC?
#[tauri::command]
fn studio_info() -> serde_json::Value {
    serde_json::json!({ "installed": studio_exe().is_some() })
}

/// Abre la foto en el Studio (su propia ventana): él levanta su API y crea la sesión con la foto.
#[tauri::command]
fn open_in_studio(path: String) -> Result<(), String> {
    let exe = studio_exe().ok_or("El Studio no está instalado en este PC.")?;
    let file = Path::new(&path);
    if !file.is_file() {
        return Err("Esa foto ya no existe.".to_string());
    }
    let mut cmd = Command::new(exe);
    cmd.arg(file).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| format!("No pude abrir el Studio: {e}"))
}

/// Abre la página del proyecto en el navegador. La dirección es fija: no se acepta ninguna desde la interfaz.
#[tauri::command]
fn open_repo() -> Result<(), String> {
    open_in_browser("https://github.com/brunojimenez/photovisor")
}

/// Guarda un PNG (el logo hecho en el diseñador) en la ruta que el usuario eligió con el diálogo de guardar.
#[tauri::command]
async fn save_png(path: String, data_b64: String) -> Result<String, String> {
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|_| "la imagen guardada no se pudo leer".to_string())?;
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err("la imagen guardada no se pudo leer".to_string());
    }
    let mut dest = PathBuf::from(path);
    if !dest.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) {
        dest.set_extension("png");
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&dest, codec::optimize_png(&bytes)).map_err(|e| e.to_string())?;
        Ok::<String, String>(files::nice_path(&dest))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Abre en el navegador el código fuente de FFmpeg (la GPL obliga a ofrecerlo). Solo acepta ffmpeg.org.
#[tauri::command]
fn open_ffmpeg_source(url: String) -> Result<(), String> {
    if !url.starts_with("https://ffmpeg.org/") || url.contains(['"', ' ', '&', '|', '^']) {
        return Err("enlace no permitido".to_string());
    }
    open_in_browser(&url)
}

/// Abre la carpeta con las licencias que trae el instalador (PhotoVisor y FFmpeg).
#[tauri::command]
fn open_licenses(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?.join("licenses");
    if !dir.is_dir() {
        return Err("no encuentro la carpeta de licencias".to_string());
    }
    Command::new("explorer")
        .arg(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// La interfaz anota aquí los errores que muestra (y los que se le escapan).
#[tauri::command]
fn log_write(level: String, message: String) {
    let level = if matches!(level.as_str(), "error" | "warn" | "info") { level } else { "error".to_string() };
    applog::log(&level, &message.chars().take(2_000).collect::<String>());
}

/// Abre la carpeta del registro en el Explorador.
#[tauri::command]
fn open_log_dir() -> Result<(), String> {
    let dir = applog::dir().ok_or("no hay registro")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    Command::new("explorer")
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Texto para pegar en un reporte: versión, Windows, FFmpeg y las últimas líneas del registro. El usuario lo ve antes de pegarlo.
#[tauri::command]
async fn diagnostics(app: tauri::AppHandle) -> String {
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        use std::os::windows::process::CommandExt;
        let windows = Command::new("cmd")
            .args(["/C", "ver"])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let ffmpeg = match video::tools() {
            Ok(t) => format!("{} ({}{}{})", t.version, if t.gpl { "GPL" } else { "LGPL" }, if t.vidstab { ", vid.stab" } else { "" }, if t.bundled { ", incluido" } else { ", del sistema" }),
            Err(e) => format!("no disponible: {e}"),
        };
        format!(
            "PhotoVisor {version}
Windows: {windows}
Arquitectura: {}
FFmpeg: {ffmpeg}

Últimas líneas del registro:
{}",
            std::env::consts::ARCH,
            applog::tail(40)
        )
    })
    .await
    .unwrap_or_default()
}

/// Abre la página personal del autor. También fija.
#[tauri::command]
fn open_author() -> Result<(), String> {
    open_in_browser("http://brunojimenez.cl")
}

fn open_in_browser(url: &str) -> Result<(), String> {
    Command::new("explorer")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("No pude abrir el navegador: {e}"))
}

/// Abre un archivo (que no es foto ni video) con el programa que Windows tenga para ese tipo.
#[tauri::command]
fn open_external(state: tauri::State<AppState>, path: String) -> Result<(), String> {
    let root = root_of(&state)?;
    let file = files::ensure_inside(&root, Path::new(&path))?;
    if !file.is_file() {
        return Err("Ese archivo ya no existe.".to_string());
    }
    const RISKY: &[&str] = &["exe", "bat", "cmd", "com", "msi", "scr", "ps1", "vbs", "vbe", "js", "jse", "wsf", "jar", "lnk", "reg", "hta", "cpl"];
    if RISKY.contains(&files::extension(&file).as_str()) {
        return Err("Por seguridad no abro programas ni scripts desde aquí. Ábrelo desde el Explorador.".to_string());
    }
    Command::new("explorer")
        .arg(&file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("No pude abrirlo: {e}"))
}

struct AppState {
    root: Mutex<Option<PathBuf>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveConfig {
    last_folder: Option<String>,
    shift_delete_without_asking: bool,
    filmstrip: bool,
    #[serde(default)]
    discard_edit_without_asking: bool,
    #[serde(default = "config_default_dup")]
    dup_max_dist: u32,
    #[serde(default = "config_default_jpeg")]
    jpeg_quality: u8,
    #[serde(default = "config_default_webp")]
    webp_quality: u8,
    #[serde(default = "config_default_avif")]
    avif_quality: u8,
    #[serde(default = "config_default_true")]
    folder_previews: bool,
    #[serde(default = "config_default_cache_mb")]
    cache_max_mb: u32,
    #[serde(default)]
    language: String,
}

fn config_default_cache_mb() -> u32 {
    cache::DEFAULT_MAX_MB
}

fn cache_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("previews"))
}

/// Limpia la caché en un hilo aparte: copias de video sin uso en 14 días y, si sigue sobre el tope, lo más viejo.
fn prune_cache_later(app: &tauri::AppHandle, max_mb: u32) {
    let Some(dir) = cache_dir(app) else { return };
    std::thread::spawn(move || {
        cache::prune(&dir, max_mb as u64 * 1024 * 1024, cache::PREVIEW_MAX_AGE, std::time::SystemTime::now());
    });
}

#[tauri::command]
fn cache_size(app: tauri::AppHandle) -> u64 {
    cache_dir(&app).map(|dir| cache::size(&dir)).unwrap_or(0)
}

#[tauri::command]
async fn cache_clear(app: tauri::AppHandle) -> Result<cache::Pruned, String> {
    let dir = cache_dir(&app).ok_or("no hay carpeta de caché")?;
    tauri::async_runtime::spawn_blocking(move || cache::clear(&dir)).await.map_err(|e| e.to_string())
}

fn config_default_true() -> bool {
    true
}

fn config_default_dup() -> u32 {
    config::Config::default().dup_max_dist
}
fn config_default_jpeg() -> u8 {
    config::Config::default().jpeg_quality
}
fn config_default_webp() -> u8 {
    config::Config::default().webp_quality
}
fn config_default_avif() -> u8 {
    config::Config::default().avif_quality
}

fn root_of(state: &AppState) -> Result<PathBuf, String> {
    state
        .root
        .lock()
        .map_err(|_| "la carpeta está ocupada".to_string())?
        .clone()
        .ok_or_else(|| "todavía no hay una carpeta abierta".to_string())
}

fn set_root(state: &AppState, path: PathBuf) -> Result<(), String> {
    *state
        .root
        .lock()
        .map_err(|_| "la carpeta está ocupada".to_string())? = Some(path);
    Ok(())
}

#[tauri::command]
fn load_config(app: tauri::AppHandle) -> config::Config {
    config::load(&app)
}

#[tauri::command]
fn save_config(app: tauri::AppHandle, config: SaveConfig) -> Result<(), String> {
    files::set_folder_previews(config.folder_previews);
    let max_mb = config.cache_max_mb.clamp(128, 50_000);
    if max_mb < config::load(&app).cache_max_mb {
        prune_cache_later(&app, max_mb);
    }
    config::save(
        &app,
        &config::Config {
            last_folder: config.last_folder,
            shift_delete_without_asking: config.shift_delete_without_asking,
            filmstrip: config.filmstrip,
            discard_edit_without_asking: config.discard_edit_without_asking,
            dup_max_dist: config.dup_max_dist.min(16),
            jpeg_quality: config.jpeg_quality.clamp(50, 100),
            webp_quality: config.webp_quality.clamp(30, 100),
            avif_quality: config.avif_quality.clamp(30, 100),
            folder_previews: config.folder_previews,
            cache_max_mb: max_mb,
            language: match config.language.as_str() {
                "es" | "en" | "pt" => config.language,
                _ => "auto".into(),
            },
        },
    )
}

#[tauri::command]
fn open_root(state: tauri::State<AppState>, path: String) -> Result<FolderView, String> {
    let (folder, focus) = files::resolve_open(Path::new(&path))?;
    set_root(&state, files::drive_of(&folder))?;
    files::list_folder(&folder, focus.as_deref())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpView {
    root: String,
    folder: Option<FolderView>,
    computer: bool,
}

#[tauri::command]
fn go_up(state: tauri::State<AppState>, path: String) -> Result<UpView, String> {
    let Ok(parent) = files::parent_dir(Path::new(&path)) else {
        let root = root_of(&state).unwrap_or_else(|_| PathBuf::from(r"C:\"));
        return Ok(UpView {
            root: files::nice_path(&root),
            folder: None,
            computer: true,
        });
    };
    let root = root_of(&state)?;
    let root_canon = files::canonical(&root)?;
    let new_root = if parent.starts_with(&root_canon) {
        root_canon
    } else {
        let drive = files::drive_of(&parent);
        set_root(&state, drive.clone())?;
        drive
    };
    let folder = files::list_folder(&parent, None)?;
    Ok(UpView {
        root: files::nice_path(&new_root),
        folder: Some(folder),
        computer: false,
    })
}

#[tauri::command]
fn list_dir(state: tauri::State<AppState>, path: String) -> Result<FolderView, String> {
    let folder = files::canonical(Path::new(&path))?;
    if !folder.is_dir() {
        return Err("no es una carpeta".into());
    }
    let inside = root_of(&state)
        .ok()
        .and_then(|root| files::canonical(&root).ok())
        .is_some_and(|root| folder.starts_with(&root));
    if !inside {
        set_root(&state, files::drive_of(&folder))?;
    }
    files::list_folder(&folder, None)
}

#[tauri::command]
fn list_drives() -> Vec<files::Entry> {
    files::list_drives()
}

#[tauri::command]
async fn quick_access() -> Vec<files::Entry> {
    tauri::async_runtime::spawn_blocking(files::quick_access)
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn user_folder()-> Result<String, String> {
    files::user_folder()
}

#[tauri::command]
fn launch_folder() -> Option<String> {
    files::launch_folder()
}

#[tauri::command]
async fn thumbnail(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    max_edge: u32,
    kind: String,
) -> Result<String, String> {
    let root = root_of(&state)?;
    let cache = app.path().app_config_dir().ok().map(|dir| dir.join("previews"));
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        files::thumbnail(&file, max_edge, kind == "sharp", cache.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn video_tools() -> Result<video::Tools, String> {
    tauri::async_runtime::spawn_blocking(video::tools)
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoProgress {
    path: String,
    index: usize,
    total: usize,
    fraction: f64,
}

#[tauri::command]
async fn video_probe(state: tauri::State<'_, AppState>, path: String) -> Result<video::Probe, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        video::probe(&video::tools()?, &file)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Exporta los trozos marcados de un video: uno por archivo o unidos. Van junto al original, o a
/// `out_dir` si se eligió «Guardar como». Avisa el avance con el evento `video-export-progress`.
#[tauri::command]
async fn video_export(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    segments: Vec<video::Segment>,
    options: video::ExportOptions,
    out_dir: Option<String>,
) -> Result<Vec<String>, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        let dir = match out_dir {
            Some(chosen) => {
                let chosen = PathBuf::from(chosen);
                if !chosen.is_dir() {
                    return Err("la carpeta de destino no existe".into());
                }
                chosen
            }
            None => file.parent().ok_or("el video no tiene carpeta")?.to_path_buf(),
        };
        let tools = video::tools()?;
        let total = segments.len();
        let done = video::export(&tools, &file, &segments, &options, &dir, |index, fraction| {
            let event = VideoProgress { path: path.clone(), index, total, fraction };
            let _ = app.emit("video-export-progress", event);
        })?;
        Ok(done.iter().map(|out| out.to_string_lossy().to_string()).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn video_cancel() {
    video::cancel();
}

#[derive(Clone, serde::Serialize)]
struct VideoTaskProgress {
    path: String,
    fraction: f64,
}

/// Cambios de escena y silencios del video entero. Avisa con `video-suggest-progress`.
#[tauri::command]
async fn video_suggest(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String, threshold: f64) -> Result<video::Suggestions, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        video::suggest(&video::tools()?, &file, threshold, |fraction| {
            let _ = app.emit("video-suggest-progress", VideoTaskProgress { path: path.clone(), fraction });
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn preview_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("previews").join("video"))
}

/// Prepara (o reusa) la copia de vista previa de un video que WebView2 no reproduce. Devuelve el
/// nombre que se pide como `photo.localhost/__vista__/<nombre>`. Avisa con `video-preview-progress`.
#[tauri::command]
async fn video_preview(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String) -> Result<String, String> {
    let root = root_of(&state)?;
    let dir = preview_dir(&app).ok_or("no hay carpeta de caché")?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        let mtime = std::fs::metadata(&file).map(|meta| files::modified_ms(&meta)).unwrap_or(0);
        video::make_preview(&video::tools()?, &file, mtime, &dir, |fraction| {
            let _ = app.emit("video-preview-progress", VideoTaskProgress { path: path.clone(), fraction });
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Guarda el cuadro del instante `time` como JPG junto al video, con los efectos de cuadro.
#[tauri::command]
async fn video_frame(state: tauri::State<'_, AppState>, path: String, time: f64, edit: video::Edit) -> Result<String, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        let dir = file.parent().ok_or("el video no tiene carpeta")?.to_path_buf();
        let out = video::save_frame(&video::tools()?, &file, time, &edit, &dir)?;
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Tira de cuadros (JPG en base64) para la línea de tiempo, guardada en la caché de previews.
#[tauri::command]
async fn video_strip(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String, count: u32, height: u32) -> Result<String, String> {
    let root = root_of(&state)?;
    let cache = app.path().app_config_dir().ok().map(|dir| dir.join("previews"));
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        let mtime = std::fs::metadata(&file).map(|meta| files::modified_ms(&meta)).unwrap_or(0);
        // La clave de caché lleva la cantidad y el alto para no chocar con las miniaturas.
        let key = 100_000 + count * 1000 + height;
        if let Some(bytes) = cache.as_deref().and_then(|dir| thumbs::cached_jpeg(dir, &file, mtime, key)) {
            return Ok(STANDARD.encode(bytes));
        }
        let bytes = video::strip(&video::tools()?, &file, count, height)?;
        if let Some(dir) = cache.as_deref() {
            thumbs::store_jpeg(dir, &file, mtime, key, &bytes);
        }
        Ok(STANDARD.encode(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoMarks {
    data: String,
    /// El video cambió desde que se guardaron las marcas.
    stale: bool,
}

#[tauri::command]
fn video_marks_load(catalog: tauri::State<Catalog>, path: String) -> Option<VideoMarks> {
    let (mtime, data) = catalog.video_marks(&path)?;
    let now = std::fs::metadata(&path).map(|meta| files::modified_ms(&meta)).unwrap_or(0);
    Some(VideoMarks { data, stale: now != mtime })
}

/// Guarda los trozos y ajustes de un video (JSON de la interfaz); vacío los borra.
#[tauri::command]
fn video_marks_save(catalog: tauri::State<Catalog>, path: String, data: String) -> Result<(), String> {
    let mtime = std::fs::metadata(&path).map(|meta| files::modified_ms(&meta)).map_err(|e| e.to_string())?;
    catalog.set_video_marks(&path, mtime, &data)
}

#[tauri::command]
fn file_info(state: tauri::State<AppState>, path: String) -> Result<FileInfo, String> {
    let root = root_of(&state)?;
    let file = files::ensure_inside(&root, Path::new(&path))?;
    files::file_info(&file)
}

/// Datos de cámara y ubicación de una foto, ya legibles. Vacío si no tiene EXIF.
#[tauri::command]
async fn file_exif(state: tauri::State<'_, AppState>, path: String) -> Result<extras::ExifSummary, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        Ok(extras::exif_summary(&file))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Quita la ubicación (GPS) de las fotos indicadas. No toca los píxeles.
#[tauri::command]
async fn strip_gps(state: tauri::State<'_, AppState>, paths: Vec<String>) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut report = BatchReport { done: Vec::new(), skipped: Vec::new(), errors: Vec::new() };
        for raw in &paths {
            let file = match files::ensure_inside(&root, Path::new(raw)) {
                Ok(file) => file,
                Err(_) => {
                    report.errors.push(format!("{raw}: fuera de la carpeta"));
                    continue;
                }
            };
            match extras::strip_gps(&file) {
                Ok(true) => report.done.push(files::nice_path(&file)),
                Ok(false) => report.skipped.push(files::nice_path(&file)),
                Err(err) => report.errors.push(format!("{}: {err}", file.file_name().unwrap_or_default().to_string_lossy())),
            }
        }
        report
    })
    .await
    .map_err(|e| e.to_string())
}

/// Detiene las búsquedas de parecidas en curso; responden con el error "cancelado".
#[tauri::command]
fn cancel_similar() {
    extras::cancel_similar();
}

/// Grupos de fotos duplicadas o muy parecidas dentro de una carpeta (no mira subcarpetas).
#[tauri::command]
async fn find_similar(state: tauri::State<'_, AppState>, folder: String, max_dist: Option<u32>) -> Result<Vec<Vec<String>>, String> {
    let root = root_of(&state)?;
    let turn = extras::similar_turn();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = files::ensure_inside(&root, Path::new(&folder))?;
        let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_file() && files::kind_of(path) == Some("image"))
            .collect();
        paths.sort();
        let hashes = extras::fingerprints(&paths, turn).ok_or_else(|| "cancelado".to_string())?;
        let names: Vec<String> = paths
            .iter()
            .map(|p| p.file_name().unwrap_or_default().to_string_lossy().to_string())
            .collect();
        let groups = extras::group_similar(&hashes, &names, max_dist.unwrap_or(4).min(16));
        Ok(groups
            .into_iter()
            .map(|group| group.into_iter().map(|i| files::nice_path(&paths[i])).collect())
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn transform(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    op: String,
) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || files::transform_many(&root, &paths, &op))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn recycle(
    state: tauri::State<'_, AppState>,
    catalog: tauri::State<'_, Catalog>,
    paths: Vec<String>,
) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    let report = tauri::async_runtime::spawn_blocking(move || files::recycle_many(&root, &paths))
        .await
        .map_err(|e| e.to_string())?;
    catalog.remove(&report.done);
    Ok(report)
}

#[tauri::command]
async fn paste(
    state: tauri::State<'_, AppState>,
    catalog: tauri::State<'_, Catalog>,
    dest: String,
    sources: Vec<String>,
    cut: bool,
) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    let dest = files::ensure_inside(&root, Path::new(&dest))?;
    let (report, moved) = tauri::async_runtime::spawn_blocking(move || files::paste_files(&dest, &sources, cut))
        .await
        .map_err(|error| error.to_string())?;
    for (from, to, is_dir) in &moved {
        match (cut, *is_dir) {
            (true, true) => catalog.rename_tree(from, to),
            (true, false) => catalog.rename(from, to),
            (false, false) => catalog.copy(from, to),
            (false, true) => {}
        }
    }
    Ok(report)
}

/// Abre el Explorador de Windows con el archivo o carpeta seleccionado.
#[tauri::command]
fn reveal_in_explorer(state: tauri::State<AppState>, path: String) -> Result<(), String> {
    let root = root_of(&state)?;
    let path = files::ensure_inside(&root, Path::new(&path))?;
    files::reveal_in_explorer(&path)
}

/// Mueve archivos o carpetas a otra carpeta (arrastrar y soltar, o «Mover a…»).
#[tauri::command]
async fn move_to(
    state: tauri::State<'_, AppState>,
    catalog: tauri::State<'_, Catalog>,
    dest: String,
    sources: Vec<String>,
) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    let dest = PathBuf::from(dest);
    let (report, moved) = tauri::async_runtime::spawn_blocking(move || files::move_into(&root, &dest, &sources))
        .await
        .map_err(|error| error.to_string())?;
    for (from, to, is_dir) in &moved {
        if *is_dir {
            catalog.rename_tree(from, to);
        } else {
            catalog.rename(from, to);
        }
    }
    Ok(report)
}

/// Crea una carpeta nueva dentro de `parent` y devuelve su ruta.
#[tauri::command]
fn create_folder(state: tauri::State<AppState>, parent: String) -> Result<String, String> {
    let root = root_of(&state)?;
    let dir = files::create_folder(&root, Path::new(&parent))?;
    Ok(files::nice_path(&dir))
}

#[tauri::command]
fn rename_file(
    state: tauri::State<AppState>,
    catalog: tauri::State<Catalog>,
    path: String,
    name: String,
) -> Result<String, String> {
    let root = root_of(&state)?;
    let dest = files::rename_entry(&root, Path::new(&path), &name)?;
    let shown = files::nice_path(&dest);
    catalog.rename(&path, &shown);
    Ok(shown)
}

#[tauri::command]
async fn save_edit(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    catalog: tauri::State<'_, Catalog>,
    source: String,
    data_b64: String,
    mode: String,
    format: Option<String>,
) -> Result<String, String> {
    let root = root_of(&state)?;
    let cfg = config::load(&app);
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|_| "la imagen guardada no se pudo leer".to_string())?;
    let origin = source.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        // el editor entrega un PNG sin pérdida; aquí se codifica en el formato final
        let bytes = match format.as_deref() {
            Some("jpeg") => codec::encode_jpeg(&bytes, cfg.jpeg_quality.clamp(50, 100) as f32)?,
            Some("png") => codec::optimize_png(&bytes),
            Some("webp") => extras::encode_webp(&bytes, cfg.webp_quality.clamp(30, 100) as f32)?,
            Some("avif") => extras::encode_avif(&bytes, cfg.avif_quality.clamp(30, 100))?,
            _ => bytes,
        };
        let dest = files::save_image(&root, Path::new(&source), &bytes, &mode)?;
        Ok::<String, String>(files::nice_path(&dest))
    })
    .await
    .map_err(|e| e.to_string())??;
    // la copia editada hereda la valoración y la etiqueta del original
    if saved != origin {
        catalog.copy(&origin, &saved);
    }
    Ok(saved)
}

/// Fotos de una carpeta que se pueden marcar en lote (sin GIF ni video), con o sin subcarpetas.
#[tauri::command]
async fn batch_images(state: tauri::State<'_, AppState>, folder: String, recursive: bool) -> Result<Vec<String>, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = files::ensure_inside(&root, Path::new(&folder))?;
        Ok(files::markable_images(&dir, recursive).iter().map(|p| files::nice_path(p)).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Guarda una foto con marca en la subcarpeta «con-marca», junto al original. Nunca pisa el original.
#[tauri::command]
async fn save_marked(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    source: String,
    data_b64: String,
    format: Option<String>,
) -> Result<String, String> {
    let root = root_of(&state)?;
    let cfg = config::load(&app);
    let bytes = STANDARD
        .decode(data_b64.trim())
        .map_err(|_| "la imagen no se pudo leer".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match format.as_deref() {
            Some("jpeg") => codec::encode_jpeg(&bytes, cfg.jpeg_quality.clamp(50, 100) as f32)?,
            Some("png") => codec::optimize_png(&bytes),
            Some("webp") => extras::encode_webp(&bytes, cfg.webp_quality.clamp(30, 100) as f32)?,
            Some("avif") => extras::encode_avif(&bytes, cfg.avif_quality.clamp(30, 100))?,
            _ => bytes,
        };
        let dest = files::save_marked(&root, Path::new(&source), &bytes)?;
        Ok::<String, String>(files::nice_path(&dest))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn suggest_tilt(state: tauri::State<'_, AppState>, path: String) -> Result<Option<f32>, String> {
    let root = root_of(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = files::ensure_inside(&root, Path::new(&path))?;
        codec::suggest_tilt(&file, files::is_mirrored(&file))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_permanent(
    state: tauri::State<'_, AppState>,
    catalog: tauri::State<'_, Catalog>,
    paths: Vec<String>,
) -> Result<BatchReport, String> {
    let root = root_of(&state)?;
    let report = tauri::async_runtime::spawn_blocking(move || files::delete_many(&root, &paths))
        .await
        .map_err(|e| e.to_string())?;
    catalog.remove(&report.done);
    Ok(report)
}

/// Valoración y etiqueta de las fotos de una carpeta.
#[tauri::command]
fn catalog_folder(catalog: tauri::State<Catalog>, folder: String) -> std::collections::HashMap<String, Meta> {
    catalog.folder(&folder)
}

/// Cambia valoración (0-5) y/o etiqueta de varias fotos. `None` no toca ese dato; etiqueta "" la quita.
#[tauri::command]
fn catalog_set(
    catalog: tauri::State<Catalog>,
    paths: Vec<String>,
    rating: Option<u8>,
    label: Option<String>,
) -> Result<(), String> {
    catalog.set(&paths, rating, label.as_deref())
}

/// Avisa a la interfaz (evento `folder-changed`) cuando cambian los archivos de esta carpeta.
#[tauri::command]
fn watch_folder(
    app: tauri::AppHandle,
    watcher: tauri::State<watch::FolderWatch>,
    path: String,
) -> Result<(), String> {
    let folder = PathBuf::from(&path);
    if !folder.is_dir() {
        watcher.stop();
        return Ok(());
    }
    watcher.watch(&folder, move || {
        let _ = app.emit("folder-changed", &path);
    })
}

fn photo_protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let state = ctx.app_handle().state::<AppState>();
    let root = state.root.lock().ok().and_then(|guard| guard.clone());
    let previews = preview_dir(ctx.app_handle());
    match serve_media(root.as_deref(), previews.as_deref(), &request) {
        Ok(response) => response,
        Err(status) => http::Response::builder()
            .status(status)
            .header(http::header::CONTENT_TYPE, "text/plain")
            .body(Vec::new())
            .unwrap_or_else(|_| http::Response::new(Vec::new())),
    }
}

fn serve_media(
    root: Option<&Path>,
    previews: Option<&Path>,
    request: &http::Request<Vec<u8>>,
) -> Result<http::Response<Vec<u8>>, http::StatusCode> {
    let Some(root) = root else {
        return Err(http::StatusCode::FORBIDDEN);
    };
    let raw = request.uri().path().trim_start_matches('/');
    let decoded = percent_decode_str(raw).decode_utf8_lossy().to_string();
    // Copias de vista previa de video: viven en la caché, fuera de la carpeta abierta.
    let file = if let Some(name) = decoded.strip_prefix("__vista__/") {
        if !video::is_preview_name(name) {
            return Err(http::StatusCode::FORBIDDEN);
        }
        previews.ok_or(http::StatusCode::NOT_FOUND)?.join(name)
    } else {
        files::ensure_inside(root, Path::new(&decoded)).map_err(|_| http::StatusCode::FORBIDDEN)?
    };
    if files::kind_of(&file).is_none() {
        return Err(http::StatusCode::NOT_FOUND);
    }
    // formatos que el navegador no dibuja (EXR, HDR, QOI, TGA, PNM): se entrega el PNG ya convertido
    if extras::needs_png(&files::extension(&file)) {
        let png = extras::to_png(&file).map_err(|_| http::StatusCode::INTERNAL_SERVER_ERROR)?;
        return http::Response::builder()
            .status(http::StatusCode::OK)
            .header(http::header::CONTENT_TYPE, "image/png")
            .header(http::header::CACHE_CONTROL, "no-cache")
            .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(png)
            .map_err(|_| http::StatusCode::INTERNAL_SERVER_ERROR);
    }
    let meta = std::fs::metadata(&file).map_err(|_| http::StatusCode::NOT_FOUND)?;
    let size = meta.len();
    let video = files::kind_of(&file) == Some("video");
    let range = request
        .headers()
        .get(http::header::RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| parse_range(value, size));

    let (start, len, status) = if let Some((start, end)) = range {
        if start >= size {
            return Err(http::StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let end = end.min(size - 1).min(start + 16 * 1024 * 1024 - 1);
        (start, (end - start + 1) as usize, http::StatusCode::PARTIAL_CONTENT)
    } else if video && size > 16 * 1024 * 1024 {
        (0, 16 * 1024 * 1024, http::StatusCode::PARTIAL_CONTENT)
    } else {
        (0, size as usize, http::StatusCode::OK)
    };

    let (bytes, _) = files::read_media(&file, start, Some(len)).map_err(|_| http::StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut builder = http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, files::mime_of(&file))
        .header(http::header::ACCEPT_RANGES, "bytes")
        .header(http::header::CACHE_CONTROL, "no-cache")
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if status == http::StatusCode::PARTIAL_CONTENT {
        let end = start + bytes.len() as u64 - 1;
        builder = builder.header(
            http::header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{size}"),
        );
    }
    builder
        .body(bytes)
        .map_err(|_| http::StatusCode::INTERNAL_SERVER_ERROR)
}

fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let rest = header.trim().strip_prefix("bytes=")?;
    let (start, end) = rest.split_once('-')?;
    if size == 0 {
        return None;
    }
    let start: u64 = if start.is_empty() { 0 } else { start.parse().ok()? };
    let end: u64 = if end.is_empty() {
        size - 1
    } else {
        end.parse().ok()?
    };
    Some((start, end))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // otra copia quiso abrirse (p. ej. «Editar en PhotoVisor» desde el estudio): se reusa esta ventana
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            let args = parse_args(&argv);
            let _ = app.emit("open-args", args);
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            root: Mutex::new(None),
        })
        .manage(watch::FolderWatch::default())
        .setup(|app| {
            let version = app.package_info().version.to_string();
            if let Ok(logs) = app.path().app_log_dir() {
                applog::init(logs, &version);
            }
            let dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&dir)?;
            // el respaldo va antes de abrir el catálogo: así la copia nunca queda a medio escribir
            if let Err(e) = backup::backup_catalog(&dir, &applog::stamp(now_secs())) {
                applog::log("error", &format!("respaldo del catálogo: {e}"));
            }
            app.manage(Catalog::open(&dir.join("catalog.db"))?);
            let config = config::load(app.handle());
            files::set_folder_previews(config.folder_previews);
            prune_cache_later(app.handle(), config.cache_max_mb);
            announce_photovisor(&app.package_info().version.to_string());
            Ok(())
        })
        .register_uri_scheme_protocol("photo", photo_protocol)
        .invoke_handler(tauri::generate_handler![
            load_config,
            save_config,
            cache_size,
            cache_clear,
            open_root,
            list_dir,
            thumbnail,
            file_info,
            file_exif,
            strip_gps,
            find_similar,
            cancel_similar,
            transform,
            recycle,
            delete_permanent,
            go_up,
            list_drives,
            quick_access,
            user_folder,
            launch_folder,
            launch_args,
            studio_info,
            open_in_studio,
            open_repo,
            open_author,
            open_external,
            save_edit,
            batch_images,
            save_marked,
            save_png,
            log_write,
            updater::updates_supported,
            updater::update_check,
            updater::update_install,
            open_log_dir,
            diagnostics,
            open_ffmpeg_source,
            open_licenses,
            suggest_tilt,
            catalog_folder,
            catalog_set,
            watch_folder,
            rename_file,
            create_folder,
            reveal_in_explorer,
            paste,
            move_to,
            video_tools,
            video_probe,
            video_export,
            video_cancel,
            video_suggest,
            video_preview,
            video_frame,
            video_strip,
            video_marks_load,
            video_marks_save
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
