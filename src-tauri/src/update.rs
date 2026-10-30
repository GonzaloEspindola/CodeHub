//! Actualizaciones: cada tanto se fija en GitHub Releases si hay una versión nueva (firmada con la clave del
//! proyecto). Si hay, avisa en la app, el dock y la bandeja; instalarla descarga el instalador, cierra CodeHub, lo
//! actualiza y lo vuelve a abrir.

use crate::{dock, tray};
use serde::Serialize;
use std::{sync::Mutex, thread, time::Duration};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Primera revisión un rato después de abrir (para no competir con el arranque) y después cada 6 horas.
const FIRST_CHECK: Duration = Duration::from_secs(30);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

static PENDING: Mutex<Option<Update>> = Mutex::new(None);

#[derive(Serialize, Clone)]
pub struct UpdateInfo {
    version: String,
    /// Notas de la versión (el texto del release en GitHub).
    notes: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: usize,
    total: Option<u64>,
}

fn info(u: &Update) -> UpdateInfo {
    UpdateInfo { version: u.version.clone(), notes: u.body.clone().filter(|b| !b.trim().is_empty()) }
}

/// Se fija si hay una versión nueva; si hay, la deja lista para instalar y avisa a la app y a la bandeja.
pub async fn check(app: &AppHandle) -> Result<Option<UpdateInfo>, String> {
    let handle = app.clone();
    let updater = app
        .updater_builder()
        // En Windows el instalador cierra la app de golpe: antes hay que soltar la franja de la barra fija.
        .on_before_exit(move || {
            log::info!("Cerrando para instalar la actualización");
            dock::release(&handle);
        })
        .build()
        .map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| {
        log::warn!("No se pudo buscar actualizaciones: {e}");
        format!("No se pudo buscar actualizaciones: {e}")
    })?;
    let result = found.as_ref().map(info);
    if let Some(i) = &result {
        log::info!("Hay una versión nueva: {}", i.version);
        let _ = app.emit("codehub-update", i.clone());
    }
    tray::set_update(app, result.as_ref().map(|i| i.version.as_str()));
    if let Ok(mut p) = PENDING.lock() {
        *p = found;
    }
    Ok(result)
}

/// Busca actualizaciones al rato de abrir y después cada tanto. En desarrollo no (se instalaría la versión
/// publicada encima de la instalada).
pub fn watch(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK);
        loop {
            let _ = tauri::async_runtime::block_on(check(&app));
            thread::sleep(EVERY);
        }
    });
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    check(&app).await
}

#[tauri::command]
pub fn pending_update() -> Option<UpdateInfo> {
    PENDING.lock().ok().and_then(|p| p.as_ref().map(info))
}

/// Descarga e instala la versión pendiente. En Windows, CodeHub se cierra y el instalador lo vuelve a abrir.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("En desarrollo no se instalan actualizaciones.".to_string());
    }
    let update = PENDING.lock().ok().and_then(|p| p.clone()).ok_or("No hay ninguna actualización pendiente.")?;
    log::info!("Descargando la versión {}", update.version);
    let mut downloaded = 0usize;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk;
                let _ = app.emit("codehub-update-progress", Progress { downloaded, total });
            },
            || log::info!("Descarga completa"),
        )
        .await
        .map_err(|e| {
            log::error!("No se pudo instalar la actualización: {e}");
            format!("No se pudo instalar la actualización: {e}")
        })?;
    // Fuera de Windows el instalador no reinicia solo.
    app.restart();
}
