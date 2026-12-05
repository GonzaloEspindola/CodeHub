//! Avisos en pantalla de Claude Code: una ventanita arriba o abajo al centro (sin robar el foco) cuando una sesión
//! termina o necesita permiso, con el sonido de notificación de Windows. Lo que se muestra y cuándo lo decide la
//! ventana «toast» (que lee las preferencias); acá se la ubica y se reproduce el sonido.

use crate::snap::win;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

pub const EVENT: &str = "claude-alert";
/// Ancho de la ventana (píxeles lógicos).
const WIDTH: f64 = 456.0;
/// Abajo: margen contra el borde de la pantalla (píxeles lógicos). Arriba va pegado al notch, sin margen.
const MARGIN: f64 = 14.0;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub id: String,
    pub cwd: String,
    /// waiting o done.
    pub state: &'static str,
    /// Lo que dijo Claude Code (por ejemplo, para qué pide permiso); vacío si no dijo nada.
    pub message: String,
}

/// Con el notch a la vista el aviso sale en el notch mismo (arriba, con sus colores); si no, en la ventana de avisos.
pub fn alert(app: &AppHandle, alert: Alert) {
    let notch = app.get_webview_window("main").is_some_and(|m| m.is_visible().unwrap_or(false));
    let _ = app.emit_to(if notch { "main" } else { "toast" }, EVENT, alert);
}

/// La ventana de avisos recibe clics pero nunca toma el foco: no te saca de lo que estás escribiendo.
pub fn start(app: &AppHandle) {
    if let Some(hwnd) = app.get_webview_window("toast").and_then(|w| w.hwnd().ok()) {
        win::no_activate(hwnd.0 as isize);
    }
}

/// Ubica la ventana (en el monitor donde está el mouse) con el alto de lo que muestra y la muestra.
#[tauri::command]
pub fn toast_layout(app: AppHandle, height: f64, bottom: bool) -> Result<(), String> {
    let toast = app.get_webview_window("toast").ok_or("No existe la ventana de avisos.")?;
    // Arriba sale «desde el notch»: en el monitor del notch si está a la vista, pegado al borde superior.
    let notch = app.get_webview_window("main").filter(|m| !bottom && m.is_visible().unwrap_or(false));
    let monitor = notch
        .and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| win::cursor().and_then(|(x, y)| toast.monitor_from_point(x as f64, y as f64).ok().flatten()))
        .or_else(|| toast.primary_monitor().ok().flatten())
        .ok_or("No se encontró ningún monitor.")?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (w, h, m) = ((WIDTH * scale).round() as i32, (height * scale).ceil() as i32, (MARGIN * scale).round() as i32);
    let (x, y) = if bottom {
        (area.position.x + (area.size.width as i32 - w) / 2, area.position.y + area.size.height as i32 - h - m)
    } else {
        let (pos, size) = (monitor.position(), monitor.size());
        (pos.x + (size.width as i32 - w) / 2, pos.y)
    };
    toast.set_size(PhysicalSize::new(w as u32, h as u32)).map_err(|e| e.to_string())?;
    toast.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    if let Ok(hwnd) = toast.hwnd() {
        win::show(hwnd.0 as isize);
    }
    Ok(())
}

#[tauri::command]
pub fn toast_hide(app: AppHandle) {
    if let Some(hwnd) = app.get_webview_window("toast").and_then(|w| w.hwnd().ok()) {
        win::hide(hwnd.0 as isize);
    }
}

/// El sonido de notificación de Windows (respeta el esquema de sonidos y el silencio del sistema). Para un pedido de
/// permiso, el de recordatorio, que se distingue.
#[tauri::command]
pub fn toast_sound(state: String) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC};
        let alias = if state == "waiting" { "Notification.Reminder" } else { "Notification.Default" };
        let wide: Vec<u16> = alias.encode_utf16().chain(Some(0)).collect();
        // Si el esquema no tiene ese sonido, Windows reproduce el predeterminado.
        // SAFETY: `wide` termina en 0 y vive durante la llamada (SND_ALIAS copia el nombre antes de volver).
        unsafe { PlaySoundW(wide.as_ptr(), std::ptr::null_mut(), SND_ALIAS | SND_ASYNC) };
    }
    #[cfg(not(windows))]
    let _ = state;
}
