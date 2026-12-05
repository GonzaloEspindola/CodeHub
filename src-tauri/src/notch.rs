//! La app completa vive como un «notch»: pegada al borde de arriba del monitor y siempre encima. Plegada es una
//! pastilla chica con el estado; al pasar el mouse se agranda. La interfaz pide el tamaño y acá se ubica. Se puede
//! arrastrar solo hacia los costados: siempre queda pegada arriba.

use crate::snap::win;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

/// Dónde está el centro del notch, como fracción del ancho del monitor (0.5 = centrado).
static CENTER: Mutex<f64> = Mutex::new(0.5);
static DRAGGING: AtomicBool = AtomicBool::new(false);

/// Cuánto hay que mover el mouse para que cuente como arrastre y no como clic (píxeles físicos).
const THRESHOLD: i32 = 4;

fn saved_center() -> f64 {
    CENTER.lock().map(|c| *c).unwrap_or(0.5)
}

/// La x de la ventana para que su centro quede en `center`, sin salirse del monitor.
fn x_for(mon_x: i32, mon_w: u32, w: u32, center: f64) -> i32 {
    let want = mon_x + (center * mon_w as f64).round() as i32 - w as i32 / 2;
    want.clamp(mon_x, mon_x + mon_w as i32 - w as i32)
}

/// Ajusta la ventana principal a `width` × `height` (píxeles lógicos), arriba de su monitor. `center` es dónde va su
/// centro (fracción del ancho del monitor); sin él, donde quedó la última vez.
#[tauri::command]
pub fn notch_layout(app: AppHandle, width: f64, height: f64, center: Option<f64>) -> Result<(), String> {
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
    let w = ((width * scale).round() as u32).min(size.width);
    let h = ((height * scale).round() as u32).min(size.height);
    let x = x_for(pos.x, size.width, w, saved_center());
    main.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
    main.set_position(PhysicalPosition::new(x, pos.y)).map_err(|e| e.to_string())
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
    let start_x = main.outer_position().ok()?.x;
    let w = main.outer_size().ok()?.width;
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
                    let _ = main.set_position(PhysicalPosition::new(x, pos.y));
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
