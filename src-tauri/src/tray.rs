//! Ícono en la bandeja de Windows: siempre está, aunque el dock o la ventana se hayan perdido de vista. Un clic
//! vuelve a mostrar CodeHub en el modo en que estaba (y reacomoda el dock). Cerrar la ventana la manda acá; para
//! salir está «Salir».

use crate::{dock, update};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};
use tauri_plugin_autostart::ManagerExt;

/// El ítem de actualizaciones, para cambiarle el texto cuando aparece una versión nueva.
struct UpdateItem(MenuItem<Wry>);

/// «Instalar versión X» si hay una nueva; si no, «Buscar actualizaciones».
pub fn set_update(app: &AppHandle, version: Option<&str>) {
    if let Some(item) = app.try_state::<UpdateItem>() {
        let text = version.map_or("Buscar actualizaciones".to_string(), |v| format!("Instalar versión {v}"));
        let _ = item.0.set_text(text);
    }
}

/// Con este argumento la abre Windows al iniciar sesión.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Entra al modo trabajo (oculta la app completa) y le avisa a la app, que es la que lo recuerda.
fn enter_work(app: &AppHandle) {
    match dock::set_mode(app.clone(), "work".to_string(), dock::bar(), Some(dock::edge_name()), Some(true)) {
        Ok(()) => {
            let _ = app.emit_to("main", "codehub-mode", "work");
        }
        Err(e) => log::error!("No se pudo entrar al modo trabajo: {e}"),
    }
}

/// Abre la app completa; si el modo trabajo está activo, el dock sigue al lado.
fn open_app(app: &AppHandle) {
    if let Err(e) = dock::show_app(app.clone()) {
        log::error!("No se pudo abrir CodeHub: {e}");
    }
}

/// Vuelve a mostrar CodeHub: en modo trabajo, reacomoda el dock (sin tocar la app); si no, abre la app.
pub fn restore(app: &AppHandle) {
    if !dock::work() {
        return open_app(app);
    }
    if let Err(e) = dock::set_mode(app.clone(), "work".to_string(), dock::bar(), Some(dock::edge_name()), Some(false)) {
        log::error!("No se pudo mostrar el dock: {e}");
    }
}

fn open_logs(app: &AppHandle) {
    let Ok(dir) = app.path().app_log_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Err(e) = std::process::Command::new("explorer").arg(&dir).spawn() {
        log::error!("No se pudo abrir la carpeta de logs: {e}");
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let version = format!("CodeHub {}{}", app.package_info().version, if cfg!(debug_assertions) { " (desarrollo)" } else { "" });
    let title = MenuItem::with_id(app, "version", &version, false, None::<&str>)?;
    let full = MenuItem::with_id(app, "full", "Abrir CodeHub", true, None::<&str>)?;
    let work = MenuItem::with_id(app, "work", "Modo trabajo", true, None::<&str>)?;
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let login = CheckMenuItem::with_id(app, "autostart", "Iniciar con Windows", true, autostart, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "Abrir carpeta de logs", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "update", "Buscar actualizaciones", true, None::<&str>)?;
    app.manage(UpdateItem(updates.clone()));
    let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&title, &sep()?, &full, &work, &sep()?, &login, &updates, &logs, &sep()?, &quit])?;

    let toggle = login.clone();
    let mut tray = TrayIconBuilder::with_id("codehub")
        .tooltip(&version)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "full" => open_app(app),
            "work" => enter_work(app),
            "autostart" => {
                let auto = app.autolaunch();
                let on = !auto.is_enabled().unwrap_or(false);
                let done = if on { auto.enable() } else { auto.disable() };
                if let Err(e) = done {
                    log::error!("No se pudo cambiar el inicio con Windows: {e}");
                }
                let _ = toggle.set_checked(auto.is_enabled().unwrap_or(false));
            }
            "logs" => open_logs(app),
            "update" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if update::pending_update().is_some() {
                        let _ = update::install_update(app).await;
                    } else if let Ok(None) = update::check(&app).await {
                        if let Some(item) = app.try_state::<UpdateItem>() {
                            let _ = item.0.set_text(format!("Estás al día ({})", app.package_info().version));
                        }
                    }
                });
            }
            "quit" => {
                dock::release(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                restore(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
