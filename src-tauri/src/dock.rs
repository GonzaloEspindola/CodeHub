//! Modo trabajo: la ventana principal se oculta y queda el dock, una ventana sin bordes pegada al borde izquierdo.
//! Tiene dos estilos: oculto (una pestaña que se despliega al acercar el mouse) y barra fija, que reserva su franja
//! de pantalla como la barra de tareas de Windows (las ventanas maximizadas ocupan el resto).

use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Plegado: solo la pestaña del borde (en píxeles lógicos).
const HANDLE: (f64, f64) = (18.0, 96.0);
/// Barra fija: el ancho de la franja reservada.
const BAR_WIDTH: f64 = 76.0;
/// Desplegado: la barra de grupos más el panel de acciones rápidas, a todo el alto.
const OPEN_WIDTH: f64 = 420.0;

/// Si el dock está como barra fija (y no como pestaña oculta).
static BAR: AtomicBool = AtomicBool::new(false);
/// Si está en modo trabajo (dock) y no en la app completa.
static WORK: AtomicBool = AtomicBool::new(false);

pub fn bar() -> bool {
    BAR.load(Ordering::SeqCst)
}

pub fn work() -> bool {
    WORK.load(Ordering::SeqCst)
}

fn window(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    app.get_webview_window(label).ok_or_else(|| format!("No existe la ventana «{label}»."))
}

fn monitor_of(win: &WebviewWindow) -> Result<Monitor, String> {
    win.current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
        .ok_or_else(|| "No se encontró ningún monitor.".to_string())
}

#[cfg(windows)]
mod appbar {
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::{
        Foundation::{HWND, RECT},
        UI::Shell::{SHAppBarMessage, ABE_LEFT, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS, APPBARDATA},
    };

    static REGISTERED: AtomicBool = AtomicBool::new(false);
    /// WM_APP + 1: Windows exige un mensaje para avisos de la barra, aunque no los usemos.
    const CALLBACK: u32 = 0x8001;

    fn data(hwnd: HWND) -> APPBARDATA {
        // SAFETY: APPBARDATA es una estructura C plana; todo en cero es un valor válido.
        let mut d: APPBARDATA = unsafe { std::mem::zeroed() };
        d.cbSize = std::mem::size_of::<APPBARDATA>() as u32;
        d.hWnd = hwnd;
        d
    }

    /// Reserva el rectángulo pedido contra el borde izquierdo; devuelve el que Windows concede.
    pub fn reserve(hwnd: HWND, wanted: RECT) -> RECT {
        let width = wanted.right - wanted.left;
        let mut d = data(hwnd);
        // SAFETY: `d` vive durante cada llamada y `hwnd` es la ventana del dock.
        unsafe {
            if !REGISTERED.swap(true, Ordering::SeqCst) {
                d.uCallbackMessage = CALLBACK;
                SHAppBarMessage(ABM_NEW, &mut d);
            }
            d.uEdge = ABE_LEFT;
            d.rc = wanted;
            SHAppBarMessage(ABM_QUERYPOS, &mut d);
            d.rc.right = d.rc.left + width;
            SHAppBarMessage(ABM_SETPOS, &mut d);
        }
        d.rc
    }

    pub fn release(hwnd: HWND) {
        if REGISTERED.swap(false, Ordering::SeqCst) {
            let mut d = data(hwnd);
            // SAFETY: igual que en `reserve`.
            unsafe { SHAppBarMessage(ABM_REMOVE, &mut d) };
        }
    }
}

/// Barra fija: reserva la franja izquierda del monitor y ubica el dock ahí (angosto, o ancho con el panel abierto).
#[cfg(windows)]
fn place_bar(dock: &WebviewWindow, monitor: &Monitor, open: bool) -> Result<(), String> {
    use windows_sys::Win32::Foundation::RECT;
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let (mon, area) = (monitor.position(), monitor.work_area());
    // A lo alto del área de trabajo, para no quedar debajo de una barra de tareas abajo o arriba.
    let wanted = RECT {
        left: mon.x,
        top: area.position.y,
        right: mon.x + px(BAR_WIDTH),
        bottom: area.position.y + area.size.height as i32,
    };
    let hwnd = dock.hwnd().map_err(|e| e.to_string())?.0 as windows_sys::Win32::Foundation::HWND;
    let rc = appbar::reserve(hwnd, wanted);
    let width = if open { px(OPEN_WIDTH) } else { rc.right - rc.left };
    dock.set_size(PhysicalSize::new(width as u32, (rc.bottom - rc.top) as u32)).map_err(|e| e.to_string())?;
    dock.set_position(PhysicalPosition::new(rc.left, rc.top)).map_err(|e| e.to_string())
}

/// Fuera de Windows no hay franja reservada: la barra flota pegada al borde.
#[cfg(not(windows))]
fn place_bar(dock: &WebviewWindow, monitor: &Monitor, open: bool) -> Result<(), String> {
    let area = monitor.work_area();
    let px = |v: f64| (v * monitor.scale_factor()).round() as u32;
    let width = px(if open { OPEN_WIDTH } else { BAR_WIDTH });
    dock.set_size(PhysicalSize::new(width, area.size.height)).map_err(|e| e.to_string())?;
    dock.set_position(area.position).map_err(|e| e.to_string())
}

/// Libera la franja reservada por la barra fija, si la hay. Hay que llamarla antes de ocultar el dock o salir.
pub fn release(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(hwnd) = app.get_webview_window("dock").and_then(|d| d.hwnd().ok()) {
        appbar::release(hwnd.0 as windows_sys::Win32::Foundation::HWND);
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Pestaña oculta: contra el borde izquierdo del área de trabajo (sin la barra de tareas) de `monitor`.
fn place(dock: &WebviewWindow, monitor: &Monitor, open: bool) -> Result<(), String> {
    if BAR.load(Ordering::SeqCst) {
        return place_bar(dock, monitor, open);
    }
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as u32;
    let (size, y) = if open {
        (PhysicalSize::new(px(OPEN_WIDTH), area.size.height), area.position.y)
    } else {
        let h = px(HANDLE.1);
        (PhysicalSize::new(px(HANDLE.0), h), area.position.y + (area.size.height.saturating_sub(h) / 2) as i32)
    };
    dock.set_size(size).map_err(|e| e.to_string())?;
    dock.set_position(PhysicalPosition::new(area.position.x, y)).map_err(|e| e.to_string())
}

/// Muestra la app completa. No toca el dock: el modo trabajo sigue activo al lado.
#[tauri::command]
pub fn show_app(app: AppHandle) -> Result<(), String> {
    let main = window(&app, "main")?;
    main.show().map_err(|e| e.to_string())?;
    let _ = main.unminimize();
    main.set_focus().map_err(|e| e.to_string())
}

/// `work`: muestra el dock (como barra fija si `bar`) y, si `hide_app`, oculta la app completa. Cualquier otro
/// valor apaga el modo trabajo (oculta el dock) y muestra la app.
#[tauri::command]
pub fn set_mode(app: AppHandle, mode: String, bar: bool, hide_app: Option<bool>) -> Result<(), String> {
    log::info!("Modo {mode}{}", if mode == "work" && bar { " (barra fija)" } else { "" });
    let main = window(&app, "main")?;
    let dock = window(&app, "dock")?;
    if mode == "work" {
        // Si ya estaba en modo trabajo (cambio de estilo), se queda en el monitor del dock.
        let anchor = if dock.is_visible().unwrap_or(false) { &dock } else { &main };
        let monitor = monitor_of(anchor)?;
        if !bar {
            release(&app);
        }
        BAR.store(bar, Ordering::SeqCst);
        WORK.store(true, Ordering::SeqCst);
        // Siempre encima, para que «Mostrar escritorio» (Win+D) no la tape; con una app en pantalla completa la barra
        // fija se corre atrás (ver `watch_fullscreen`).
        dock.set_always_on_top(true).map_err(|e| e.to_string())?;
        // Primero en su lugar y después visible: si no, aparece un instante donde estaba (o donde Windows la pone).
        place(&dock, &monitor, false)?;
        dock.show().map_err(|e| e.to_string())?;
        let _ = dock.emit_to("dock", "codehub-dock-style", bar);
        if hide_app.unwrap_or(true) {
            main.hide().map_err(|e| e.to_string())?;
        }
        Ok(())
    } else {
        WORK.store(false, Ordering::SeqCst);
        release(&app);
        dock.hide().map_err(|e| e.to_string())?;
        show_app(app)
    }
}

/// Pliega o despliega el dock donde está.
#[tauri::command]
pub fn dock_layout(app: AppHandle, open: bool) -> Result<(), String> {
    let dock = window(&app, "dock")?;
    let monitor = monitor_of(&dock)?;
    place(&dock, &monitor, open)
}

/// La barra fija queda siempre encima, salvo cuando en su monitor hay una app en pantalla completa (un video, una
/// presentación): ahí se corre atrás, como la barra de tareas, y vuelve cuando la app deja de estar adelante.
pub fn watch_fullscreen(app: AppHandle) {
    thread::spawn(move || {
        let mut top = true;
        loop {
            thread::sleep(Duration::from_millis(700));
            let Some(dock) = app.get_webview_window("dock") else { continue };
            if !bar() || !dock.is_visible().unwrap_or(false) {
                top = true;
                continue;
            }
            let Ok(Some(monitor)) = dock.current_monitor() else { continue };
            let want = !fullscreen::covers(*monitor.position(), *monitor.size());
            if want != top {
                top = want;
                let _ = dock.set_always_on_top(want);
            }
        }
    });
}

#[cfg(windows)]
mod fullscreen {
    use tauri::{PhysicalPosition, PhysicalSize};
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId},
    };

    /// El escritorio y la barra de tareas también ocupan todo el monitor, pero no son apps en pantalla completa.
    const SHELL: &[&str] = &["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"];

    /// Si la ventana de adelante (que no sea de CodeHub ni del escritorio) cubre todo el monitor.
    pub fn covers(pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> bool {
        // SAFETY: consultas de solo lectura sobre la ventana de adelante, con punteros a variables locales.
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, &mut pid);
            if pid == std::process::id() {
                return false;
            }
            let mut class = [0u16; 64];
            let n = GetClassNameW(fg, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
            if SHELL.contains(&String::from_utf16_lossy(&class[..n]).as_str()) {
                return false;
            }
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if GetWindowRect(fg, &mut r) == 0 {
                return false;
            }
            r.left <= pos.x
                && r.top <= pos.y
                && r.right >= pos.x + size.width as i32
                && r.bottom >= pos.y + size.height as i32
        }
    }
}

#[cfg(not(windows))]
mod fullscreen {
    pub fn covers(_: tauri::PhysicalPosition<i32>, _: tauri::PhysicalSize<u32>) -> bool {
        false
    }
}
