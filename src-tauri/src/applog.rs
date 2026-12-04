//! Registro de errores en un archivo que rota solo, en la carpeta de logs de la app
//! (`%LOCALAPPDATA%\com.photovisor.app\logs`). Sin dependencias: unas pocas líneas por sesión no lo justifican.
//!
//! - `photovisor.log` es el actual; al pasar de `MAX_BYTES` pasa a `photovisor.1.log`, el `.1` a `.2`… y se
//!   conservan `KEEP` archivos viejos. Así nunca ocupa más de ~(KEEP + 1) × MAX_BYTES.
//! - Escribe el inicio de cada sesión, los pánicos de Rust y los errores que le manda la interfaz.
//! - Guarda el mensaje de error tal como lo vio el usuario (a veces trae un nombre de archivo). Queda solo en este equipo.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const FILE: &str = "photovisor.log";
pub const MAX_BYTES: u64 = 512 * 1024;
pub const KEEP: usize = 3;

static DIR: OnceLock<PathBuf> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

/// Nombre del archivo rotado número `n` (1 = el más reciente de los viejos).
pub fn rotated(n: usize) -> String {
    format!("photovisor.{n}.log")
}

/// Corre los archivos: borra el más viejo, `.2`→`.3`, `.1`→`.2`, actual→`.1`.
pub fn rotate(dir: &Path, keep: usize) {
    let _ = fs::remove_file(dir.join(rotated(keep)));
    for n in (1..keep).rev() {
        let _ = fs::rename(dir.join(rotated(n)), dir.join(rotated(n + 1)));
    }
    let _ = fs::rename(dir.join(FILE), dir.join(rotated(1)));
}

/// Fecha y hora UTC «2026-12-04 15:20:07» sin depender de chrono.
pub fn stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // días desde 1970-01-01 → fecha civil (algoritmo de Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}", rem / 3_600, (rem / 60) % 60, rem % 60)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Escribe una línea en `dir`, rotando antes si el archivo ya está lleno.
pub fn write_to(dir: &Path, level: &str, message: &str) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = fs::create_dir_all(dir);
    let path = dir.join(FILE);
    if fs::metadata(&path).map(|m| m.len() >= MAX_BYTES).unwrap_or(false) {
        rotate(dir, KEEP);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let one_line = message.replace(['\r', '\n'], " ⏎ ");
        let _ = writeln!(file, "{} [{level}] {one_line}", stamp(now()));
    }
}

pub fn dir() -> Option<&'static Path> {
    DIR.get().map(PathBuf::as_path)
}

pub fn log(level: &str, message: &str) {
    if let Some(dir) = dir() {
        write_to(dir, level, message);
    }
}

/// Fija la carpeta, anota el inicio de sesión y deja que los pánicos queden en el registro.
pub fn init(dir: PathBuf, version: &str) {
    let _ = DIR.set(dir);
    log("info", &format!("PhotoVisor {version} iniciado"));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log("panic", &info.to_string());
        previous(info);
    }));
}

/// Las últimas `n` líneas del registro actual (para «Copiar diagnóstico»).
pub fn tail(n: usize) -> String {
    let Some(dir) = dir() else { return String::new() };
    let text = fs::read_to_string(dir.join(FILE)).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pv-log-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fecha_utc_sin_chrono() {
        assert_eq!(stamp(0), "1970-01-01 00:00:00");
        assert_eq!(stamp(951_782_400), "2000-02-29 00:00:00");
        assert_eq!(stamp(1_796_397_000), "2026-12-04 15:10:00");
    }

    #[test]
    fn rota_y_conserva_solo_los_ultimos() {
        let dir = temp_dir("rota");
        for round in 0..5 {
            fs::write(dir.join(FILE), format!("ronda {round}")).unwrap();
            rotate(&dir, 3);
        }
        assert!(!dir.join(FILE).exists());
        assert_eq!(fs::read_to_string(dir.join(rotated(1))).unwrap(), "ronda 4");
        assert_eq!(fs::read_to_string(dir.join(rotated(3))).unwrap(), "ronda 2");
        assert!(!dir.join(rotated(4)).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn escribe_una_linea_por_mensaje_y_rota_al_llenarse() {
        let dir = temp_dir("lleno");
        write_to(&dir, "error", "uno\ndos");
        let text = fs::read_to_string(dir.join(FILE)).unwrap();
        assert_eq!(text.lines().count(), 1);
        assert!(text.contains("[error] uno ⏎ dos"));
        fs::write(dir.join(FILE), vec![b'x'; MAX_BYTES as usize]).unwrap();
        write_to(&dir, "info", "nuevo");
        assert!(dir.join(rotated(1)).exists());
        assert!(fs::read_to_string(dir.join(FILE)).unwrap().contains("nuevo"));
        let _ = fs::remove_dir_all(&dir);
    }
}
