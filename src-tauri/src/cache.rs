//! Limpieza de la caché propia (`app_config_dir()/previews`): miniaturas nítidas, cuadros de video,
//! tiras de la línea de tiempo y copias de vista previa de video. No toca la caché de miniaturas de
//! Windows ni `catalog.db`, que viven fuera de esta carpeta.
//!
//! «Usado hace más tiempo» se mide con la fecha de modificación: se pone al día cada vez que se lee
//! algo de la caché (`touch`), porque la fecha de último acceso no es confiable en Windows.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Tope por defecto: 1 GB.
pub const DEFAULT_MAX_MB: u32 = 1024;
/// Las copias de vista previa de video pesan cientos de MB: se borran si llevan 14 días sin usarse.
pub const PREVIEW_MAX_AGE: Duration = Duration::from_secs(14 * 24 * 3600);
/// Un `.part.mp4` más nuevo que esto puede estar escribiéndose: no se toca.
const PART_GRACE: Duration = Duration::from_secs(24 * 3600);

/// Marca un archivo de la caché como recién usado.
pub fn touch(path: &Path) {
    if let Ok(file) = File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

struct Item {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

fn walk(dir: &Path, out: &mut Vec<Item>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for entry in read.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            walk(&entry.path(), out);
        } else if meta.is_file() {
            out.push(Item {
                path: entry.path(),
                modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                size: meta.len(),
            });
        }
    }
}

fn is_video_copy(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
}

fn is_partial(path: &Path) -> bool {
    path.to_string_lossy().ends_with(".part.mp4")
}

/// Cuánto pesa la caché, en bytes.
pub fn size(dir: &Path) -> u64 {
    let mut items = Vec::new();
    walk(dir, &mut items);
    items.iter().map(|item| item.size).sum()
}

#[derive(Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pruned {
    pub removed: u32,
    pub freed: u64,
    /// Lo que queda después de limpiar.
    pub left: u64,
}

/// Primero borra las copias de vista previa de video sin uso hace más de `max_age`; después, si la
/// caché sigue sobre `max_bytes`, lo usado hace más tiempo hasta quedar bajo el tope.
pub fn prune(dir: &Path, max_bytes: u64, max_age: Duration, now: SystemTime) -> Pruned {
    let mut items = Vec::new();
    walk(dir, &mut items);
    let age = |item: &Item| now.duration_since(item.modified).unwrap_or_default();
    // Un .part reciente se está escribiendo: queda fuera de todo.
    items.retain(|item| !(is_partial(&item.path) && age(item) < PART_GRACE));
    let mut total: u64 = items.iter().map(|item| item.size).sum();
    let mut result = Pruned::default();
    let mut remove = |item: &Item, total: &mut u64| {
        if fs::remove_file(&item.path).is_ok() {
            *total = total.saturating_sub(item.size);
            result.removed += 1;
            result.freed += item.size;
            true
        } else {
            false
        }
    };
    let mut kept = Vec::with_capacity(items.len());
    for item in items {
        let stale_copy = is_video_copy(&item.path) && age(&item) > max_age;
        if !(stale_copy || is_partial(&item.path)) || !remove(&item, &mut total) {
            kept.push(item);
        }
    }
    kept.sort_by_key(|item| item.modified);
    for item in &kept {
        if total <= max_bytes {
            break;
        }
        remove(item, &mut total);
    }
    result.left = total;
    result
}

/// Borra toda la caché. Lo que esté en uso (una copia de video abierta) se salta.
pub fn clear(dir: &Path) -> Pruned {
    prune(dir, 0, Duration::ZERO, SystemTime::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(dir: &Path, name: &str, bytes: usize, days_ago: u64, now: SystemTime) -> PathBuf {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, vec![0u8; bytes]).unwrap();
        let when = now - Duration::from_secs(days_ago * 24 * 3600);
        File::options().write(true).open(&path).unwrap().set_modified(when).unwrap();
        path
    }

    fn base(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pv-cache-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn sobre_el_tope_borra_lo_usado_hace_mas_tiempo() {
        let dir = base("tope");
        let now = SystemTime::now();
        let viejo = put(&dir, "a_1_256.jpg", 400, 9, now);
        let medio = put(&dir, "b_1_256.jpg", 400, 5, now);
        let nuevo = put(&dir, "c_1_256.jpg", 400, 1, now);
        let tira = put(&dir, "video/d_1_480.jpg", 400, 3, now);
        // 1600 bytes con tope 900: salen los dos más viejos (9 y 5 días).
        let pruned = prune(&dir, 900, PREVIEW_MAX_AGE, now);
        assert_eq!((pruned.removed, pruned.freed, pruned.left), (2, 800, 800));
        assert!(!viejo.exists() && !medio.exists());
        assert!(nuevo.exists() && tira.exists());
        assert_eq!(size(&dir), 800);
        // Bajo el tope no se borra nada.
        assert_eq!(prune(&dir, 900, PREVIEW_MAX_AGE, now).removed, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn leer_de_la_cache_la_deja_como_recien_usada() {
        let dir = base("touch");
        let now = SystemTime::now();
        let a = put(&dir, "a.jpg", 100, 10, now);
        let b = put(&dir, "b.jpg", 100, 2, now);
        touch(&a);
        prune(&dir, 100, PREVIEW_MAX_AGE, SystemTime::now());
        assert!(a.exists(), "se acaba de leer");
        assert!(!b.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn copias_de_video_sin_uso_en_14_dias_se_van_aunque_sobre_espacio() {
        let dir = base("edad");
        let now = SystemTime::now();
        let vieja = put(&dir, "video/aa_1.mp4", 100, 15, now);
        let reciente = put(&dir, "video/bb_1.mp4", 100, 13, now);
        let foto_vieja = put(&dir, "cc_1_256.jpg", 100, 40, now);
        let escribiendo = put(&dir, "video/dd_1.mp4.part.mp4", 100, 0, now);
        let abandonada = put(&dir, "video/ee_1.mp4.part.mp4", 100, 3, now);
        let pruned = prune(&dir, u64::MAX, PREVIEW_MAX_AGE, now);
        assert_eq!(pruned.removed, 2);
        assert!(!vieja.exists() && !abandonada.exists());
        assert!(reciente.exists(), "13 días: todavía sirve");
        assert!(foto_vieja.exists(), "las miniaturas solo salen por el tope");
        assert!(escribiendo.exists(), "se está escribiendo");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn vaciar_borra_todo_menos_lo_que_se_esta_escribiendo() {
        let dir = base("vaciar");
        let now = SystemTime::now();
        put(&dir, "a.jpg", 100, 0, now);
        put(&dir, "video/aa_1.mp4", 100, 0, now);
        let escribiendo = put(&dir, "video/bb_1.mp4.part.mp4", 100, 0, now);
        let pruned = clear(&dir);
        assert_eq!((pruned.removed, pruned.left), (2, 0));
        assert!(escribiendo.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
