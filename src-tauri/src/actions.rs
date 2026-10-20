use crate::quiet;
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
fn write_workspace(app: &tauri::AppHandle, spec: &RunSpec, editors: &[&ActionSpec]) -> Result<String, String> {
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
    let json = serde_json::to_string_pretty(&serde_json::json!({ "folders": folders })).map_err(|e| e.to_string())?;
    fs::write(&file, json).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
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
    let mut used: Vec<String> = Vec::new();
    let tasks: Vec<_> = terminals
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
                with_path(&t.command, cwd)
            };
            serde_json::json!({
                "label": label,
                "type": "shell",
                "command": command,
                "isBackground": true,
                "runOptions": { "runOn": "folderOpen" },
                "presentation": { "reveal": "always", "panel": "dedicated", "showReuseMessage": false, "focus": false },
                "problemMatcher": []
            })
        })
        .collect();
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

    // tasks.json de cada carpeta que abre VS Code (también limpia el que ya no se necesita).
    for (cwd, list) in integrated.iter_mut() {
        if let Err(why) = sync_tasks(cwd, list) {
            for t in list.iter() {
                warnings.push(format!("«{}» se abrió en Windows Terminal: {why}.", t.name));
                wt_terminals.push(t);
            }
        }
    }

    // Varias carpetas con VS Code: una sola ventana con todas (workspace multi-carpeta).
    let mut joined: Vec<&ActionSpec> = Vec::new();
    if spec.join {
        for a in actions.iter().filter(|a| a.kind == "editor" && is_vscode_command(&a.command)) {
            if !joined.iter().any(|j| j.cwd == a.cwd) {
                joined.push(a);
            }
        }
        if joined.len() >= 2 {
            let file = write_workspace(&app, &spec, &joined)?;
            let exe = joined[0].command.split_whitespace().next().unwrap_or("code");
            shell(&format!("{exe} \"{file}\""), &joined[0].cwd)
                .map_err(|e| format!("No se pudo abrir VS Code: {e}"))?;
        } else {
            joined.clear();
        }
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
    for a in actions.iter().filter(|a| a.kind == "url") {
        let url = if a.command.trim().is_empty() { DEFAULT_URL } else { a.command.trim() };
        if url.contains("{port}") {
            // El puerto se conoce recién cuando el proyecto levanta: se espera en segundo plano.
            wait_and_open(app.clone(), a.cwd.clone(), url.to_string(), a.name.clone());
        } else {
            open_url(url).map_err(|e| format!("No se pudo abrir {url}: {e}"))?;
        }
    }
    Ok(warnings)
}

const DEFAULT_URL: &str = "http://localhost:{port}";

fn open_url(url: &str) -> std::io::Result<std::process::Child> {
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

fn wait_and_open(app: tauri::AppHandle, cwd: String, template: String, name: String) {
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(120);
        while Instant::now() < deadline {
            if let Some(port) = find_port(&cwd) {
                let _ = open_url(&template.replace("{port}", &port.to_string()));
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
