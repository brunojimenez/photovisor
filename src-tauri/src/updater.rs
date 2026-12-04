//! Buscar e instalar actualizaciones desde GitHub Releases (plugin updater de Tauri, firmado).
//!
//! Solo existe en la build con `--features updater` (la que se publica en GitHub). La de Microsoft Store
//! va sin él: la Store exige que el instalador no cambie después de enviarlo y actualiza por su cuenta.
//! Sin el feature, los comandos responden que no hay actualizador y la interfaz esconde el botón.

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
}

#[tauri::command]
pub fn updates_supported() -> bool {
    cfg!(feature = "updater")
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn update_check(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| UpdateInfo { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() }))
}

#[cfg(feature = "updater")]
#[tauri::command]
pub async fn update_install(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("ya tienes la última versión")?;
    crate::applog::log("info", &format!("instalando la actualización {}", update.version));
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn update_check() -> Result<Option<UpdateInfo>, String> {
    Err("esta versión se actualiza desde Microsoft Store".to_string())
}

#[cfg(not(feature = "updater"))]
#[tauri::command]
pub async fn update_install() -> Result<(), String> {
    Err("esta versión se actualiza desde Microsoft Store".to_string())
}
