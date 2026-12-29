//! Avisos de Claude Code: unos hooks en la configuración de Claude Code le avisan a CodeHub, por HTTP local, cuando
//! una sesión empieza a trabajar, necesita permiso o terminó. CodeHub lo cruza con la carpeta de cada proyecto.

use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use crate::notify;
use tauri::{AppHandle, Emitter, Manager, State};

const PORT: u16 = 47821;
const URL: &str = "http://127.0.0.1:47821/claude";
/// Los hooks le pasan su JSON por la entrada estándar; curl viene con Windows. Si CodeHub no está abierto, falla
/// en silencio y Claude Code sigue sin enterarse.
const COMMAND: &str = "curl -s -m 2 -X POST -H \"Content-Type: application/json\" --data-binary @- http://127.0.0.1:47821/claude";
/// Eventos de Claude Code que escuchamos.
const EVENTS: &[&str] = &["UserPromptSubmit", "Notification", "Stop", "SessionEnd"];

static LISTENING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    id: String,
    cwd: String,
    /// working, waiting (necesita permiso o una respuesta) o done.
    state: &'static str,
    /// Milisegundos desde 1970 del último cambio.
    at: u64,
    /// Qué está haciendo (lo que le pediste) o qué espera (su mensaje). Solo en memoria: no se guarda.
    detail: String,
}

#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Session>>);

impl Sessions {
    fn list(&self) -> Vec<Session> {
        self.0.lock().map(|m| m.values().cloned().collect()).unwrap_or_default()
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn broadcast(app: &AppHandle) {
    let _ = app.emit("claude-sessions", app.state::<Sessions>().list());
}

/// La primera línea con texto, recortada: alcanza para mostrar de qué se trata.
fn first_line(text: &str) -> String {
    text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().chars().take(120).collect()
}

/// Aplica un evento de hook al estado de las sesiones.
fn apply(app: &AppHandle, body: &Value) {
    let field = |k: &str| body.get(k).and_then(Value::as_str).unwrap_or_default();
    let (id, cwd) = (field("session_id"), field("cwd"));
    if id.is_empty() {
        return;
    }
    let state = match field("hook_event_name") {
        "UserPromptSubmit" => "working",
        "Stop" => "done",
        // Además de pedir permiso, Claude Code avisa cuando lleva un rato esperando tu mensaje: eso ya lo marcó Stop.
        "Notification" if field("notification_type") == "idle_prompt" || field("message").contains("waiting for your input") => return,
        "Notification" => "waiting",
        "SessionEnd" => {
            if let Ok(mut m) = app.state::<Sessions>().0.lock() {
                m.remove(id);
            }
            return broadcast(app);
        }
        _ => return,
    };
    let detail = first_line(field(if state == "working" { "prompt" } else { "message" }));
    let mut changed = None;
    if let Ok(mut m) = app.state::<Sessions>().0.lock() {
        let cwd = if cwd.is_empty() { m.get(id).map(|s| s.cwd.clone()).unwrap_or_default() } else { cwd.to_string() };
        let before = m.get(id).map(|s| s.state);
        if before != Some(state) {
            changed = Some(cwd.clone());
        }
        m.insert(id.to_string(), Session { id: id.to_string(), cwd, state, at: now(), detail });
    }
    broadcast(app);
    // Aviso en pantalla cuando termina o pide algo (no cuando empieza a trabajar, que lo pediste vos).
    if let (Some(cwd), "waiting" | "done") = (changed, state) {
        notify::alert(app, notify::Alert { id: id.to_string(), cwd, state, message: field("message").to_string() });
    }
}

/// Lee un POST /claude mínimo y responde 204.
fn handle(app: &AppHandle, stream: TcpStream) -> Option<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let ok = line.starts_with("POST /claude ");
    let mut length = 0usize;
    loop {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().unwrap_or(0);
            }
        }
    }
    let mut body = vec![0; length.min(1 << 20)];
    reader.read_exact(&mut body).ok()?;
    let status = if ok { "204 No Content" } else { "404 Not Found" };
    let _ = (&stream).write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes());
    if ok {
        if let Ok(v) = serde_json::from_slice::<Value>(&body) {
            apply(app, &v);
        }
    }
    Some(())
}

/// Empieza a escuchar los hooks. Si el puerto está ocupado (por ejemplo, otra copia de CodeHub), no hace nada.
pub fn listen(app: AppHandle) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", PORT)) else {
        log::warn!("El puerto {PORT} está ocupado: no van a llegar los avisos de Claude Code");
        return;
    };
    LISTENING.store(true, Ordering::SeqCst);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            handle(&app, stream);
        }
    });
}

#[tauri::command]
pub fn claude_sessions(sessions: State<Sessions>) -> Vec<Session> {
    sessions.list()
}

/// Da por vistas las sesiones terminadas: dejan de avisar.
#[tauri::command]
pub fn claude_ack(app: AppHandle, ids: Vec<String>) {
    if let Ok(mut m) = app.state::<Sessions>().0.lock() {
        m.retain(|id, s| !(s.state == "done" && ids.contains(id)));
    }
    broadcast(&app);
}

// ---------- Conexión: los hooks en la configuración de Claude Code ----------

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(d) => PathBuf::from(d),
        None => app.path().home_dir().map_err(|e| e.to_string())?.join(".claude"),
    };
    Ok(dir.join("settings.json"))
}

fn read_settings(path: &PathBuf) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(text) if !text.trim().is_empty() => serde_json::from_str(&text)
            .map_err(|e| format!("No se pudo leer {}: {e}", path.display())),
        _ => Ok(json!({})),
    }
}

fn is_ours(hook: &Value) -> bool {
    hook.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(URL))
}

fn installed(settings: &Value) -> bool {
    EVENTS.iter().all(|e| {
        settings["hooks"][e]
            .as_array()
            .is_some_and(|groups| groups.iter().any(|g| g["hooks"].as_array().is_some_and(|h| h.iter().any(is_ours))))
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HooksStatus {
    installed: bool,
    listening: bool,
    path: String,
}

#[tauri::command]
pub fn claude_hooks(app: AppHandle) -> Result<HooksStatus, String> {
    let path = settings_path(&app)?;
    Ok(HooksStatus {
        installed: read_settings(&path).map(|s| installed(&s)).unwrap_or(false),
        listening: LISTENING.load(Ordering::SeqCst),
        path: path.display().to_string(),
    })
}

/// Agrega (o quita) nuestros hooks sin tocar el resto de la configuración del usuario.
#[tauri::command]
pub fn claude_connect(app: AppHandle, on: bool) -> Result<HooksStatus, String> {
    let path = settings_path(&app)?;
    let mut settings = read_settings(&path)?;
    let root = settings.as_object_mut().ok_or("La configuración de Claude Code no es un objeto JSON.")?;
    let hooks = root.entry("hooks").or_insert_with(|| json!({}));
    let hooks = hooks.as_object_mut().ok_or("La sección «hooks» de Claude Code no es un objeto.")?;

    for event in EVENTS {
        let list = hooks.entry(*event).or_insert_with(|| json!([]));
        let Some(groups) = list.as_array_mut() else { continue };
        for g in groups.iter_mut() {
            if let Some(h) = g.get_mut("hooks").and_then(Value::as_array_mut) {
                h.retain(|x| !is_ours(x));
            }
        }
        groups.retain(|g| g["hooks"].as_array().map_or(true, |h| !h.is_empty()));
        if on {
            groups.push(json!({ "hooks": [{ "type": "command", "command": COMMAND }] }));
        }
        if groups.is_empty() {
            hooks.remove(*event);
        }
    }
    if hooks.is_empty() {
        root.remove("hooks");
    }

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // La primera vez se guarda una copia de lo que había.
    let backup = path.with_extension("json.codehub-backup");
    if path.exists() && !backup.exists() {
        let _ = fs::copy(&path, &backup);
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())?;
    log::info!("Avisos de Claude Code {}", if on { "conectados" } else { "desconectados" });
    claude_hooks(app)
}

#[cfg(test)]
mod tests {
    use super::first_line;

    #[test]
    fn keeps_the_first_line_with_text() {
        assert_eq!(first_line("\n  Arreglá el login \nmás detalle"), "Arreglá el login");
        assert_eq!(first_line(&"ñ".repeat(200)).chars().count(), 120);
        assert_eq!(first_line(""), "");
    }
}
