//! Lo guardado (`store.json`). Se escribe de forma atómica (archivo temporal + renombrar) con una copia del anterior,
//! y si el archivo aparece roto se recupera la copia en vez de arrancar vacío y pisarlo.
//!
//! La versión instalada y la de desarrollo usan los mismos datos. Para que un error no se lleve todo, cada día se
//! guarda una copia en `backups/` (se conservan las últimas). La carpeta se puede cambiar (por ejemplo, a una de
//! OneDrive o Google Drive para tenerlos en la nube); `location.json`, en la carpeta de la app, dice cuál es.
//! Si el archivo cambia desde afuera (la otra versión abierta, la sincronización de la nube), las ventanas recargan.

use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

const EMPTY: &str = r#"{"groups":[]}"#;
const STORE: &str = "store.json";
/// Copias diarias que se conservan.
const KEEP_BACKUPS: usize = 30;
/// Igual que `STORE_CHANGED` en api.ts.
const CHANGED_EVENT: &str = "codehub-store-changed";

/// Cuándo quedó escrito el archivo por última vez desde acá (para no confundir lo propio con un cambio de afuera).
static LAST_WRITE: Mutex<Option<SystemTime>> = Mutex::new(None);

fn app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// La carpeta elegida, si se eligió una.
fn custom_dir(app: &AppHandle) -> Option<PathBuf> {
    let text = fs::read_to_string(app_dir(app).ok()?.join("location.json")).ok()?;
    let dir = serde_json::from_str::<serde_json::Value>(&text).ok()?.get("dir")?.as_str()?.to_string();
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match custom_dir(app) {
        Some(dir) => dir,
        None => app_dir(app)?,
    };
    fs::create_dir_all(&dir).map_err(|e| format!("No se pudo usar la carpeta de datos {}: {e}", dir.display()))?;
    Ok(dir)
}

fn valid(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object())
}

fn modified(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Antes, desarrollo tenía sus datos aparte (en `dev/`). La primera vez se unifican: queda el más reciente de los dos
/// y el otro se guarda en `backups/`, por las dudas.
fn unify(app: &AppHandle) {
    let Ok(root) = app_dir(app) else { return };
    let dev_dir = root.join("dev");
    let dev = dev_dir.join(STORE);
    if !dev.exists() {
        return;
    }
    let main = root.join(STORE);
    let backups = root.join("backups");
    let _ = fs::create_dir_all(&backups);
    let stamp = now_secs();
    let dev_newer = match (modified(&dev), modified(&main)) {
        (Some(d), Some(m)) => d > m,
        (Some(_), None) => true,
        _ => false,
    };
    if main.exists() {
        let _ = fs::copy(&main, backups.join(format!("store-instalada-{stamp}.json")));
    }
    let _ = fs::copy(&dev, backups.join(format!("store-desarrollo-{stamp}.json")));
    if dev_newer && fs::read_to_string(&dev).is_ok_and(|t| valid(&t)) {
        let _ = fs::copy(&dev, &main);
    }
    let _ = fs::rename(&dev_dir, root.join(format!("dev-unificado-{stamp}")));
    log::info!(
        "Datos unificados: se quedó con los de {} (las dos copias están en {})",
        if dev_newer { "desarrollo" } else { "la versión instalada" },
        backups.display()
    );
}

#[tauri::command]
pub fn load_store(app: AppHandle) -> Result<String, String> {
    unify(&app);
    let dir = data_dir(&app)?;
    let (main, backup) = (dir.join(STORE), dir.join("store.json.bak"));
    match fs::read_to_string(&main) {
        Ok(text) if valid(&text) => {
            remember_write(&main);
            return Ok(text);
        }
        Ok(_) => {
            // Se aparta el archivo roto (para poder revisarlo) y se sigue con la copia.
            let broken = dir.join(format!("store.broken-{}.json", now_secs()));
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
    let (main, backup, temp) = (dir.join(STORE), dir.join("store.json.bak"), dir.join("store.json.tmp"));
    if fs::read_to_string(&main).is_ok_and(|t| valid(&t)) {
        let _ = fs::copy(&main, &backup);
        daily_backup(&dir, &main);
    }
    fs::write(&temp, &data).map_err(|e| format!("No se pudo guardar: {e}"))?;
    // En Windows, renombrar reemplaza el archivo de una vez: nunca queda a medio escribir.
    fs::rename(&temp, &main).map_err(|e| format!("No se pudo guardar: {e}"))?;
    remember_write(&main);
    Ok(())
}

fn remember_write(main: &Path) {
    if let Ok(mut last) = LAST_WRITE.lock() {
        *last = modified(main);
    }
}

/// La primera vez que se guarda cada día, una copia de cómo estaba. Se borran las más viejas.
fn daily_backup(dir: &Path, main: &Path) {
    let backups = dir.join("backups");
    let path = backups.join(format!("store-{}.json", today()));
    if path.exists() || fs::create_dir_all(&backups).is_err() {
        return;
    }
    if fs::copy(main, &path).is_err() {
        return;
    }
    let mut daily: Vec<PathBuf> = fs::read_dir(&backups)
        .map(|r| r.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    // Solo las diarias (store-AAAA-MM-DD.json); las de la unificación se quedan.
    daily.retain(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.len() == 21 && n.starts_with("store-20")));
    daily.sort();
    for old in daily.iter().take(daily.len().saturating_sub(KEEP_BACKUPS)) {
        let _ = fs::remove_file(old);
    }
}

/// Mira cada tanto si el archivo cambió desde afuera; si cambió (y está sano), las ventanas recargan.
pub fn watch(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(1500));
        let Ok(main) = data_dir(&app).map(|d| d.join(STORE)) else { continue };
        let Some(now) = modified(&main) else { continue };
        let known = LAST_WRITE.lock().ok().and_then(|l| *l);
        if known == Some(now) {
            continue;
        }
        // La primera vez solo se toma nota.
        let first = known.is_none();
        remember_write(&main);
        if !first && fs::read_to_string(&main).is_ok_and(|t| valid(&t)) {
            log::info!("store.json cambió desde afuera; se recarga");
            let _ = app.emit(CHANGED_EVENT, "disk");
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataLocation {
    dir: String,
    /// Si es la carpeta de siempre (y no una elegida).
    default: bool,
    backups: usize,
    /// Fecha (AAAA-MM-DD) de la última copia diaria.
    last_backup: Option<String>,
}

#[tauri::command]
pub fn data_location(app: AppHandle) -> Result<DataLocation, String> {
    let dir = data_dir(&app)?;
    let mut names: Vec<String> = fs::read_dir(dir.join("backups"))
        .map(|r| r.flatten().filter_map(|e| e.file_name().into_string().ok()).collect())
        .unwrap_or_default();
    names.retain(|n| n.ends_with(".json"));
    names.sort();
    let last_backup = names.iter().rev().find(|n| n.len() == 21).map(|n| n[6..16].to_string());
    Ok(DataLocation { dir: dir.display().to_string(), default: custom_dir(&app).is_none(), backups: names.len(), last_backup })
}

/// Cambia la carpeta de datos (`None` = la de siempre). Si en la nueva ya hay datos (por ejemplo, de otra PC que
/// sincroniza la misma carpeta), se usan esos; si no, se copian los actuales. Lo de antes queda donde estaba.
#[tauri::command]
pub fn set_data_location(app: AppHandle, dir: Option<String>) -> Result<DataLocation, String> {
    let current = data_dir(&app)?.join(STORE);
    let target = match &dir {
        Some(d) => PathBuf::from(d),
        None => app_dir(&app)?,
    };
    fs::create_dir_all(&target).map_err(|e| format!("No se pudo usar {}: {e}", target.display()))?;
    let next = target.join(STORE);
    let adopted = fs::read_to_string(&next).is_ok_and(|t| valid(&t));
    if !adopted && current.exists() && current != next {
        fs::copy(&current, &next).map_err(|e| format!("No se pudieron copiar los datos a {}: {e}", target.display()))?;
    }
    let location = app_dir(&app)?.join("location.json");
    match &dir {
        Some(d) => fs::write(&location, serde_json::json!({ "dir": d }).to_string()),
        None => fs::remove_file(&location).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }),
    }
    .map_err(|e| e.to_string())?;
    log::info!("Carpeta de datos: {} ({})", target.display(), if adopted { "se usaron los datos que ya había" } else { "se copiaron los actuales" });
    remember_write(&next);
    let _ = app.emit(CHANGED_EVENT, "disk");
    data_location(app)
}

#[tauri::command]
pub fn open_data_dir(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    std::process::Command::new("explorer").arg(&dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Segundos desde 1970, para nombrar archivos sin pisar otros.
fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// La fecha de hoy (hora local de Windows no hace falta: alcanza con UTC para una copia por día), AAAA-MM-DD.
fn today() -> String {
    let days = (now_secs() / 86_400) as i64;
    // Días desde 1970 a fecha civil (algoritmo de Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn today_has_iso_shape() {
        let t = super::today();
        assert_eq!(t.len(), 10);
        assert!(t.starts_with("20"));
    }
}
