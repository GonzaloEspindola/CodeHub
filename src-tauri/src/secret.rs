//! Credenciales de los proyectos: se guardan en store.json cifradas con DPAPI, la protección de datos de Windows.
//! Solo el mismo usuario de Windows, en la misma PC, las puede descifrar; en el archivo (y en sus copias) no se leen.

use base64::{engine::general_purpose::STANDARD, Engine};

#[cfg(windows)]
mod dpapi {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    };

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    /// Copia lo que devolvió Windows y libera su memoria.
    unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        bytes
    }

    pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(data);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        // SAFETY: `input` apunta a `data`, que vive durante la llamada; `out` lo llena Windows y se libera en `take`.
        unsafe {
            if CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) == 0 {
                return Err(format!("No se pudo cifrar: {}", std::io::Error::last_os_error()));
            }
            Ok(take(out))
        }
    }

    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(data);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        // SAFETY: igual que en `protect`.
        unsafe {
            if CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) == 0 {
                return Err("No se pudo descifrar: la credencial se guardó con otro usuario de Windows o en otra PC.".into());
            }
            Ok(take(out))
        }
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn protect(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("Las credenciales cifradas solo están disponibles en Windows.".into())
    }

    pub fn unprotect(_: &[u8]) -> Result<Vec<u8>, String> {
        protect(&[])
    }
}

/// Cifra un texto; devuelve el resultado en base64 para guardarlo en el JSON.
#[tauri::command]
pub fn seal_secret(text: String) -> Result<String, String> {
    Ok(STANDARD.encode(dpapi::protect(text.as_bytes())?))
}

/// Descifra lo que devolvió `seal_secret`.
#[tauri::command]
pub fn open_secret(sealed: String) -> Result<String, String> {
    let bytes = STANDARD.decode(sealed.trim()).map_err(|_| "La credencial guardada está dañada.".to_string())?;
    String::from_utf8(dpapi::unprotect(&bytes)?).map_err(|_| "La credencial guardada está dañada.".to_string())
}
