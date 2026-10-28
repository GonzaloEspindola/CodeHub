//! Ícono en la bandeja de Windows: siempre está, aunque el dock o la ventana se hayan perdido de vista. Un clic
//! vuelve a mostrar CodeHub en el modo en que estaba (y reacomoda el dock). Cerrar la ventana la manda acá; para
//! salir está «Salir».

use crate::dock;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_autostart::ManagerExt;

/// Con este argumento la abre Windows al iniciar sesión.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Cambia de modo desde Rust y le avisa a la app, que es la que lo recuerda para el próximo inicio.
fn show(app: &AppHandle, mode: &str) {
    match dock::set_mode(app.clone(), mode.to_string(), dock::bar()) {
        Ok(()) => {
            let _ = app.emit_to("main", "codehub-mode", mode);
        }
        Err(e) => log::error!("No se pudo mostrar CodeHub ({mode}): {e}"),
    }
}

/// Vuelve a mostrar CodeHub en el modo en que estaba.
pub fn restore(app: &AppHandle) {
    show(app, if dock::work() { "work" } else { "full" });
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
    let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&title, &sep()?, &full, &work, &sep()?, &login, &logs, &sep()?, &quit])?;

    let toggle = login.clone();
    let mut tray = TrayIconBuilder::with_id("codehub")
        .tooltip(&version)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "full" => show(app, "full"),
            "work" => show(app, "work"),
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
