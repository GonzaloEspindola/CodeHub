//! Lo guardado (`store.json`). Se escribe de forma atómica (archivo temporal + renombrar) con una copia del anterior,
//! y si el archivo aparece roto se recupera la copia en vez de arrancar vacío y pisarlo.
//!
//! En desarrollo (`tauri dev`) se usa una carpeta aparte, para no tocar los datos de la versión instalada.

use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager};

const EMPTY: &str = r#"{"groups":[]}"#;

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = if cfg!(debug_assertions) { dir.join("dev") } else { dir };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn valid(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object())
}

/// En desarrollo, la primera vez arranca con una copia de los datos reales (para probar con algo).
fn seed_dev(app: &AppHandle, main: &PathBuf) {
    if !cfg!(debug_assertions) || main.exists() {
        return;
    }
    if let Ok(real) = app.path().app_data_dir().map(|d| d.join("store.json")) {
        if fs::copy(&real, main).is_ok() {
            log::info!("Datos de desarrollo creados como copia de {}", real.display());
        }
    }
}

#[tauri::command]
pub fn load_store(app: AppHandle) -> Result<String, String> {
    let dir = data_dir(&app)?;
    let (main, backup) = (dir.join("store.json"), dir.join("store.json.bak"));
    seed_dev(&app, &main);
    match fs::read_to_string(&main) {
        Ok(text) if valid(&text) => return Ok(text),
        Ok(_) => {
            // Se aparta el archivo roto (para poder revisarlo) y se sigue con la copia.
            let stamp = now_secs();
            let broken = dir.join(format!("store.broken-{stamp}.json"));
            log::error!("store.json no es válido; se movió a {}", broken.display());
            let _ = fs::rename(&main, &broken);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("No se pudo leer {}: {e}", main.display())),
    }
    match fs::read_to_string(&backup) {
        Ok(text) if valid(&text) => {
            log::warn!("Se recuperaron los datos desde {}", backup.display());
            Ok(text)
        }
        _ => Ok(EMPTY.to_string()),
    }
}

#[tauri::command]
pub fn save_store(app: AppHandle, data: String) -> Result<(), String> {
    if !valid(&data) {
        log::error!("Se intentó guardar datos inválidos; se ignoró");
        return Err("Los datos a guardar no son válidos.".to_string());
    }
    let dir = data_dir(&app)?;
    let (main, backup, temp) = (dir.join("store.json"), dir.join("store.json.bak"), dir.join("store.json.tmp"));
    if fs::read_to_string(&main).is_ok_and(|t| valid(&t)) {
        let _ = fs::copy(&main, &backup);
    }
    fs::write(&temp, &data).map_err(|e| format!("No se pudo guardar: {e}"))?;
    // En Windows, renombrar reemplaza el archivo de una vez: nunca queda a medio escribir.
    fs::rename(&temp, &main).map_err(|e| format!("No se pudo guardar: {e}"))
}

/// Segundos desde 1970, para nombrar archivos sin pisar otros.
fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
