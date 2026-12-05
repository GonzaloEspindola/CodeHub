//! Encastrar ventanas: mientras se arrastra cualquier ventana con Ctrl apretado, aparecen encima las zonas de la
//! disposición del grupo que se está usando. Al soltarla sobre una zona, la ventana se acomoda ahí y queda vinculada
//! al grupo: «traer al frente» la trae con las demás y la vuelve a dejar en esa zona.

use crate::layout::{self, Frac};
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

static APP: OnceLock<AppHandle> = OnceLock::new();
/// La ventana que se está arrastrando.
static DRAGGING: Mutex<Option<isize>> = Mutex::new(None);
/// La zona bajo el cursor (la informa la ventana de zonas).
static HOVER: Mutex<Option<Frac>> = Mutex::new(None);
static SHOWN: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Clone)]
struct Show {
    /// Grupo al que se va a sumar la ventana, si hay uno.
    group: Option<String>,
}

/// Cursor como fracción del área de las zonas.
#[derive(Serialize, Clone)]
struct Cursor {
    x: f64,
    y: f64,
}

/// La ventana de zonas informa sobre qué zona está el cursor (o ninguna).
#[tauri::command]
pub fn zones_hover(zone: Option<Frac>) {
    if let Ok(mut h) = HOVER.lock() {
        *h = zone;
    }
}

fn show(app: &AppHandle, dragged: isize) {
    let (Some(overlay), Some((x, y, w, h))) = (app.get_webview_window("zones"), layout::area(app)) else { return };
    if let Ok(mut hv) = HOVER.lock() {
        *hv = None;
    }
    let _ = overlay.set_position(PhysicalPosition::new(x, y));
    let _ = overlay.set_size(PhysicalSize::new(w as u32, h as u32));
    let _ = app.emit_to("zones", "zones-show", Show { group: layout::link_target(dragged) });
    if let Ok(hwnd) = overlay.hwnd() {
        win::show(hwnd.0 as isize);
    }
    SHOWN.store(true, Ordering::SeqCst);
}

fn hide(app: &AppHandle) {
    if !SHOWN.swap(false, Ordering::SeqCst) {
        return;
    }
    if let Some(Ok(hwnd)) = app.get_webview_window("zones").map(|o| o.hwnd()) {
        win::hide(hwnd.0 as isize);
    }
}

/// Mientras dura el arrastre: muestra u oculta las zonas según Ctrl y le pasa el cursor a la ventana de zonas.
fn follow(app: AppHandle) {
    thread::spawn(move || {
        while DRAGGING.lock().is_ok_and(|d| d.is_some()) {
            let dragged = DRAGGING.lock().ok().and_then(|d| *d).unwrap_or(0);
            let ctrl = win::ctrl_down();
            if ctrl && !SHOWN.load(Ordering::SeqCst) {
                show(&app, dragged);
            } else if !ctrl {
                hide(&app);
            }
            if SHOWN.load(Ordering::SeqCst) {
                if let (Some((cx, cy)), Some((x, y, w, h))) = (win::cursor(), layout::area(&app)) {
                    let at = Cursor { x: (cx - x) as f64 / w as f64, y: (cy - y) as f64 / h as f64 };
                    let _ = app.emit_to("zones", "zones-cursor", at);
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
        hide(&app);
    });
}

fn on_start(hwnd: isize) {
    let Some(app) = APP.get() else { return };
    if let Ok(mut d) = DRAGGING.lock() {
        *d = Some(hwnd);
    }
    follow(app.clone());
}

fn on_end(hwnd: isize) {
    let Some(app) = APP.get() else { return };
    // Lo que había al soltar, antes de que el seguimiento oculte las zonas.
    let zone = if SHOWN.load(Ordering::SeqCst) { HOVER.lock().ok().and_then(|h| *h) } else { None };
    if let Ok(mut d) = DRAGGING.lock() {
        *d = None;
    }
    let Some(zone) = zone else { return };
    let app = app.clone();
    thread::spawn(move || {
        // Windows termina su propio acomodo (por ejemplo, al soltar contra un borde) y después va el nuestro.
        thread::sleep(Duration::from_millis(80));
        layout::place_in(&app, hwnd, Some(zone));
        match layout::link_target(hwnd) {
            Some(group) => {
                log::info!("Ventana encastrada y vinculada al grupo {group}");
                layout::link(&app, &group, hwnd, zone);
            }
            None => log::info!("Ventana encastrada (sin grupo para vincular)"),
        }
    });
}

/// Prepara la ventana de zonas (no recibe clics ni foco) y empieza a escuchar los arrastres de ventanas.
pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if let Some(overlay) = app.get_webview_window("zones") {
        let _ = overlay.set_ignore_cursor_events(true);
        if let Ok(hwnd) = overlay.hwnd() {
            win::no_activate(hwnd.0 as isize);
        }
    }
    win::listen(on_start, on_end);
}

#[cfg(windows)]
pub(crate) mod win {
    use std::sync::OnceLock;
    use windows_sys::Win32::{
        Foundation::{HWND, POINT},
        UI::{
            Accessibility::{SetWinEventHook, HWINEVENTHOOK},
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_LBUTTON},
            WindowsAndMessaging::{
                DispatchMessageW, GetCursorPos, GetMessageW, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos,
                ShowWindow, TranslateMessage, EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZESTART, GWL_EXSTYLE,
                HWND_TOPMOST, MSG, OBJID_WINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
                WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WS_EX_NOACTIVATE,
            },
        },
    };

    type Handler = fn(isize);
    static HANDLERS: OnceLock<(Handler, Handler)> = OnceLock::new();

    unsafe extern "system" fn on_event(_: HWINEVENTHOOK, event: u32, hwnd: HWND, object: i32, _: i32, _: u32, _: u32) {
        let Some((start, end)) = HANDLERS.get() else { return };
        if object != OBJID_WINDOW || hwnd.is_null() {
            return;
        }
        match event {
            EVENT_SYSTEM_MOVESIZESTART => start(hwnd as isize),
            EVENT_SYSTEM_MOVESIZEEND => end(hwnd as isize),
            _ => {}
        }
    }

    /// Escucha cuando empieza y termina el arrastre de una ventana de otro programa. El gancho necesita un hilo con
    /// su propio ciclo de mensajes.
    pub fn listen(start: Handler, end: Handler) {
        if HANDLERS.set((start, end)).is_err() {
            return;
        }
        std::thread::spawn(|| {
            // SAFETY: el gancho y el ciclo de mensajes viven en este hilo mientras dure la app.
            unsafe {
                let hook = SetWinEventHook(
                    EVENT_SYSTEM_MOVESIZESTART,
                    EVENT_SYSTEM_MOVESIZEEND,
                    std::ptr::null_mut(),
                    Some(on_event),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
                if hook.is_null() {
                    log::warn!("No se pudo escuchar el arrastre de ventanas: no van a aparecer las zonas con Ctrl");
                    return;
                }
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
    }

    pub fn ctrl_down() -> bool {
        // SAFETY: sin punteros.
        unsafe { GetAsyncKeyState(VK_CONTROL as i32) < 0 }
    }

    /// Si el botón izquierdo del mouse sigue apretado.
    pub fn left_down() -> bool {
        // SAFETY: sin punteros.
        unsafe { GetAsyncKeyState(VK_LBUTTON as i32) < 0 }
    }

    pub fn cursor() -> Option<(i32, i32)> {
        let mut p = POINT { x: 0, y: 0 };
        // SAFETY: puntero a una variable local.
        (unsafe { GetCursorPos(&mut p) } != 0).then_some((p.x, p.y))
    }

    /// La ventana de zonas nunca toma el foco (si lo tomara, cortaría el arrastre).
    pub fn no_activate(hwnd: isize) {
        // SAFETY: es una ventana nuestra.
        unsafe {
            let style = GetWindowLongPtrW(hwnd as HWND, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd as HWND, GWL_EXSTYLE, style | WS_EX_NOACTIVATE as isize);
        }
    }

    pub fn show(hwnd: isize) {
        // SAFETY: es una ventana nuestra.
        unsafe {
            SetWindowPos(hwnd as HWND, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }

    pub fn hide(hwnd: isize) {
        // SAFETY: es una ventana nuestra.
        unsafe { ShowWindow(hwnd as HWND, SW_HIDE) };
    }
}

#[cfg(not(windows))]
pub(crate) mod win {
    pub fn listen(_: fn(isize), _: fn(isize)) {}
    pub fn ctrl_down() -> bool {
        false
    }
    pub fn left_down() -> bool {
        false
    }
    pub fn cursor() -> Option<(i32, i32)> {
        None
    }
    pub fn no_activate(_: isize) {}
    pub fn show(_: isize) {}
    pub fn hide(_: isize) {}
}
