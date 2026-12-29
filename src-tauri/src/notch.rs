//! La app completa vive como un «notch»: pegada al borde de arriba del monitor y siempre encima. Plegada es una
//! pastilla chica con el estado; al pasar el mouse se agranda. La interfaz pide el tamaño y acá se ubica. Se puede
//! arrastrar solo hacia los costados: siempre queda pegada arriba.

use crate::snap::win;
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};
#[cfg(not(windows))]
use tauri::PhysicalSize;

/// Dónde está el centro del notch, como fracción del ancho del monitor (0.5 = centrado).
static CENTER: Mutex<f64> = Mutex::new(0.5);
/// El ancho del notch en píxeles físicos (la ventana es más ancha: suma las curvas).
static BODY: Mutex<u32> = Mutex::new(0);
static DRAGGING: AtomicBool = AtomicBool::new(false);

/// Cuánto hay que mover el mouse para que cuente como arrastre y no como clic (píxeles físicos).
const THRESHOLD: i32 = 4;

fn saved_center() -> f64 {
    CENTER.lock().map(|c| *c).unwrap_or(0.5)
}

/// Lugar alrededor del notch (píxeles lógicos) para las curvas con las que se une al borde de la pantalla. Es el mismo
/// valor que `EAR` en Notch.tsx.
const EAR: f64 = 12.0;

/// Contra qué costado del monitor está apoyado el notch, si está en uno.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Left,
    Right,
}

/// Cómo quedó el notch. Los corrimientos son del centro del notch respecto del centro de la ventana (píxeles lógicos).
#[derive(Serialize, Clone, Copy)]
pub struct Placed {
    /// El del tamaño anterior (`hold`), desde donde arranca la animación.
    from: f64,
    to: f64,
    side: Option<Side>,
}

/// La x del notch para que su centro quede en `center`, sin salirse del monitor.
fn x_for(mon_x: i32, mon_w: u32, w: u32, center: f64) -> i32 {
    let want = mon_x + (center * mon_w as f64).round() as i32 - w as i32 / 2;
    want.clamp(mon_x, mon_x + mon_w as i32 - w as i32)
}

fn side_of(mon_x: i32, mon_w: u32, x: i32, w: u32) -> Option<Side> {
    if x <= mon_x {
        Some(Side::Left)
    } else if x + w as i32 >= mon_x + mon_w as i32 {
        Some(Side::Right)
    } else {
        None
    }
}

/// Mueve y cambia el tamaño en un solo paso: en dos, por un instante se veía en otro lugar.
fn set_bounds(win: &WebviewWindow, x: i32, y: i32, w: u32, h: u32) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};
        let hwnd = win.hwnd().map_err(|e| e.to_string())?.0 as windows_sys::Win32::Foundation::HWND;
        // SAFETY: es una ventana nuestra.
        let ok = unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), x, y, w as i32, h as i32, SWP_NOZORDER | SWP_NOACTIVATE) };
        if ok == 0 {
            return Err("No se pudo ubicar el notch.".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        win.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
        win.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
    }
}

/// Ubica el notch de `width` × `height` (píxeles lógicos), arriba de su monitor. `center` es dónde va su centro
/// (fracción del ancho del monitor); sin él, donde quedó la última vez. Con `hold` (el tamaño anterior), la ventana
/// abarca los dos: la interfaz anima el cambio adentro y al terminar la vuelve a pedir sin `hold`.
#[tauri::command]
pub fn notch_layout(app: AppHandle, width: f64, height: f64, hold: Option<(f64, f64)>, center: Option<f64>) -> Result<Placed, String> {
    if let Some(c) = center.filter(|c| c.is_finite()) {
        if let Ok(mut cur) = CENTER.lock() {
            *cur = c.clamp(0.0, 1.0);
        }
    }
    let main = app.get_webview_window("main").ok_or("No existe la ventana principal.")?;
    let monitor = main
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main.primary_monitor().ok().flatten())
        .ok_or("No se encontró ningún monitor.")?;
    let scale = monitor.scale_factor();
    let (pos, size) = (monitor.position(), monitor.size());
    let px = |v: f64, max: u32| ((v * scale).round() as u32).min(max);
    let (w, h) = (px(width, size.width), px(height, size.height));
    let x = x_for(pos.x, size.width, w, saved_center());
    let (hw, hh) = hold.map_or((w, h), |(a, b)| (px(a, size.width), px(b, size.height)));
    let hx = x_for(pos.x, size.width, hw, saved_center());

    let ear = (EAR * scale).round() as i32;
    let left = x.min(hx) - ear;
    let right = (x + w as i32).max(hx + hw as i32) + ear;
    set_bounds(&main, left, pos.y, (right - left) as u32, h.max(hh) + ear as u32)?;

    let middle = (left + right) as f64 / 2.0;
    let shift = |x: i32, w: u32| (x as f64 + w as f64 / 2.0 - middle) / scale;
    if let Ok(mut b) = BODY.lock() {
        *b = w;
    }
    Ok(Placed { from: shift(hx, hw), to: shift(x, w), side: side_of(pos.x, size.width, x, w) })
}

/// Empieza a arrastrar el notch (la interfaz lo llama al apretar el botón del mouse sobre él). Mientras el botón siga
/// apretado, la ventana sigue al mouse solo en horizontal. Al soltar avisa `notch-moved` con el centro nuevo
/// (`null` si no se movió: fue un clic).
#[tauri::command]
pub fn notch_drag(app: AppHandle) {
    if DRAGGING.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || {
        let moved = drag(&app);
        DRAGGING.store(false, Ordering::SeqCst);
        let _ = app.emit_to("main", "notch-moved", moved);
    });
}

fn drag(app: &AppHandle) -> Option<f64> {
    let main = app.get_webview_window("main")?;
    let monitor = main.current_monitor().ok().flatten()?;
    let (pos, size) = (*monitor.position(), *monitor.size());
    let w = BODY.lock().map(|b| *b).ok().filter(|b| *b > 0)?;
    // El notch está centrado en la ventana: `pad` es lo que sobra a cada lado.
    let pad = (main.outer_size().ok()?.width as i32 - w as i32) / 2;
    let start_x = main.outer_position().ok()?.x + pad;
    let mut side = side_of(pos.x, size.width, start_x, w);
    let (cx0, _) = win::cursor()?;
    let mut moved = false;
    let mut x = start_x;
    while win::left_down() {
        if let Some((cx, _)) = win::cursor() {
            let dx = cx - cx0;
            if moved || dx.abs() >= THRESHOLD {
                moved = true;
                let nx = (start_x + dx).clamp(pos.x, pos.x + size.width as i32 - w as i32);
                if nx != x {
                    x = nx;
                    let _ = main.set_position(PhysicalPosition::new(x - pad, pos.y));
                    let now = side_of(pos.x, size.width, x, w);
                    if now != side {
                        side = now;
                        let _ = app.emit_to("main", "notch-side", side);
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(8));
    }
    if !moved {
        return None;
    }
    let c = (x - pos.x + w as i32 / 2) as f64 / size.width as f64;
    if let Ok(mut cur) = CENTER.lock() {
        *cur = c;
    }
    Some(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_and_knows_its_side() {
        assert_eq!(x_for(0, 1920, 260, 0.5), 830);
        assert_eq!(x_for(0, 1920, 600, 0.99), 1320);
        assert_eq!(side_of(0, 1920, 830, 260), None);
        assert_eq!(side_of(0, 1920, 0, 260), Some(Side::Left));
        assert_eq!(side_of(1920, 1920, 3240, 600), Some(Side::Right));
    }
}
