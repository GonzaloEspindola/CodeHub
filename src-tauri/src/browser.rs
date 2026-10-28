//! Navegador predeterminado del sistema, abierto siempre en una ventana nueva: así cada grupo tiene la suya y se
//! puede acomodar y traer al frente sin arrastrar las pestañas de otra cosa.

use std::{path::PathBuf, process::Command};

/// Navegadores basados en Chromium: `--new-window`.
const CHROMIUM: &[&str] = &["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe", "thorium.exe"];
/// Navegadores basados en Firefox: `-new-window`.
const GECKO: &[&str] = &["firefox.exe", "zen.exe", "librewolf.exe", "floorp.exe", "waterfox.exe"];

fn new_window_flag(exe: &str) -> Option<&'static str> {
    if CHROMIUM.contains(&exe) {
        Some("--new-window")
    } else if GECKO.contains(&exe) {
        Some("-new-window")
    } else {
        None
    }
}

/// El ejecutable de un comando del registro: `"C:\...\chrome.exe" --single-argument %1` o `C:\...\x.exe %1`.
fn exe_from_command(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    let path = match command.strip_prefix('"') {
        Some(rest) => &rest[..rest.find('"')?],
        None => {
            let end = command.to_ascii_lowercase().find(".exe")? + 4;
            &command[..end]
        }
    };
    Some(PathBuf::from(path))
}

/// Nombre del ejecutable en minúsculas, por ejemplo «chrome.exe».
fn file_name(path: &std::path::Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

#[cfg(windows)]
fn reg_string(root: windows_sys::Win32::System::Registry::HKEY, key: &str, value: Option<&str>) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let key = wide(key);
    let value = value.map(wide);
    let mut buf = vec![0u16; 2048];
    let mut bytes = (buf.len() * 2) as u32;
    // SAFETY: cadenas terminadas en cero y un búfer con su tamaño en bytes, vivos durante la llamada.
    let status = unsafe {
        RegGetValueW(
            root,
            key.as_ptr(),
            value.as_ref().map_or(std::ptr::null(), |v| v.as_ptr()),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr() as *mut _,
            &mut bytes,
        )
    };
    if status != 0 {
        return None;
    }
    let text = String::from_utf16_lossy(&buf[..bytes as usize / 2]);
    Some(text.trim_end_matches('\0').to_string())
}

/// El navegador que eligió el usuario en Windows para abrir enlaces https.
#[cfg(windows)]
fn default_browser() -> Option<PathBuf> {
    use windows_sys::Win32::System::Registry::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER};
    let prog_id = reg_string(
        HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
        Some("ProgId"),
    )?;
    let command = reg_string(HKEY_CLASSES_ROOT, &format!(r"{prog_id}\shell\open\command"), None)?;
    exe_from_command(&command).filter(|p| p.is_file())
}

#[cfg(not(windows))]
fn default_browser() -> Option<PathBuf> {
    None
}

/// Abre `url` en una ventana nueva del navegador predeterminado y devuelve su ejecutable («chrome.exe»). Si no se
/// sabe cómo pedirle una ventana nueva, la abre como siempre (pestaña en la ventana abierta) y devuelve None.
pub fn open_new_window(url: &str) -> std::io::Result<Option<String>> {
    if let Some(path) = default_browser() {
        let exe = file_name(&path);
        if let Some(flag) = new_window_flag(&exe) {
            Command::new(&path).arg(flag).arg(url).spawn()?;
            log::info!("Navegador {exe} en ventana nueva: {url}");
            return Ok(Some(exe));
        }
    }
    log::warn!("No se reconoció el navegador predeterminado; {url} se abre como pestaña");
    crate::actions::open_url(url)?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_executable_from_registry_commands() {
        let chrome = r#""C:\Program Files\Google\Chrome\Application\chrome.exe" --single-argument %1"#;
        assert_eq!(exe_from_command(chrome).unwrap(), PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"));
        let bare = r"C:\Apps\Zen\zen.exe -osint -url %1";
        assert_eq!(file_name(&exe_from_command(bare).unwrap()), "zen.exe");
        assert_eq!(new_window_flag("msedge.exe"), Some("--new-window"));
        assert_eq!(new_window_flag("firefox.exe"), Some("-new-window"));
        assert_eq!(new_window_flag("iexplore.exe"), None);
    }
}
