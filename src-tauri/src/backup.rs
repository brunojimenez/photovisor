//! Respaldo de `catalog.db` (estrellas y etiquetas) al iniciar, antes de abrirlo: se copia a
//! `backups/catalog-AAAAMMDD-HHMMSS.db` y quedan solo las `KEEP` copias más nuevas.
//! Si un día el catálogo se daña, se recupera copiando una de ellas sobre `catalog.db` con la app cerrada.

use std::fs;
use std::path::Path;

pub const KEEP: usize = 3;
const PREFIX: &str = "catalog-";

/// Nombre del respaldo a partir del sello «2026-12-04 15:10:00» de `applog::stamp`.
pub fn backup_name(stamp: &str) -> String {
    let compact: String = stamp.chars().filter(|c| c.is_ascii_digit()).collect();
    let (date, time) = compact.split_at(compact.len().min(8));
    format!("{PREFIX}{date}-{time}.db")
}

/// De los respaldos existentes, los que sobran: el nombre lleva la fecha, así que ordenar por nombre es ordenar por fecha.
pub fn to_prune(names: &[String], keep: usize) -> Vec<String> {
    let mut ours: Vec<&String> = names.iter().filter(|n| n.starts_with(PREFIX) && n.ends_with(".db")).collect();
    ours.sort();
    let extra = ours.len().saturating_sub(keep);
    ours[..extra].iter().map(|n| n.to_string()).collect()
}

/// Copia el catálogo y poda los viejos. Devuelve el respaldo creado (None si todavía no hay catálogo).
pub fn backup_catalog(config_dir: &Path, stamp: &str) -> Result<Option<String>, String> {
    let catalog = config_dir.join("catalog.db");
    if !catalog.is_file() {
        return Ok(None);
    }
    let dir = config_dir.join("backups");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = backup_name(stamp);
    fs::copy(&catalog, dir.join(&name)).map_err(|e| e.to_string())?;
    let names: Vec<String> = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|entry| entry.ok().map(|e| e.file_name().to_string_lossy().to_string()))
        .collect();
    for old in to_prune(&names, KEEP) {
        let _ = fs::remove_file(dir.join(old));
    }
    Ok(Some(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nombre_con_fecha_ordenable() {
        assert_eq!(backup_name("2026-12-04 15:10:00"), "catalog-20261204-151000.db");
    }

    #[test]
    fn poda_los_mas_viejos_y_no_toca_otros_archivos() {
        let names: Vec<String> = ["catalog-20261204-100000.db", "catalog-20261201-090000.db", "notas.txt", "catalog-20261203-120000.db", "catalog-20261130-080000.db"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(to_prune(&names, 3), vec!["catalog-20261130-080000.db".to_string()]);
        assert!(to_prune(&names[..2], 3).is_empty());
    }

    #[test]
    fn respalda_y_deja_tres_copias() {
        let dir = std::env::temp_dir().join(format!("pv-backup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(backup_catalog(&dir, "2026-12-01 10:00:00").unwrap(), None);
        fs::write(dir.join("catalog.db"), b"sqlite").unwrap();
        for day in 1..=5 {
            backup_catalog(&dir, &format!("2026-12-0{day} 10:00:00")).unwrap();
        }
        let mut left: Vec<String> = fs::read_dir(dir.join("backups")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(left, vec!["catalog-20261203-100000.db", "catalog-20261204-100000.db", "catalog-20261205-100000.db"]);
        let _ = fs::remove_dir_all(&dir);
    }
}
