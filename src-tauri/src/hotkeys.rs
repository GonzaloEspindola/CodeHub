//! Atajos globales (funcionan con cualquier programa adelante):
//! - Ctrl+Alt+1…9: el grupo N de la barra del dock (en el orden que eligió el usuario): si está abierto lo trae al
//!   frente; si no, lo abre.
//! - Ctrl+Alt+0: vuelve al grupo que estaba al frente antes (para ir y venir entre dos proyectos).
//! Windows le avisa a este proceso y el dock (que sabe el orden y la disposición) hace el resto.

use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "codehub-hotkey";

#[cfg(windows)]
pub fn start(app: &AppHandle) {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT},
        WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY},
    };
    let app = app.clone();
    std::thread::spawn(move || {
        // Se registran en este hilo: Windows deja los WM_HOTKEY en su cola de mensajes.
        // El id de cada atajo es el número de la tecla (0 a 9).
        for n in 0..=9u32 {
            // SAFETY: sin ventana (los mensajes van a este hilo); la tecla es '0'…'9'.
            let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), n as i32, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 0x30 + n) };
            if ok == 0 {
                log::warn!("No se pudo registrar Ctrl+Alt+{n} (otro programa ya lo usa)");
            }
        }
        // SAFETY: MSG es una estructura C plana; GetMessageW la llena.
        let mut msg: MSG = unsafe { std::mem::zeroed() };
        while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
            if msg.message == WM_HOTKEY {
                let _ = app.emit_to("dock", EVENT, msg.wParam as u32);
            }
        }
    });
}

#[cfg(not(windows))]
pub fn start(_: &AppHandle) {}
