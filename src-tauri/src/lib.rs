use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

mod actions;
mod agent;
mod browser;
mod claude;
mod dock;
mod hotkeys;
mod layout;
mod notch;
mod notify;
mod secret;
mod snap;
mod term;
mod store;
mod tray;
mod update;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GitInfo {
    is_repo: bool,
    branch: String,
    changes: u32,
    ahead: u32,
}

pub(crate) fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn git(path: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(path);
    let out = quiet(&mut cmd).output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        None
    }
}

/// Rama, cambios y commits sin push a partir de `git status --porcelain=v2 --branch`. Sin salida = no es un repo.
fn parse_status(out: Option<&str>) -> GitInfo {
    let Some(out) = out else {
        return GitInfo { is_repo: false, branch: String::new(), changes: 0, ahead: 0 };
    };
    let (mut branch, mut changes, mut ahead) = (String::from("HEAD"), 0, 0);
    for line in out.lines() {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            if head != "(detached)" {
                branch = head.to_string();
            }
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            ahead = ab.split_whitespace().next().and_then(|a| a.trim_start_matches('+').parse().ok()).unwrap_or(0);
        } else if !line.starts_with('#') && !line.is_empty() {
            changes += 1;
        }
    }
    GitInfo { is_repo: true, branch, changes, ahead }
}

/// Un solo proceso de git (antes eran cuatro). `--no-optional-locks` evita trabar el índice mientras el usuario usa
/// git en esa carpeta. Corre fuera del runtime async: lanzar procesos bloquea el hilo.
#[tauri::command]
async fn git_info(path: String) -> GitInfo {
    tauri::async_runtime::spawn_blocking(move || {
        parse_status(git(&path, &["--no-optional-locks", "status", "--porcelain=v2", "--branch"]).as_deref())
    })
    .await
    .unwrap_or(GitInfo { is_repo: false, branch: String::new(), changes: 0, ahead: 0 })
}

// ---------- Detalle del repositorio ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    hash: String,
    subject: String,
    author: String,
    date: String,
}

/// Lo que se puede saber de una carpeta leyendo solo el disco (sin red).
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct RepoDetails {
    is_repo: bool,
    remote: Option<String>,
    upstream: Option<String>,
    behind: u32,
    commit_count: u32,
    first_commit: Option<String>,
    last_tag: Option<String>,
    branches: Vec<String>,
    contributors: u32,
    recent: Vec<Commit>,
    stack: Vec<String>,
    package_manager: Option<String>,
    version: Option<String>,
    description: Option<String>,
    scripts: Vec<String>,
}

const FRAMEWORKS: &[(&str, &str)] = &[
    ("react", "React"),
    ("next", "Next.js"),
    ("vue", "Vue"),
    ("svelte", "Svelte"),
    ("@angular/core", "Angular"),
    ("astro", "Astro"),
    ("vite", "Vite"),
    ("@tauri-apps/api", "Tauri"),
    ("electron", "Electron"),
    ("express", "Express"),
    ("@nestjs/core", "NestJS"),
    ("tailwindcss", "Tailwind CSS"),
];

const MARKERS: &[(&[&str], &str)] = &[
    (&["Cargo.toml", "src-tauri/Cargo.toml"], "Rust"),
    (&["pyproject.toml", "requirements.txt", "setup.py"], "Python"),
    (&["go.mod"], "Go"),
    (&["pom.xml", "build.gradle", "build.gradle.kts"], "Java"),
    (&["composer.json"], "PHP"),
    (&["Gemfile"], "Ruby"),
    (&["Dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yaml"], "Docker"),
];

const LOCKFILES: &[(&str, &str)] = &[
    ("pnpm-lock.yaml", "pnpm"),
    ("yarn.lock", "yarn"),
    ("bun.lockb", "bun"),
    ("bun.lock", "bun"),
    ("package-lock.json", "npm"),
];

/// Lee `key = "valor"` de la sección [package] o [project] de un TOML simple.
fn toml_value(text: &str, key: &str) -> Option<String> {
    let mut in_section = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            in_section = line == "[package]" || line == "[project]";
            continue;
        }
        if !in_section {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == key {
                return Some(v.trim().trim_matches('"').to_string()).filter(|s| !s.is_empty());
            }
        }
    }
    None
}

fn read_manifests(root: &Path, d: &mut RepoDetails) {
    let has = |f: &str| root.join(f).exists();
    let mut stack: Vec<&str> = Vec::new();

    if let Ok(text) = fs::read_to_string(root.join("package.json")) {
        stack.push("Node.js");
        if has("tsconfig.json") {
            stack.push("TypeScript");
        }
        if let Ok(pkg) = serde_json::from_str::<serde_json::Value>(&text) {
            let field = |k: &str| pkg.get(k).and_then(|v| v.as_str()).map(str::to_string).filter(|v| !v.is_empty());
            d.version = field("version");
            d.description = field("description");
            if let Some(scripts) = pkg.get("scripts").and_then(|v| v.as_object()) {
                d.scripts = scripts.keys().cloned().collect();
            }
            let deps: Vec<&String> = ["dependencies", "devDependencies"]
                .iter()
                .filter_map(|k| pkg.get(*k)?.as_object())
                .flat_map(|o| o.keys())
                .collect();
            for (dep, label) in FRAMEWORKS {
                if deps.iter().any(|x| x.as_str() == *dep) {
                    stack.push(label);
                }
            }
        }
        d.package_manager = LOCKFILES.iter().find(|(f, _)| has(f)).map(|(_, m)| m.to_string());
    }

    for toml in ["Cargo.toml", "pyproject.toml"] {
        if let Ok(text) = fs::read_to_string(root.join(toml)) {
            d.version = d.version.take().or_else(|| toml_value(&text, "version"));
            d.description = d.description.take().or_else(|| toml_value(&text, "description"));
        }
    }

    for (files, label) in MARKERS {
        if files.iter().any(|f| has(f)) {
            stack.push(label);
        }
    }
    let dotnet = fs::read_dir(root).into_iter().flatten().flatten().any(|e| {
        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
        name.ends_with(".sln") || name.ends_with(".csproj")
    });
    if dotnet {
        stack.push(".NET");
    }
    d.stack = stack.iter().map(|s| s.to_string()).collect();
}

#[tauri::command]
async fn repo_details(path: String) -> RepoDetails {
    tauri::async_runtime::spawn_blocking(move || read_repo(&path)).await.unwrap_or_default()
}

fn read_repo(path: &str) -> RepoDetails {
    let path = path.to_string();
    let mut d = RepoDetails::default();
    read_manifests(Path::new(&path), &mut d);
    d.is_repo = git(&path, &["rev-parse", "--is-inside-work-tree"]).as_deref() == Some("true");
    if !d.is_repo {
        return d;
    }
    let text = |args: &[&str]| git(&path, args).filter(|s| !s.is_empty());
    let count = |args: &[&str]| git(&path, args).and_then(|s| s.trim().parse().ok()).unwrap_or(0);

    d.remote = text(&["remote", "get-url", "origin"]).or_else(|| {
        let first = text(&["remote"])?.lines().next()?.to_string();
        text(&["remote", "get-url", &first])
    });
    d.upstream = text(&["rev-parse", "--abbrev-ref", "@{u}"]);
    d.behind = count(&["rev-list", "--count", "HEAD..@{u}"]);
    d.commit_count = count(&["rev-list", "--count", "HEAD"]);
    d.first_commit = text(&["rev-list", "--max-parents=0", "HEAD"])
        .and_then(|h| h.lines().last().map(str::to_string))
        .and_then(|h| text(&["log", "-1", "--format=%aI", &h]));
    d.last_tag = text(&["describe", "--tags", "--abbrev=0"]);
    d.branches = text(&["branch", "--format=%(refname:short)"])
        .map(|s| s.lines().map(str::to_string).collect())
        .unwrap_or_default();
    d.contributors = text(&["shortlog", "-sn", "HEAD"]).map(|s| s.lines().count() as u32).unwrap_or(0);
    d.recent = text(&["log", "-n", "5", "--format=%h%x1f%s%x1f%an%x1f%aI"])
        .map(|s| {
            s.lines()
                .filter_map(|l| {
                    let mut p = l.split('\x1f');
                    Some(Commit {
                        hash: p.next()?.to_string(),
                        subject: p.next()?.to_string(),
                        author: p.next()?.to_string(),
                        date: p.next()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    d
}

/// Abre una dirección web en el navegador predeterminado.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(format!("Dirección no válida: {url}"));
    }
    actions::open_url(&url).map(|_| ()).map_err(|e| e.to_string())
}

// ---------- Favicon ----------

const ICON_CANDIDATES: &[&str] = &[
    "public/favicon.ico",
    "public/favicon.svg",
    "public/favicon.png",
    "static/favicon.ico",
    "static/favicon.png",
    "app/favicon.ico",
    "src/app/favicon.ico",
    "src/favicon.ico",
    "wwwroot/favicon.ico",
    "wwwroot/favicon.png",
    "favicon.ico",
    "favicon.svg",
    "favicon.png",
    "public/icon.png",
    "public/logo.svg",
    "public/logo.png",
    "src/assets/favicon.ico",
    "src/assets/logo.svg",
    "src/assets/logo.png",
    "assets/favicon.ico",
    "assets/icon.png",
];

const HTML_ENTRIES: &[&str] = &["index.html", "public/index.html", "src/index.html", "app/index.html"];

fn mime_for(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "ico" => Some("image/x-icon"),
        "png" => Some("image/png"),
        "svg" => Some("image/svg+xml"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Busca `<link rel="icon" href="...">` en el HTML de entrada del proyecto.
fn icon_from_html(root: &Path) -> Option<PathBuf> {
    for entry in HTML_ENTRIES {
        let html_path = root.join(entry);
        let Ok(text) = fs::read_to_string(&html_path) else { continue };
        let lower = text.to_ascii_lowercase();
        let mut from = 0;
        while let Some(i) = lower[from..].find("<link") {
            let start = from + i;
            let Some(len) = lower[start..].find('>') else { break };
            let end = start + len;
            from = end;
            let tag_l = &lower[start..end];
            let is_icon = tag_l.contains("rel=\"icon\"")
                || tag_l.contains("rel='icon'")
                || tag_l.contains("shortcut icon");
            if !is_icon {
                continue;
            }
            let Some(h) = tag_l.find("href=") else { continue };
            let quote = tag_l.as_bytes().get(h + 5).copied();
            let (Some(b'"') | Some(b'\'')) = quote else { continue };
            let q = quote.unwrap() as char;
            let value_start = h + 6;
            let Some(vlen) = text[start + value_start..end].find(q) else { continue };
            let mut href = text[start + value_start..start + value_start + vlen].to_string();
            if href.starts_with("http") || href.starts_with("data:") || href.starts_with("//") {
                continue;
            }
            for prefix in ["%PUBLIC_URL%", "%BASE_URL%"] {
                href = href.replace(prefix, "");
            }
            let href = href.split(['?', '#']).next().unwrap_or("").trim_start_matches("./").trim_start_matches('/');
            if href.is_empty() {
                continue;
            }
            let html_dir = html_path.parent().unwrap_or(root);
            for base in [root.join("public"), root.to_path_buf(), root.join("src"), html_dir.to_path_buf()] {
                let candidate = base.join(href);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

#[tauri::command]
async fn find_icon(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || read_icon(&path)).await.ok().flatten()
}

/// Abre la carpeta en el Explorador.
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    if !Path::new(&path).is_dir() {
        return Err(format!("No existe la carpeta {path}"));
    }
    #[cfg(windows)]
    let opener = "explorer";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let opener = "xdg-open";
    Command::new(opener).arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn read_icon(path: &str) -> Option<String> {
    let root = Path::new(path);
    let found = icon_from_html(root)
        .or_else(|| ICON_CANDIDATES.iter().map(|c| root.join(c)).find(|p| p.is_file()))?;
    let mime = mime_for(&found)?;
    let bytes = fs::read(&found).ok()?;
    if bytes.is_empty() || bytes.len() > 1_000_000 {
        return None;
    }
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

/// Si se abrió solo al iniciar Windows: en ese caso la app completa no se muestra (queda en la bandeja).
#[tauri::command]
fn started_hidden() -> bool {
    std::env::args().any(|a| a == tray::AUTOSTART_ARG)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Una sola copia: abrirla de nuevo muestra la que ya está. En desarrollo no, para poder usarla al lado de la
    // versión instalada.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::restore(app)));
    builder
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .max_file_size(2_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().arg(tray::AUTOSTART_ARG).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            git_info,
            repo_details,
            open_external,
            find_icon,
            open_folder,
            store::load_store,
            store::save_store,
            store::data_location,
            store::set_data_location,
            store::open_data_dir,
            started_hidden,
            update::check_update,
            update::pending_update,
            update::install_update,
            actions::run_actions,
            dock::set_mode,
            dock::show_app,
            dock::dock_layout,
            dock::dock_cursor,
            claude::claude_sessions,
            claude::claude_ack,
            claude::claude_hooks,
            claude::claude_connect,
            agent::claude_agent_info,
            agent::claude_chat_send,
            agent::claude_chat_stop,
            notch::notch_layout,
            notch::notch_drag,
            term::term_run,
            term::term_input,
            term::term_stop,
            term::term_resolve,
            term::git_switch,
            layout::track_windows,
            layout::active_groups,
            layout::focus_group,
            layout::front_group,
            layout::use_group,
            layout::close_group,
            layout::layout_area,
            layout::front_app,
            layout::go_leisure,
            snap::zones_hover,
            secret::seal_secret,
            secret::open_secret,
            notify::toast_layout,
            notify::toast_hide,
            notify::toast_sound
        ])
        .manage(claude::Sessions::default())
        .manage(agent::Chats::default())
        .manage(term::Terms::default())
        .setup(|app| {
            log::info!("CodeHub {} iniciado", app.package_info().version);
            claude::listen(app.handle().clone());
            layout::watch(app.handle().clone());
            dock::watch_fullscreen(app.handle().clone());
            tray::create(app.handle())?;
            update::watch(app.handle().clone());
            snap::start(app.handle());
            hotkeys::start(app.handle());
            notify::start(app.handle());
            store::watch(app.handle().clone());
            Ok(())
        })
        // Cerrar la ventana la manda a la bandeja; para salir está «Salir» en el ícono de la bandeja.
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = win.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error al iniciar CodeHub")
        // La franja de la barra fija queda reservada hasta que se libera: salir por donde sea la tiene que soltar.
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                log::info!("CodeHub cerrado");
                dock::release(app);
                term::stop_all(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2_status() {
        let out = "# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/a.rs\n? nuevo.txt";
        let i = parse_status(Some(out));
        assert!(i.is_repo);
        assert_eq!((i.branch.as_str(), i.changes, i.ahead), ("main", 2, 2));
        // Sin upstream no hay branch.ab; desacoplado queda «HEAD».
        let i = parse_status(Some("# branch.oid abc\n# branch.head (detached)"));
        assert_eq!((i.branch.as_str(), i.changes, i.ahead), ("HEAD", 0, 0));
        assert!(!parse_status(None).is_repo);
    }
}