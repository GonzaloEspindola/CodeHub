use crate::{
    browser,
    layout::{self, Track, Zones},
    quiet,
};
use serde::Deserialize;
use std::{
    fs,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

#[derive(Deserialize, Clone)]
struct ActionSpec {
    kind: String,
    name: String,
    cwd: String,
    command: String,
    host: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpec {
    actions: Vec<ActionSpec>,
    /// Abrir las carpetas de VS Code juntas, en un solo workspace.
    join: bool,
    workspace_id: String,
    workspace_name: String,
    /// Abrir un chat de Claude Code en la ventana del grupo, con este mensaje inicial (puede ser vacío).
    claude_chat: Option<String>,
    /// Cómo reconocer las ventanas que se abren, para asociarlas al grupo.
    #[serde(default)]
    track: Track,
    /// Dónde acomodar cada tipo de ventana; sin esto quedan donde las abra cada programa.
    #[serde(default)]
    zones: Option<Zones>,
}

const CLAUDE_CHAT_URI: &str = "vscode://anthropic.claude-code/open";

/// Codifica un texto para ponerlo en un parámetro de una URL.
fn url_encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Tarea que abre el chat de Claude Code. Corre dentro de la ventana recién abierta (al abrir el workspace),
/// así la dirección le llega a esa ventana y no a otra de VS Code que tuviera el foco.
fn claude_chat_task(exe: &str, prompt: &str) -> serde_json::Value {
    let prompt = prompt.trim();
    let uri = if prompt.is_empty() {
        CLAUDE_CHAT_URI.to_string()
    } else {
        format!("{CLAUDE_CHAT_URI}?prompt={}", url_encode(prompt))
    };
    serde_json::json!({
        "label": "Abrir chat de Claude Code",
        "type": "shell",
        "command": exe,
        "args": ["--open-url", { "value": uri, "quoting": "strong" }],
        "runOptions": { "runOn": "folderOpen" },
        "presentation": { "reveal": "never", "panel": "dedicated", "showReuseMessage": false, "close": true, "echo": false },
        "problemMatcher": []
    })
}

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '-' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() { "proyecto".to_string() } else { cleaned }
}

/// Escribe el .code-workspace del grupo y devuelve su ruta.
/// Las terminales integradas van como tareas del workspace: las de cada carpeta no corren solas en un workspace multi-carpeta.
fn write_workspace(
    app: &tauri::AppHandle,
    spec: &RunSpec,
    editors: &[&ActionSpec],
    terminals: &[&ActionSpec],
    chat: Option<serde_json::Value>,
) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("workspaces")
        .join(safe_file_name(&spec.workspace_id));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{}.code-workspace", safe_file_name(&spec.workspace_name)));
    let folders: Vec<_> = editors
        .iter()
        .map(|a| serde_json::json!({ "name": a.name, "path": a.cwd }))
        .collect();
    let mut workspace = serde_json::json!({ "folders": folders });
    let mut tasks = task_entries(terminals, true);
    tasks.extend(chat);
    if !tasks.is_empty() {
        workspace["tasks"] = serde_json::json!({ "version": "2.0.0", "tasks": tasks });
    }
    let json = serde_json::to_string_pretty(&workspace).map_err(|e| e.to_string())?;
    fs::write(&file, json).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

/// Comando que abre el workspace: el del primer editor con la carpeta (`.` o `{path}`) cambiada por el archivo,
/// más lo que cada editor encadena con `&&` (por ejemplo, abrir el chat de Claude Code), sin repetir.
fn workspace_command(editors: &[&ActionSpec], file: &str) -> String {
    let quoted = format!("\"{file}\"");
    let first = editors[0].command.trim();
    let open = first.split_once("&&").map_or(first, |(o, _)| o).trim();
    let open = if open.contains("{path}") {
        open.replace("\"{path}\"", &quoted).replace("{path}", &quoted)
    } else {
        let mut parts: Vec<&str> = open.split_whitespace().collect();
        match parts.iter().position(|p| *p == ".") {
            Some(i) => parts[i] = &quoted,
            None => parts.insert(1.min(parts.len()), &quoted),
        }
        parts.join(" ")
    };
    let mut chained: Vec<String> = Vec::new();
    for e in editors {
        if let Some((_, rest)) = e.command.split_once("&&") {
            let rest = with_path(rest.trim(), &e.cwd);
            if !rest.is_empty() && !chained.contains(&rest) {
                chained.push(rest);
            }
        }
    }
    std::iter::once(open).chain(chained).collect::<Vec<_>>().join(" && ")
}

const TASKS_HEADER: &str = "// Generado por CodeHub. Se reescribe al abrir el proyecto desde CodeHub.";

fn with_path(command: &str, cwd: &str) -> String {
    command.replace("{path}", cwd)
}

/// Lanza `command` con cmd, en `cwd`, sin ventana propia.
fn shell(command: &str, cwd: &str) -> std::io::Result<std::process::Child> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/S /C \"{}\"", command)).current_dir(cwd);
        quiet(&mut cmd).spawn()
    }
    #[cfg(not(windows))]
    {
        Command::new("sh").args(["-c", command]).current_dir(cwd).spawn()
    }
}

fn is_vscode_command(command: &str) -> bool {
    let first = command.trim().split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    first == "code" || first == "code.cmd" || first == "code-insiders"
}

fn tasks_path(cwd: &str) -> std::path::PathBuf {
    Path::new(cwd).join(".vscode").join("tasks.json")
}

fn is_ours(path: &Path) -> bool {
    fs::read_to_string(path).map(|t| t.starts_with(TASKS_HEADER)).unwrap_or(false)
}

/// Una tarea de VS Code por terminal, que corre al abrir. Con `with_cwd`, cada una indica su carpeta
/// (hace falta en las tareas del workspace, que no pertenecen a ninguna carpeta).
fn task_entries(terminals: &[&ActionSpec], with_cwd: bool) -> Vec<serde_json::Value> {
    let mut used: Vec<String> = Vec::new();
    terminals
        .iter()
        .map(|t| {
            let mut label = t.name.clone();
            let mut n = 2;
            while used.contains(&label) {
                label = format!("{} ({n})", t.name);
                n += 1;
            }
            used.push(label.clone());
            let command = if t.command.trim().is_empty() {
                "powershell -NoLogo".to_string()
            } else {
                with_path(&t.command, &t.cwd)
            };
            let mut task = serde_json::json!({
                "label": label,
                "type": "shell",
                "command": command,
                "isBackground": true,
                "runOptions": { "runOn": "folderOpen" },
                "presentation": { "reveal": "always", "panel": "dedicated", "showReuseMessage": false, "focus": false },
                "problemMatcher": []
            });
            if with_cwd {
                task["options"] = serde_json::json!({ "cwd": t.cwd });
            }
            task
        })
        .collect()
}

/// Escribe `.vscode/tasks.json` con una tarea por terminal integrada. Sin terminales, quita el que dejó CodeHub.
fn sync_tasks(cwd: &str, terminals: &[&ActionSpec]) -> Result<(), String> {
    let path = tasks_path(cwd);
    if terminals.is_empty() {
        if is_ours(&path) {
            let _ = fs::remove_file(&path);
            let own = ignore_path(cwd);
            if fs::read_to_string(&own).map(|t| t.starts_with(IGNORE_HEADER)).unwrap_or(false) {
                let _ = fs::remove_file(own);
            }
        }
        return Ok(());
    }
    if path.exists() && !is_ours(&path) {
        return Err("ya existe un tasks.json propio del proyecto".to_string());
    }
    let tasks = task_entries(terminals, false);
    let body = serde_json::to_string_pretty(&serde_json::json!({ "version": "2.0.0", "tasks": tasks }))
        .map_err(|e| e.to_string())?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{TASKS_HEADER}\n{body}\n")).map_err(|e| e.to_string())?;
    hide_from_git(cwd);
    Ok(())
}

const IGNORE_HEADER: &str = "# Generado por CodeHub: oculta el tasks.json generado.";

fn ignore_path(cwd: &str) -> std::path::PathBuf {
    Path::new(cwd).join(".vscode").join(".gitignore")
}

/// Evita que el tasks.json generado aparezca como cambio en git, sin tocar archivos del proyecto.
/// Un .gitignore dentro de `.vscode` tiene prioridad sobre el de la raíz (que puede tener `!.vscode/tasks.json`).
fn hide_from_git(cwd: &str) {
    let own = ignore_path(cwd);
    if !own.exists() {
        let _ = fs::write(&own, format!("{IGNORE_HEADER}\ntasks.json\n.gitignore\n"));
    }
    let info = Path::new(cwd).join(".git").join("info");
    if !Path::new(cwd).join(".git").is_dir() || fs::create_dir_all(&info).is_err() {
        return;
    }
    let exclude = info.join("exclude");
    let current = fs::read_to_string(&exclude).unwrap_or_default();
    if current.lines().any(|l| l.trim() == ".vscode/tasks.json") {
        return;
    }
    let sep = if current.is_empty() || current.ends_with('\n') { "" } else { "\n" };
    let _ = fs::write(&exclude, format!("{current}{sep}.vscode/tasks.json\n"));
}

fn open_in_windows_terminal(terminals: &[&ActionSpec]) -> Result<(), String> {
    let mut cmd = Command::new("wt");
    cmd.args(["-w", "new"]);
    for (i, t) in terminals.iter().enumerate() {
        if i > 0 {
            cmd.arg(";");
        }
        cmd.args(["new-tab", "--title"])
            .arg(&t.name)
            .arg("--suppressApplicationTitle")
            .arg("-d")
            .arg(&t.cwd);
        if !t.command.trim().is_empty() {
            cmd.args(["powershell", "-NoExit", "-Command"]).arg(with_path(&t.command, &t.cwd));
        }
    }
    cmd.spawn().map_err(|e| format!("No se pudo abrir Windows Terminal: {e}"))?;
    Ok(())
}

/// Ejecuta las acciones y devuelve avisos para mostrar al usuario.
#[tauri::command]
pub fn run_actions(app: tauri::AppHandle, spec: RunSpec) -> Result<Vec<String>, String> {
    log::info!("Abriendo «{}» ({} acciones)", spec.workspace_name, spec.actions.len());
    let result = run(app, &spec);
    match &result {
        Ok(warnings) => warnings.iter().for_each(|w| log::warn!("«{}»: {w}", spec.workspace_name)),
        Err(e) => log::error!("No se pudo abrir «{}»: {e}", spec.workspace_name),
    }
    result
}

fn run(app: tauri::AppHandle, spec: &RunSpec) -> Result<Vec<String>, String> {
    let mut warnings: Vec<String> = Vec::new();
    let actions = &spec.actions;

    // Una terminal "integrada" solo es posible si en esta misma ejecución se abre VS Code en esa carpeta.
    let vscode_cwds: Vec<&str> = actions
        .iter()
        .filter(|a| a.kind == "editor" && is_vscode_command(&a.command))
        .map(|a| a.cwd.as_str())
        .collect();

    let mut wt_terminals: Vec<&ActionSpec> = Vec::new();
    let mut integrated: Vec<(&str, Vec<&ActionSpec>)> =
        vscode_cwds.iter().map(|c| (*c, Vec::new())).collect();

    for a in actions.iter().filter(|a| a.kind == "terminal") {
        let slot = integrated.iter_mut().find(|(c, _)| *c == a.cwd);
        match (a.host.as_str(), slot) {
            ("vscode", Some((_, list))) => list.push(a),
            ("vscode", None) => {
                warnings.push(format!(
                    "«{}» se abrió en Windows Terminal: las terminales integradas necesitan la acción «Editor de código» con VS Code en esa carpeta.",
                    a.name
                ));
                wt_terminals.push(a);
            }
            _ => wt_terminals.push(a),
        }
    }

    // Se abre un workspace si hay varias carpetas con VS Code que van juntas, o si se pide el chat de Claude Code
    // y hay una sola ventana de VS Code (el chat necesita la tarea del workspace).
    let vscode_editors: Vec<&ActionSpec> = actions
        .iter()
        .filter(|a| a.kind == "editor" && is_vscode_command(&a.command))
        .collect();
    let mut joined: Vec<&ActionSpec> = Vec::new();
    for a in &vscode_editors {
        if !joined.iter().any(|j| j.cwd == a.cwd) {
            joined.push(a);
        }
    }
    let windows = joined.len();
    let use_workspace = (spec.join && windows >= 2) || (spec.claude_chat.is_some() && (spec.join || windows == 1));
    if !use_workspace {
        joined.clear();
    }
    let chat = match &spec.claude_chat {
        Some(_) if windows == 0 => {
            warnings.push("No se abrió el chat de Claude Code: ningún proyecto abre VS Code.".to_string());
            None
        }
        Some(_) if !use_workspace => {
            warnings.push(
                "No se abrió el chat de Claude Code: los proyectos se abren en ventanas separadas.".to_string(),
            );
            None
        }
        Some(prompt) => {
            let exe = joined[0].command.split_whitespace().next().unwrap_or("code");
            Some(claude_chat_task(exe, prompt))
        }
        None => None,
    };

    // Terminales integradas: en el workspace si las carpetas se abren juntas; si no, en el tasks.json de cada una.
    // En ambos casos se limpia el tasks.json que CodeHub haya dejado y ya no corresponda.
    let mut workspace_terminals: Vec<&ActionSpec> = Vec::new();
    for (cwd, list) in integrated.iter_mut() {
        let in_workspace = joined.iter().any(|j| j.cwd == *cwd);
        let own: &[&ActionSpec] = if in_workspace { &[] } else { list.as_slice() };
        if let Err(why) = sync_tasks(cwd, own) {
            for t in list.iter() {
                warnings.push(format!("«{}» se abrió en Windows Terminal: {why}.", t.name));
                wt_terminals.push(t);
            }
        } else if in_workspace {
            workspace_terminals.extend(list.iter());
        }
    }

    if !joined.is_empty() {
        let file = write_workspace(&app, spec, &joined, &workspace_terminals, chat)?;
        shell(&workspace_command(&vscode_editors, &file), &joined[0].cwd)
            .map_err(|e| format!("No se pudo abrir VS Code: {e}"))?;
    }

    for a in actions.iter().filter(|a| a.kind == "editor") {
        if a.command.trim().is_empty() || joined.iter().any(|j| j.cwd == a.cwd && is_vscode_command(&a.command)) {
            continue;
        }
        shell(&with_path(&a.command, &a.cwd), &a.cwd)
            .map_err(|e| format!("No se pudo abrir el editor ({}): {e}", a.command))?;
    }
    for a in actions.iter().filter(|a| a.kind == "command") {
        if a.command.trim().is_empty() {
            continue;
        }
        shell(&with_path(&a.command, &a.cwd), &a.cwd)
            .map_err(|e| format!("No se pudo ejecutar «{}»: {e}", a.command))?;
    }
    if !wt_terminals.is_empty() {
        open_in_windows_terminal(&wt_terminals)?;
    }
    layout::after_launch(app.clone(), spec.workspace_id.clone(), spec.track.clone(), spec.zones.clone());
    for a in actions.iter().filter(|a| a.kind == "url") {
        let url = if a.command.trim().is_empty() { DEFAULT_URL } else { a.command.trim() };
        let opened = Opened { group: spec.workspace_id.clone(), zones: spec.zones.clone() };
        if url.contains("{port}") {
            // El puerto se conoce recién cuando el proyecto levanta: se espera en segundo plano.
            wait_and_open(app.clone(), a.cwd.clone(), url.to_string(), a.name.clone(), opened);
        } else {
            let before = layout::snapshot();
            let exe = browser::open_new_window(url).map_err(|e| format!("No se pudo abrir {url}: {e}"))?;
            layout::after_browser(app.clone(), opened.group, opened.zones, before, exe);
        }
    }
    Ok(warnings)
}

const DEFAULT_URL: &str = "http://localhost:{port}";

pub(crate) fn open_url(url: &str) -> std::io::Result<std::process::Child> {
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "start", "", url]);
    quiet(&mut cmd).spawn()
}

/// Busca un puerto en escucha cuyo proceso (o sus padres) se haya lanzado desde la carpeta del proyecto.
#[cfg(windows)]
fn find_port(cwd: &str) -> Option<u16> {
    const SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$p = @{}
Get-CimInstance Win32_Process | ForEach-Object { $p[[int]$_.ProcessId] = $_ }
Get-NetTCPConnection -State Listen | Sort-Object LocalPort -Unique | ForEach-Object {
  $id = [int]$_.OwningProcess; $chain = @(); $n = 0
  while ($id -and $p.ContainsKey($id) -and $n -lt 4) { $chain += $p[$id].CommandLine; $id = [int]$p[$id].ParentProcessId; $n++ }
  [pscustomobject]@{ port = $_.LocalPort; chain = ($chain -join ' || ') }
} | ConvertTo-Json -Compress
"#;
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT]);
    let out = quiet(&mut cmd).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let value: serde_json::Value = serde_json::from_str(text.trim()).ok()?;
    let rows = match value {
        serde_json::Value::Array(a) => a,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => return None,
    };
    let norm = |s: &str| s.to_lowercase().replace('/', "\\");
    let root = norm(cwd).trim_end_matches('\\').to_string();
    let ignore = ["microsoft vs code", ".vscode\\extensions", "codehub.exe", "msedgewebview2"];
    let mut ports: Vec<u16> = rows
        .iter()
        .filter_map(|r| {
            let port = r.get("port")?.as_u64()? as u16;
            let chain = norm(r.get("chain")?.as_str()?);
            let ours = chain.contains(&root) && !ignore.iter().any(|i| chain.contains(i));
            // 9229/9230 son los puertos de depuración de Node, no del sitio.
            (ours && port != 9229 && port != 9230).then_some(port)
        })
        .collect();
    ports.sort_unstable();
    ports.first().copied()
}

#[cfg(not(windows))]
fn find_port(_cwd: &str) -> Option<u16> {
    None
}

/// A qué grupo pertenece la ventana del navegador que se abre, y dónde va.
struct Opened {
    group: String,
    zones: Option<Zones>,
}

fn wait_and_open(app: tauri::AppHandle, cwd: String, template: String, name: String, opened: Opened) {
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(120);
        while Instant::now() < deadline {
            if let Some(port) = find_port(&cwd) {
                let before = layout::snapshot();
                if let Ok(exe) = browser::open_new_window(&template.replace("{port}", &port.to_string())) {
                    layout::after_browser(app, opened.group, opened.zones, before, exe);
                }
                return;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        let _ = app.emit(
            "codehub-notice",
            format!("No se detectó el puerto de «{name}» en 2 minutos, así que no se abrió el navegador."),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn editor(cwd: &str, command: &str) -> ActionSpec {
        ActionSpec { kind: "editor".into(), name: "x".into(), cwd: cwd.into(), command: command.into(), host: String::new() }
    }

    #[test]
    fn workspace_command_keeps_chained_commands_once() {
        let claude = "code . && code --open-url \"vscode://anthropic.claude-code/open\"";
        let a = editor("C:/a", claude);
        let b = editor("C:/b", claude);
        assert_eq!(
            workspace_command(&[&a, &b], "C:/ws/g.code-workspace"),
            "code \"C:/ws/g.code-workspace\" && code --open-url \"vscode://anthropic.claude-code/open\""
        );
    }

    #[test]
    fn workspace_command_replaces_path_or_adds_file() {
        let a = editor("C:/a", "code \"{path}\" -n");
        assert_eq!(workspace_command(&[&a], "W"), "code \"W\" -n");
        let b = editor("C:/b", "code");
        assert_eq!(workspace_command(&[&b], "W"), "code \"W\"");
    }

    #[test]
    fn claude_chat_task_encodes_prompt() {
        let task = claude_chat_task("code", " qué hay & por hacer? ");
        assert_eq!(task["command"], "code");
        assert_eq!(
            task["args"][1]["value"],
            "vscode://anthropic.claude-code/open?prompt=qu%C3%A9%20hay%20%26%20por%20hacer%3F"
        );
        assert_eq!(claude_chat_task("code", "  ")["args"][1]["value"], CLAUDE_CHAT_URI);
    }
}
