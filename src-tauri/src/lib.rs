use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::Manager;

mod actions;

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

#[tauri::command]
async fn git_info(path: String) -> GitInfo {
    let is_repo = git(&path, &["rev-parse", "--is-inside-work-tree"]).as_deref() == Some("true");
    if !is_repo {
        return GitInfo { is_repo: false, branch: String::new(), changes: 0, ahead: 0 };
    }
    let branch = git(&path, &["branch", "--show-current"])
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| "HEAD".to_string());
    let changes = git(&path, &["status", "--porcelain"])
        .map(|s| s.lines().count() as u32)
        .unwrap_or(0);
    let ahead = git(&path, &["rev-list", "--count", "@{u}..HEAD"])
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    GitInfo { is_repo, branch, changes, ahead }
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
    let root = Path::new(&path);
    let found = icon_from_html(root)
        .or_else(|| ICON_CANDIDATES.iter().map(|c| root.join(c)).find(|p| p.is_file()))?;
    let mime = mime_for(&found)?;
    let bytes = fs::read(&found).ok()?;
    if bytes.is_empty() || bytes.len() > 1_000_000 {
        return None;
    }
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

// ---------- Almacenamiento ----------

fn store_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("store.json"))
}

#[tauri::command]
fn load_store(app: tauri::AppHandle) -> Result<String, String> {
    let path = store_path(&app)?;
    Ok(fs::read_to_string(path).unwrap_or_else(|_| r#"{"groups":[]}"#.to_string()))
}

#[tauri::command]
fn save_store(app: tauri::AppHandle, data: String) -> Result<(), String> {
    fs::write(store_path(&app)?, data).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            git_info,
            find_icon,
            load_store,
            save_store,
            actions::run_actions
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar CodeHub");
}