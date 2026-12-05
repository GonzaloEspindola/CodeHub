//! Modo trabajo: la ventana principal se oculta y queda el dock, una ventana sin bordes pegada a un borde de la
//! pantalla (izquierda, derecha, arriba o abajo). Tiene dos estilos: oculto (una pestaña que se despliega al acercar
//! el mouse) y barra fija, que reserva su franja de pantalla como la barra de tareas de Windows (las ventanas
//! maximizadas ocupan el resto).

use serde::Serialize;
use std::{
    sync::atomic::{AtomicBool, AtomicU8, Ordering},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Plegado: la pestaña del borde (grosor y largo, en píxeles lógicos).
const HANDLE: (f64, f64) = (18.0, 96.0);
/// Barra fija: el grosor de la franja reservada.
const BAR: f64 = 76.0;
/// Desplegado contra un costado: la barra más el panel al lado, a todo el alto.
const OPEN_SIDE: f64 = 420.0;
/// Desplegado arriba o abajo: la barra más el panel debajo (o encima), a todo el ancho.
const OPEN_ROW: f64 = 600.0;

/// Contra qué borde de la pantalla va el dock.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

impl Edge {
    fn parse(s: &str) -> Edge {
        match s {
            "right" => Edge::Right,
            "top" => Edge::Top,
            "bottom" => Edge::Bottom,
            _ => Edge::Left,
        }
    }

    fn load() -> Edge {
        match EDGE.load(Ordering::SeqCst) {
            1 => Edge::Right,
            2 => Edge::Top,
            3 => Edge::Bottom,
            _ => Edge::Left,
        }
    }

    fn store(self) {
        EDGE.store(self as u8, Ordering::SeqCst);
    }

    /// Arriba o abajo: la barra es una fila.
    fn row(self) -> bool {
        matches!(self, Edge::Top | Edge::Bottom)
    }
}

/// Si el dock está como barra fija (y no como pestaña oculta).
static BAR_STYLE: AtomicBool = AtomicBool::new(false);
/// Si está en modo trabajo (dock) y no en la app completa.
static WORK: AtomicBool = AtomicBool::new(false);
static EDGE: AtomicU8 = AtomicU8::new(0);

pub fn bar() -> bool {
    BAR_STYLE.load(Ordering::SeqCst)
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

/// Un rectángulo en píxeles físicos: izquierda, arriba, derecha, abajo.
#[derive(Clone, Copy, Debug)]
struct Rect {
    l: i32,
    t: i32,
    r: i32,
    b: i32,
}

/// Lo que ocupa el dock desplegado a partir de la franja `rc` pegada al borde: se agranda hacia adentro.
fn grow(rc: Rect, edge: Edge, depth: i32) -> Rect {
    match edge {
        Edge::Left => Rect { r: rc.l + depth, ..rc },
        Edge::Right => Rect { l: rc.r - depth, ..rc },
        Edge::Top => Rect { b: rc.t + depth, ..rc },
        Edge::Bottom => Rect { t: rc.b - depth, ..rc },
    }
}

fn apply(dock: &WebviewWindow, rc: Rect) -> Result<(), String> {
    dock.set_size(PhysicalSize::new((rc.r - rc.l).max(1) as u32, (rc.b - rc.t).max(1) as u32))
        .map_err(|e| e.to_string())?;
    dock.set_position(PhysicalPosition::new(rc.l, rc.t)).map_err(|e| e.to_string())
}

#[cfg(windows)]
mod appbar {
    use super::{Edge, Rect};
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::{
        Foundation::{HWND, RECT},
        UI::Shell::{
            SHAppBarMessage, ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS,
            APPBARDATA,
        },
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

    /// Reserva la franja pedida contra `edge` (de grosor `thick`); devuelve la que Windows concede.
    pub fn reserve(hwnd: HWND, edge: Edge, wanted: Rect, thick: i32) -> Rect {
        let mut d = data(hwnd);
        // SAFETY: `d` vive durante cada llamada y `hwnd` es la ventana del dock.
        unsafe {
            if !REGISTERED.swap(true, Ordering::SeqCst) {
                d.uCallbackMessage = CALLBACK;
                SHAppBarMessage(ABM_NEW, &mut d);
            }
            d.uEdge = match edge {
                Edge::Left => ABE_LEFT,
                Edge::Right => ABE_RIGHT,
                Edge::Top => ABE_TOP,
                Edge::Bottom => ABE_BOTTOM,
            };
            d.rc = RECT { left: wanted.l, top: wanted.t, right: wanted.r, bottom: wanted.b };
            // Windows corre el rectángulo si hay otra barra (la de tareas) en ese borde; el grosor se repone después.
            SHAppBarMessage(ABM_QUERYPOS, &mut d);
            match edge {
                Edge::Left => d.rc.right = d.rc.left + thick,
                Edge::Right => d.rc.left = d.rc.right - thick,
                Edge::Top => d.rc.bottom = d.rc.top + thick,
                Edge::Bottom => d.rc.top = d.rc.bottom - thick,
            }
            SHAppBarMessage(ABM_SETPOS, &mut d);
        }
        Rect { l: d.rc.left, t: d.rc.top, r: d.rc.right, b: d.rc.bottom }
    }

    pub fn release(hwnd: HWND) {
        if REGISTERED.swap(false, Ordering::SeqCst) {
            let mut d = data(hwnd);
            // SAFETY: igual que en `reserve`.
            unsafe { SHAppBarMessage(ABM_REMOVE, &mut d) };
        }
    }
}

/// El monitor y su área de trabajo (sin barras), como rectángulos.
fn bounds(monitor: &Monitor) -> (Rect, Rect) {
    let (p, s) = (monitor.position(), monitor.size());
    let a = monitor.work_area();
    (
        Rect { l: p.x, t: p.y, r: p.x + s.width as i32, b: p.y + s.height as i32 },
        Rect {
            l: a.position.x,
            t: a.position.y,
            r: a.position.x + a.size.width as i32,
            b: a.position.y + a.size.height as i32,
        },
    )
}

/// La franja contra el borde: pegada al borde del monitor y, a lo largo, dentro del área de trabajo (para no quedar
/// debajo de la barra de tareas si está en otro borde).
fn strip(mon: Rect, area: Rect, edge: Edge, thick: i32) -> Rect {
    match edge {
        Edge::Left => Rect { l: mon.l, t: area.t, r: mon.l + thick, b: area.b },
        Edge::Right => Rect { l: mon.r - thick, t: area.t, r: mon.r, b: area.b },
        Edge::Top => Rect { l: area.l, t: mon.t, r: area.r, b: mon.t + thick },
        Edge::Bottom => Rect { l: area.l, t: mon.b - thick, r: area.r, b: mon.b },
    }
}

fn open_depth(edge: Edge, px: impl Fn(f64) -> i32) -> i32 {
    px(if edge.row() { OPEN_ROW } else { OPEN_SIDE })
}

/// Barra fija: reserva la franja del borde y ubica el dock ahí (angosto, o ancho con el panel abierto).
#[cfg(windows)]
fn place_bar(dock: &WebviewWindow, monitor: &Monitor, edge: Edge, open: bool) -> Result<(), String> {
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let (mon, area) = bounds(monitor);
    let hwnd = dock.hwnd().map_err(|e| e.to_string())?.0 as windows_sys::Win32::Foundation::HWND;
    let rc = appbar::reserve(hwnd, edge, strip(mon, area, edge, px(BAR)), px(BAR));
    apply(dock, if open { grow(rc, edge, open_depth(edge, px)) } else { rc })
}

/// Fuera de Windows no hay franja reservada: la barra flota pegada al borde del área de trabajo.
#[cfg(not(windows))]
fn place_bar(dock: &WebviewWindow, monitor: &Monitor, edge: Edge, open: bool) -> Result<(), String> {
    let px = |v: f64| (v * monitor.scale_factor()).round() as i32;
    let (_, area) = bounds(monitor);
    let rc = strip(area, area, edge, px(BAR));
    apply(dock, if open { grow(rc, edge, open_depth(edge, px)) } else { rc })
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

/// La pestaña plegada: centrada sobre el borde del área de trabajo.
fn handle_rect(area: Rect, edge: Edge, thick: i32, len: i32) -> Rect {
    let s = strip(area, area, edge, thick);
    if edge.row() {
        let l = s.l + (s.r - s.l - len) / 2;
        Rect { l, r: l + len, ..s }
    } else {
        let t = s.t + (s.b - s.t - len) / 2;
        Rect { t, b: t + len, ..s }
    }
}

/// Ubica el dock según el estilo y el borde elegidos.
fn place(dock: &WebviewWindow, monitor: &Monitor, open: bool) -> Result<(), String> {
    let edge = Edge::load();
    if bar() {
        return place_bar(dock, monitor, edge, open);
    }
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let (_, area) = bounds(monitor);
    if open {
        apply(dock, grow(strip(area, area, edge, 0), edge, open_depth(edge, px)))
    } else {
        apply(dock, handle_rect(area, edge, px(HANDLE.0), px(HANDLE.1)))
    }
}

/// Muestra la app completa. No toca el dock: el modo trabajo sigue activo al lado.
#[tauri::command]
pub fn show_app(app: AppHandle) -> Result<(), String> {
    let main = window(&app, "main")?;
    main.show().map_err(|e| e.to_string())?;
    let _ = main.unminimize();
    main.set_focus().map_err(|e| e.to_string())
}

#[derive(Serialize, Clone)]
struct Style {
    bar: bool,
    edge: Edge,
}

/// `work`: muestra el dock (como barra fija si `bar`, contra el borde `edge`) y, si `hide_app`, oculta la app
/// completa. Cualquier otro valor apaga el modo trabajo (oculta el dock) y muestra la app.
#[tauri::command]
pub fn set_mode(app: AppHandle, mode: String, bar: bool, edge: Option<String>, hide_app: Option<bool>) -> Result<(), String> {
    let edge = edge.as_deref().map_or(Edge::Left, Edge::parse);
    if mode == "work" {
        log::info!("Modo trabajo ({edge:?}{})", if bar { ", barra fija" } else { "" });
    } else {
        log::info!("Modo {mode}");
    }
    let main = window(&app, "main")?;
    let dock = window(&app, "dock")?;
    if mode == "work" {
        // Si ya estaba en modo trabajo (cambio de estilo), se queda en el monitor del dock.
        let anchor = if dock.is_visible().unwrap_or(false) { &dock } else { &main };
        let monitor = monitor_of(anchor)?;
        // Al cambiar de borde (o al dejar la barra fija) se suelta la franja de antes, así el área de trabajo que se
        // mide para la nueva no la descuenta.
        if !bar || edge != Edge::load() {
            release(&app);
        }
        BAR_STYLE.store(bar, Ordering::SeqCst);
        edge.store();
        WORK.store(true, Ordering::SeqCst);
        // Siempre encima, para que «Mostrar escritorio» (Win+D) no la tape; con una app en pantalla completa la barra
        // fija se corre atrás (ver `watch_fullscreen`).
        dock.set_always_on_top(true).map_err(|e| e.to_string())?;
        // Primero en su lugar y después visible: si no, aparece un instante donde estaba (o donde Windows la pone).
        place(&dock, &monitor, false)?;
        dock.show().map_err(|e| e.to_string())?;
        let _ = dock.emit_to("dock", "codehub-dock-style", Style { bar, edge });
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

/// Dónde está el mouse respecto del dock, en píxeles lógicos. Una sola consulta para el control periódico del dock
/// (antes eran tres: cursor, posición y escala).
#[tauri::command]
pub fn dock_cursor(app: AppHandle) -> Option<(f64, f64)> {
    let dock = app.get_webview_window("dock")?;
    let cursor = app.cursor_position().ok()?;
    let origin = dock.outer_position().ok()?;
    let scale = dock.scale_factor().ok()?;
    Some(((cursor.x - origin.x as f64) / scale, (cursor.y - origin.y as f64) / scale))
}

/// La barra fija queda siempre encima, salvo cuando en su monitor hay una app en pantalla completa (un video, una
/// presentación): ahí se corre atrás, como la barra de tareas, y vuelve cuando la app deja de estar adelante.
pub fn watch_fullscreen(app: AppHandle) {
    thread::spawn(move || {
        let mut top = true;
        let mut notch_top = true;
        loop {
            thread::sleep(Duration::from_millis(700));
            // El notch (la app completa) también: siempre encima, salvo con una app en pantalla completa.
            if let Some(main) = app.get_webview_window("main") {
                if main.is_visible().unwrap_or(false) {
                    if let Ok(Some(monitor)) = main.current_monitor() {
                        let want = !fullscreen::covers(*monitor.position(), *monitor.size());
                        if want != notch_top {
                            notch_top = want;
                            let _ = main.set_always_on_top(want);
                        }
                    }
                }
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    const MON: Rect = Rect { l: 0, t: 0, r: 1920, b: 1080 };
    /// Barra de tareas abajo, de 48 px.
    const AREA: Rect = Rect { l: 0, t: 0, r: 1920, b: 1032 };

    #[test]
    fn strips_hug_each_edge() {
        let s = strip(MON, AREA, Edge::Left, 76);
        assert_eq!((s.l, s.t, s.r, s.b), (0, 0, 76, 1032));
        let s = strip(MON, AREA, Edge::Right, 76);
        assert_eq!((s.l, s.r), (1844, 1920));
        let s = strip(MON, AREA, Edge::Top, 76);
        assert_eq!((s.l, s.t, s.r, s.b), (0, 0, 1920, 76));
        let s = strip(MON, AREA, Edge::Bottom, 76);
        assert_eq!((s.t, s.b), (1004, 1080));
    }

    #[test]
    fn grows_inward() {
        let g = grow(strip(MON, AREA, Edge::Bottom, 76), Edge::Bottom, 600);
        assert_eq!((g.t, g.b), (480, 1080));
        let g = grow(strip(MON, AREA, Edge::Right, 76), Edge::Right, 420);
        assert_eq!((g.l, g.r), (1500, 1920));
    }

    #[test]
    fn handle_is_centered_on_the_edge() {
        let h = handle_rect(AREA, Edge::Top, 18, 96);
        assert_eq!((h.l, h.t, h.r, h.b), (912, 0, 1008, 18));
        let h = handle_rect(AREA, Edge::Right, 18, 96);
        assert_eq!((h.l, h.r, h.t), (1902, 1920, 468));
    }
}
