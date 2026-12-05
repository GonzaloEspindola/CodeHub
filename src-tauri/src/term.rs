//! Terminales dentro de CodeHub, en el panel del chat: cada comando corre en PowerShell (sin ventana) en la carpeta
//! de la terminal, y lo que escribe llega a la interfaz en pedazos (`term-output`) hasta que termina (`term-exit`).
//! Pensado sobre todo para levantar proyectos (`npm run dev`): el proceso sigue corriendo aunque cambies de vista, y
//! detenerlo corta todo el árbol (el servidor de node incluido, para que no quede el puerto ocupado).

use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::Mutex,
    thread,
};
use tauri::{AppHandle, Emitter, Manager, State};

struct Running {
    pid: u32,
    stdin: Option<ChildStdin>,
}

/// Los procesos en curso, por terminal.
#[derive(Default)]
pub struct Terms(Mutex<HashMap<String, Running>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Output {
    term: String,
    text: String,
    err: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Exit {
    term: String,
    code: Option<i32>,
}

/// Reenvía lo que escribe el proceso en pedazos de texto, sin cortar un carácter UTF-8 al medio.
fn pump(app: AppHandle, term: String, mut src: impl Read + Send + 'static, err: bool) {
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            let n = match src.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            pending.extend_from_slice(&buf[..n]);
            let valid = match std::str::from_utf8(&pending) {
                Ok(_) => pending.len(),
                // Un carácter incompleto al final espera al próximo pedazo; un byte inválido se reemplaza.
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => pending.len(),
            };
            if valid == 0 {
                continue;
            }
            let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
            pending.drain(..valid);
            let _ = app.emit("term-output", Output { term: term.clone(), text, err });
        }
        if !pending.is_empty() {
            let text = String::from_utf8_lossy(&pending).into_owned();
            let _ = app.emit("term-output", Output { term, text, err });
        }
    });
}

/// Corre `command` en `cwd` dentro de la terminal `term` (una sola cosa a la vez por terminal).
#[tauri::command]
pub fn term_run(app: AppHandle, terms: State<Terms>, term: String, cwd: String, command: String) -> Result<u32, String> {
    if !Path::new(&cwd).is_dir() {
        return Err(format!("No existe la carpeta {cwd}"));
    }
    if terms.0.lock().map(|m| m.contains_key(&term)).unwrap_or(false) {
        return Err("Esta terminal ya está corriendo algo. Detenelo o abrí otra terminal.".into());
    }
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("powershell.exe");
        // Salida en UTF-8 (si no, los acentos llegan rotos) y sin el perfil del usuario, que puede ser lento.
        c.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"])
            .arg(format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; {command}"));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(&command);
        c
    };
    cmd.current_dir(&cwd)
        .env("FORCE_COLOR", "0")
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = crate::quiet(&mut cmd).spawn().map_err(|e| format!("No se pudo correr el comando: {e}"))?;
    let pid = child.id();
    log::info!("Terminal {term}: «{command}» en {cwd} (pid {pid})");
    if let Some(out) = child.stdout.take() {
        pump(app.clone(), term.clone(), out, false);
    }
    if let Some(err) = child.stderr.take() {
        pump(app.clone(), term.clone(), err, true);
    }
    terms
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(term.clone(), Running { pid, stdin: child.stdin.take() });
    thread::spawn(move || {
        let code = child.wait().ok().and_then(|s| s.code());
        // Un momento para que lleguen los últimos pedazos de salida antes del aviso de fin.
        thread::sleep(std::time::Duration::from_millis(80));
        if let Ok(mut m) = app.state::<Terms>().0.lock() {
            m.remove(&term);
        }
        let _ = app.emit("term-exit", Exit { term, code });
    });
    Ok(pid)
}

/// Le escribe una línea al proceso en curso (por ejemplo, la respuesta a una pregunta).
#[tauri::command]
pub fn term_input(terms: State<Terms>, term: String, text: String) -> Result<(), String> {
    let mut m = terms.0.lock().map_err(|e| e.to_string())?;
    let stdin = m.get_mut(&term).and_then(|r| r.stdin.as_mut()).ok_or("No hay nada corriendo en esta terminal.")?;
    stdin.write_all(format!("{text}\n").as_bytes()).and_then(|_| stdin.flush()).map_err(|e| e.to_string())
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        let _ = crate::quiet(&mut cmd).output();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").arg(pid.to_string()).output();
    }
}

/// Detiene lo que corre en la terminal, con todos sus procesos hijos.
#[tauri::command]
pub fn term_stop(terms: State<Terms>, term: String) {
    let pid = terms.0.lock().ok().and_then(|m| m.get(&term).map(|r| r.pid));
    if let Some(pid) = pid {
        thread::spawn(move || kill_tree(pid));
    }
}

/// Al salir de CodeHub no quedan servidores colgados.
pub fn stop_all(app: &AppHandle) {
    let pids: Vec<u32> = app.state::<Terms>().0.lock().map(|m| m.values().map(|r| r.pid).collect()).unwrap_or_default();
    for pid in pids {
        kill_tree(pid);
    }
}

/// `cd` en la terminal: la carpeta destino (relativa a `cwd`), si existe.
#[tauri::command]
pub fn term_resolve(cwd: String, path: String) -> Option<String> {
    let target = path.trim().trim_matches('"');
    let base = PathBuf::from(&cwd);
    let joined = if target.is_empty() || target == "~" {
        std::env::var_os("USERPROFILE").map(PathBuf::from)?
    } else {
        base.join(target)
    };
    let dir = joined.canonicalize().ok().filter(|p| p.is_dir())?;
    let s = dir.to_string_lossy().into_owned();
    // canonicalize en Windows devuelve \\?\C:\...: se muestra la ruta de siempre.
    Some(s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s))
}

/// Cambia de rama. Si git no puede (por ejemplo, hay cambios que se pisarían), devuelve lo que dijo git.
#[tauri::command]
pub async fn git_switch(path: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("git");
        cmd.args(["switch", &branch]).current_dir(&path);
        let out = crate::quiet(&mut cmd).output().map_err(|e| format!("No se pudo correr git: {e}"))?;
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)).trim().to_string();
        if out.status.success() {
            Ok(text)
        } else {
            Err(if text.is_empty() { format!("git no pudo cambiar a «{branch}».") } else { text })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
