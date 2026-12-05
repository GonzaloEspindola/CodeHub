//! Chat de Claude Code dentro de CodeHub: cada mensaje corre `claude -p` (sin ventana) en la carpeta del proyecto,
//! con salida `stream-json`, y cada línea se reenvía a la interfaz como evento `claude-chat`. La conversación sigue
//! con `--resume <session_id>`, el mismo historial que ves en VS Code o en la terminal.

use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
};
use tauri::{AppHandle, Emitter, Manager, State};

/// Los procesos en curso, por chat (uno por proyecto).
#[derive(Default)]
pub struct Chats(Mutex<HashMap<String, Child>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ChatEvent {
    chat: String,
    /// Una línea de `stream-json`, ya parseada.
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<Value>,
    /// El proceso terminó (con su código y, si falló, lo último que escribió en stderr).
    #[serde(skip_serializing_if = "Option::is_none")]
    exit: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

const MODES: &[&str] = &["default", "acceptEdits", "plan", "bypassPermissions"];

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

/// La extensión de VS Code (o Cursor) más nueva que trae su propio `claude.exe`.
fn from_extensions(home: &Path) -> Option<PathBuf> {
    let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for editor in [".vscode", ".vscode-insiders", ".cursor", ".windsurf"] {
        let Ok(dir) = std::fs::read_dir(home.join(editor).join("extensions")) else { continue };
        for e in dir.flatten() {
            if !e.file_name().to_string_lossy().starts_with("anthropic.claude-code-") {
                continue;
            }
            let exe = e.path().join("resources").join("native-binary").join(if cfg!(windows) { "claude.exe" } else { "claude" });
            if let Ok(meta) = exe.metadata() {
                found.push((meta.modified().unwrap_or(std::time::UNIX_EPOCH), exe));
            }
        }
    }
    found.sort();
    found.pop().map(|(_, p)| p)
}

/// Dónde está Claude Code: en el PATH, en la instalación nativa (~/.local/bin) o dentro de la extensión del editor.
pub fn binary() -> Option<PathBuf> {
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    if let Some(path) = std::env::var_os("PATH") {
        if let Some(p) = std::env::split_paths(&path).map(|d| d.join(name)).find(|p| p.is_file()) {
            return Some(p);
        }
    }
    let home = home()?;
    let local = home.join(".local").join("bin").join(name);
    if local.is_file() {
        return Some(local);
    }
    from_extensions(&home)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    path: Option<String>,
}

#[tauri::command]
pub fn claude_agent_info() -> AgentInfo {
    AgentInfo { path: binary().map(|p| p.to_string_lossy().into_owned()) }
}

fn emit(app: &AppHandle, ev: ChatEvent) {
    let _ = app.emit("claude-chat", ev);
}

/// Manda `prompt` a Claude Code en `cwd`. Con `session`, sigue esa conversación. Devuelve enseguida: lo que
/// responde llega por eventos `claude-chat` con este `chat`.
#[tauri::command]
pub fn claude_chat_send(
    app: AppHandle,
    chats: State<Chats>,
    chat: String,
    cwd: String,
    prompt: String,
    session: Option<String>,
    mode: Option<String>,
) -> Result<(), String> {
    if !Path::new(&cwd).is_dir() {
        return Err(format!("No existe la carpeta {cwd}"));
    }
    if chats.0.lock().map(|m| m.contains_key(&chat)).unwrap_or(false) {
        return Err("Claude todavía está respondiendo en este proyecto.".into());
    }
    let exe = binary().ok_or("No encontré Claude Code. Instalalo (o la extensión de VS Code) y volvé a probar.")?;
    let mode = mode.filter(|m| MODES.contains(&m.as_str())).unwrap_or_else(|| "acceptEdits".into());

    let mut cmd = Command::new(&exe);
    cmd.current_dir(&cwd)
        .args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", &mode])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(s) = session.as_deref().filter(|s| !s.is_empty()) {
        cmd.args(["--resume", s]);
    }
    let mut child = crate::quiet(&mut cmd).spawn().map_err(|e| format!("No se pudo iniciar Claude Code: {e}"))?;
    log::info!("Chat de Claude en {cwd} ({mode})");

    // El mensaje va por la entrada estándar: sin problemas de comillas ni de saltos de línea en los argumentos.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(prompt.as_bytes());
    }
    let stdout = child.stdout.take().ok_or("Sin salida de Claude Code")?;
    let stderr = child.stderr.take();
    chats.0.lock().map_err(|e| e.to_string())?.insert(chat.clone(), child);

    let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
    if let Some(mut stderr) = stderr {
        let buf = err_buf.clone();
        thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            if let Ok(mut b) = buf.lock() {
                *b = s;
            }
        });
    }

    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                emit(&app, ChatEvent { chat: chat.clone(), event: Some(v), exit: None, error: None });
            }
        }
        let child = app.state::<Chats>().0.lock().ok().and_then(|mut m| m.remove(&chat));
        let code = child.and_then(|mut c| c.wait().ok()).and_then(|s| s.code()).unwrap_or(-1);
        // Un momento para que termine de leerse stderr.
        thread::sleep(std::time::Duration::from_millis(50));
        let error = err_buf.lock().ok().map(|s| s.trim().to_string()).filter(|s| code != 0 && !s.is_empty());
        emit(&app, ChatEvent { chat, event: None, exit: Some(code), error });
    });
    Ok(())
}

/// Corta la respuesta en curso del chat.
#[tauri::command]
pub fn claude_chat_stop(chats: State<Chats>, chat: String) {
    if let Some(child) = chats.0.lock().ok().as_mut().and_then(|m| m.get_mut(&chat)) {
        let _ = child.kill();
    }
}
