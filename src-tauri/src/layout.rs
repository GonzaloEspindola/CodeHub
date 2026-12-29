//! Ventanas de cada grupo: al abrirlo, CodeHub busca las ventanas que aparecen (VS Code, Windows Terminal, la
//! ventana nueva del navegador), las acomoda en las zonas de la disposición elegida y las recuerda para poder traerlas al frente.

use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

/// Una zona como fracción del área libre de la pantalla (0 a 1).
#[derive(Deserialize, Clone, Copy)]
pub struct Frac {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// Dónde va cada tipo de ventana. Sin zona, la ventana no se mueve.
#[derive(Deserialize, Clone, Default)]
pub struct Zones {
    editor: Option<Frac>,
    browser: Option<Frac>,
    terminal: Option<Frac>,
}

/// Cómo reconocer las ventanas de un grupo por su título.
#[derive(Deserialize, Clone, Default)]
pub struct Track {
    /// Carpetas o workspace que muestra VS Code en el título.
    editors: Vec<String>,
    /// Títulos de las terminales de Windows Terminal.
    terminals: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Role {
    Editor,
    Browser,
    Terminal,
    /// Cualquier otra ventana que el usuario sumó al grupo arrastrándola a una zona con Ctrl.
    Linked,
}

/// Una ventana de un grupo (el HWND como número, para poder compartirlo entre hilos).
#[derive(Clone, Copy)]
struct Entry {
    role: Role,
    hwnd: isize,
    /// Zona propia (la que eligió al vincularla); si no, la de su tipo en la disposición.
    zone: Option<Frac>,
    /// Ya estaba abierta antes que el grupo (la dirección se abrió como pestaña del navegador de siempre): se trae al
    /// frente, pero cerrar el grupo no la cierra.
    shared: bool,
}

static TRACKED: LazyLock<Mutex<HashMap<String, Vec<Entry>>>> = LazyLock::new(Default::default);
static ACTIVE: LazyLock<Mutex<Vec<String>>> = LazyLock::new(Default::default);
/// El grupo de la ventana que está adelante, si es de alguno.
static FRONT: Mutex<Option<String>> = Mutex::new(None);
/// El programa de adelante cuando no es de ningún grupo (lo que muestra «Ocio»).
static FRONT_APP: Mutex<Option<String>> = Mutex::new(None);
/// El último grupo con el que se trabajó (se abrió, se trajo al frente, se eligió en el dock o tuvo una ventana
/// adelante): a ese se suman las ventanas que se vinculan con Ctrl.
static LAST: Mutex<Option<String>> = Mutex::new(None);

fn set_last(group: &str) {
    if let Ok(mut last) = LAST.lock() {
        *last = Some(group.to_string());
    }
}

/// El dock avisa qué grupo se está mirando (su panel está abierto): es el destino de los vínculos.
#[tauri::command]
pub fn use_group(group: String) {
    set_last(&group);
}

const EDITORS: &[&str] = &["code.exe", "code - insiders.exe", "cursor.exe", "windsurf.exe", "vscodium.exe"];
const BROWSERS: &[&str] = &[
    "chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe", "thorium.exe", "arc.exe",
    "firefox.exe", "zen.exe", "librewolf.exe", "floorp.exe", "waterfox.exe",
];
const TERMINALS: &[&str] = &["windowsterminal.exe"];

/// VS Code arma el título como «archivo - carpeta - Visual Studio Code»: alcanza con que una parte coincida.
fn title_has(title: &str, names: &[String]) -> bool {
    title.split(" - ").map(str::trim).any(|part| names.iter().any(|n| part.eq_ignore_ascii_case(n.trim())))
}

/// Igual que `role_of`, pero mira el título primero: averiguar el ejecutable abre el proceso, y casi ninguna ventana
/// tiene un título que coincida.
fn role_of_win(w: &win::Win, track: &Track) -> Option<Role> {
    if !title_has(&w.title, &track.editors) && !title_has(&w.title, &track.terminals) {
        return None;
    }
    role_of(&w.exe(), &w.title, track)
}

fn role_of(exe: &str, title: &str, track: &Track) -> Option<Role> {
    if EDITORS.contains(&exe) && title_has(title, &track.editors) {
        Some(Role::Editor)
    } else if TERMINALS.contains(&exe) && title_has(title, &track.terminals) {
        Some(Role::Terminal)
    } else {
        None
    }
}

fn zone(zones: &Option<Zones>, role: Role) -> Option<Frac> {
    let z = zones.as_ref()?;
    match role {
        Role::Editor => z.editor,
        Role::Browser => z.browser,
        Role::Terminal => z.terminal,
        Role::Linked => None,
    }
}

/// Área libre (sin barra de tareas ni barra fija) del monitor donde está CodeHub, en píxeles físicos.
pub(crate) fn area(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    let dock = app.get_webview_window("dock").filter(|d| d.is_visible().unwrap_or(false));
    let win = dock.or_else(|| app.get_webview_window("main"))?;
    let monitor = win.current_monitor().ok().flatten().or_else(|| win.primary_monitor().ok().flatten())?;
    let a = monitor.work_area();
    Some((a.position.x, a.position.y, a.size.width as i32, a.size.height as i32))
}

/// Ancho y alto del área donde se acomodan las ventanas, en píxeles físicos (para los tamaños fijos en píxeles).
#[tauri::command]
pub fn layout_area(app: AppHandle) -> Option<(i32, i32)> {
    area(&app).map(|(_, _, w, h)| (w, h))
}

fn rect(app: &AppHandle, f: Frac) -> Option<(i32, i32, i32, i32)> {
    let (ax, ay, aw, ah) = area(app)?;
    // Bordes redondeados por separado, para que zonas vecinas no dejen huecos de un píxel.
    let edge = |start: i32, size: i32, from: f64| start + (from * size as f64).round() as i32;
    let (x0, x1) = (edge(ax, aw, f.x), edge(ax, aw, f.x + f.w));
    let (y0, y1) = (edge(ay, ah, f.y), edge(ay, ah, f.y + f.h));
    Some((x0, y0, x1 - x0, y1 - y0))
}

pub(crate) fn place_in(app: &AppHandle, hwnd: isize, f: Option<Frac>) {
    if let Some(r) = f.and_then(|f| rect(app, f)) {
        win::place(hwnd, r);
    }
}

fn record(group: &str, role: Role, hwnd: isize, shared: bool) {
    if let Ok(mut map) = TRACKED.lock() {
        let list = map.entry(group.to_string()).or_default();
        if !list.iter().any(|e| e.hwnd == hwnd) {
            list.push(Entry { role, hwnd, zone: None, shared });
        }
    }
}

/// Suma una ventana al grupo con su propia zona («traer al frente» la trae y la deja ahí). Si ya era del grupo, solo
/// cambia su zona.
pub(crate) fn link(app: &AppHandle, group: &str, hwnd: isize, zone: Frac) {
    if let Ok(mut map) = TRACKED.lock() {
        // Una ventana vinculada pertenece a un solo grupo: se saca de los demás.
        for (g, list) in map.iter_mut() {
            if g != group {
                list.retain(|e| e.hwnd != hwnd);
            }
        }
        let list = map.entry(group.to_string()).or_default();
        match list.iter_mut().find(|e| e.hwnd == hwnd) {
            Some(e) => e.zone = Some(zone),
            None => list.push(Entry { role: Role::Linked, hwnd, zone: Some(zone), shared: false }),
        }
    }
    refresh(app);
}

/// A qué grupo se suma una ventana que se arrastra: al último con el que se trabajó; si no hay, al suyo (si ya es
/// de uno).
pub(crate) fn link_target(hwnd: isize) -> Option<String> {
    LAST.lock().ok().and_then(|l| l.clone()).or_else(|| {
        TRACKED.lock().ok().and_then(|map| {
            map.iter().find(|(_, list)| list.iter().any(|e| e.hwnd == hwnd)).map(|(g, _)| g.clone())
        })
    })
}

/// Ventanas vivas de un grupo (descarta las que se cerraron).
fn alive(group: &str) -> Vec<Entry> {
    let Ok(mut map) = TRACKED.lock() else { return Vec::new() };
    let Some(list) = map.get_mut(group) else { return Vec::new() };
    list.retain(|e| win::alive(e.hwnd));
    list.clone()
}

/// Después de abrir un grupo: durante un rato, cada ventana nueva de VS Code o Windows Terminal que coincida se
/// acomoda en su zona (una sola vez) y queda asociada al grupo. VS Code puede tardar varios segundos en abrir.
pub fn after_launch(app: AppHandle, group: String, track: Track, zones: Option<Zones>) {
    set_last(&group);
    if track.editors.is_empty() && track.terminals.is_empty() {
        return;
    }
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(45);
        let mut done: HashSet<isize> = HashSet::new();
        while Instant::now() < deadline {
            for w in win::list() {
                if done.contains(&w.hwnd) {
                    continue;
                }
                let Some(role) = role_of_win(&w, &track) else { continue };
                if done.insert(w.hwnd) {
                    log::info!("Ventana {role:?} del grupo {group}: «{}»", w.title);
                    record(&group, role, w.hwnd, false);
                    place_in(&app, w.hwnd, zone(&zones, role));
                    refresh(&app);
                }
            }
            thread::sleep(Duration::from_millis(600));
        }
    });
}

/// Las ventanas abiertas ahora, para reconocer después cuál es nueva.
pub fn snapshot() -> HashSet<isize> {
    win::list().into_iter().map(|w| w.hwnd).collect()
}

/// Después de abrir una dirección: la ventana nueva de `exe` (el navegador predeterminado) que no estaba en
/// `before`. Si el navegador no se conoce, o la abrió como pestaña, la del navegador que quedó adelante.
pub fn after_browser(app: AppHandle, group: String, zones: Option<Zones>, before: HashSet<isize>, exe: Option<String>) {
    thread::spawn(move || {
        let is_browser = |w: &win::Win| {
            let we = w.exe();
            exe.as_deref().map_or(BROWSERS.contains(&we.as_str()), |e| we == e)
        };
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut found = None;
        while found.is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(400));
            found = win::list().into_iter().find(|w| !before.contains(&w.hwnd) && is_browser(w)).map(|w| w.hwnd);
        }
        let found = found.or_else(|| {
            let list = win::list();
            let front = win::foreground();
            list.iter().find(|w| w.hwnd == front && is_browser(w)).or_else(|| list.iter().find(|w| is_browser(w))).map(|w| w.hwnd)
        });
        if let Some(hwnd) = found {
            log::info!("Ventana del navegador del grupo {group}");
            record(&group, Role::Browser, hwnd, before.contains(&hwnd));
            place_in(&app, hwnd, zone(&zones, Role::Browser));
            refresh(&app);
        }
    });
}

/// Avisa a las ventanas de CodeHub qué grupos tienen ventanas abiertas, si cambió.
fn refresh(app: &AppHandle) {
    let mut now: Vec<String> = {
        let Ok(map) = TRACKED.lock() else { return };
        map.keys().cloned().collect()
    };
    now.retain(|g| !alive(g).is_empty());
    now.sort();
    if let Ok(mut prev) = ACTIVE.lock() {
        if *prev != now {
            *prev = now.clone();
            let _ = app.emit("codehub-active", now);
        }
    }
}

/// Avisa qué grupo tiene la ventana de adelante. Mientras se usa CodeHub (el dock), queda el último.
fn refresh_front(app: &AppHandle) {
    let fg = win::foreground();
    if fg == 0 || win::pid(fg) == std::process::id() {
        return;
    }
    let now = TRACKED.lock().ok().and_then(|map| {
        map.iter().find(|(_, list)| list.iter().any(|e| e.hwnd == fg)).map(|(g, _)| g.clone())
    });
    if now.is_some() {
        if let Ok(mut last) = LAST.lock() {
            last.clone_from(&now);
        }
    }
    let program = if now.is_none() { Some(app_name(&win::exe(fg))) } else { None };
    set_front(app, now, program);
}

fn set_front(app: &AppHandle, group: Option<String>, program: Option<String>) {
    if let Ok(mut prev) = FRONT.lock() {
        if *prev != group {
            prev.clone_from(&group);
            let _ = app.emit("codehub-front", group);
        }
    }
    if let Ok(mut prev) = FRONT_APP.lock() {
        if *prev != program {
            prev.clone_from(&program);
            let _ = app.emit("codehub-front-app", program);
        }
    }
}

/// Nombre para mostrar de un ejecutable: los más comunes con el suyo, el resto con mayúscula y sin «.exe».
fn app_name(exe: &str) -> String {
    match exe {
        "" | "explorer.exe" | "applicationframehost.exe" | "searchhost.exe" | "startmenuexperiencehost.exe" => "Windows".into(),
        "msedge.exe" => "Edge".into(),
        "code.exe" => "VS Code".into(),
        "windowsterminal.exe" => "Terminal".into(),
        "winword.exe" => "Word".into(),
        "vlc.exe" => "VLC".into(),
        _ => {
            let stem = exe.trim_end_matches(".exe");
            let mut chars = stem.chars();
            chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
        }
    }
}

#[tauri::command]
pub fn front_app() -> Option<String> {
    FRONT_APP.lock().ok().and_then(|f| f.clone())
}

/// «Ocio»: minimiza las ventanas de todos los grupos para dejar a la vista lo demás. No cierra nada: traer un grupo al
/// frente las restaura. Un navegador que ya estaba abierto de antes no se toca.
#[tauri::command]
pub fn go_leisure(app: AppHandle) {
    let groups: Vec<String> = TRACKED.lock().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    let list: Vec<Entry> = groups.iter().flat_map(|g| alive(g)).filter(|e| !e.shared).collect();
    log::info!("Ocio: se minimizan {} ventanas", list.len());
    for e in &list {
        win::minimize(e.hwnd);
    }
    set_front(&app, None, None);
}

/// Sigue qué grupo está al frente y, cada tanto, si se cerraron ventanas (para apagar el indicador de activo).
pub fn watch(app: AppHandle) {
    thread::spawn(move || {
        for tick in 0u64.. {
            thread::sleep(Duration::from_millis(400));
            refresh_front(&app);
            if tick % 5 == 0 {
                refresh(&app);
            }
        }
    });
}

#[tauri::command]
pub fn front_group() -> Option<String> {
    FRONT.lock().ok().and_then(|f| f.clone())
}

#[derive(Deserialize)]
pub struct GroupTrack {
    id: String,
    track: Track,
}

/// Reconoce ventanas que ya estaban abiertas (por ejemplo, al iniciar CodeHub con VS Code abierto). Recorre todas
/// las ventanas del sistema: corre fuera del hilo principal para no trabar la interfaz.
#[tauri::command]
pub async fn track_windows(app: AppHandle, groups: Vec<GroupTrack>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        for w in win::list() {
            for g in &groups {
                if let Some(role) = role_of_win(&w, &g.track) {
                    record(&g.id, role, w.hwnd, false);
                }
            }
        }
        refresh(&app);
        active_groups()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub fn active_groups() -> Vec<String> {
    ACTIVE.lock().map(|a| a.clone()).unwrap_or_default()
}

/// Trae al frente las ventanas del grupo (y las vuelve a acomodar si hay disposición). VS Code queda con el foco.
/// Devuelve false si el grupo no tiene ventanas abiertas.
#[tauri::command]
pub fn focus_group(app: AppHandle, group: String, zones: Option<Zones>) -> bool {
    set_last(&group);
    let mut list = alive(&group);
    if list.is_empty() {
        log::info!("Traer al frente {group}: no tiene ventanas abiertas");
        refresh(&app);
        return false;
    }
    log::info!(
        "Traer al frente {group}: {}",
        list.iter().map(|e| format!("{:?}{}", e.role, if e.zone.is_some() { " (con zona)" } else { "" })).collect::<Vec<_>>().join(", ")
    );
    // Primero el editor, que recibe el foco; después el resto encima, para que no lo tape un VS Code maximizado.
    list.sort_by_key(|e| e.role != Role::Editor);
    for (i, e) in list.iter().enumerate() {
        win::restore(e.hwnd);
        place_in(&app, e.hwnd, e.zone.or(zone(&zones, e.role)));
        if i == 0 {
            win::focus(e.hwnd);
        } else {
            win::raise(e.hwnd);
        }
    }
    true
}

/// Cierra las ventanas del grupo (como apretar la X: si algo no está guardado, cada programa pregunta). Devuelve
/// cuántas se pidió cerrar.
#[tauri::command]
pub fn close_group(app: AppHandle, group: String) -> usize {
    let (shared, list): (Vec<Entry>, Vec<Entry>) = alive(&group).into_iter().partition(|e| e.shared);
    log::info!("Cerrar {group}: {} ventanas ({} compartidas quedan abiertas)", list.len(), shared.len());
    for e in &list {
        win::close(e.hwnd);
    }
    // Las compartidas dejan de ser del grupo. Las demás siguen hasta que se cierren de verdad: si un programa pregunta
    // por algo sin guardar y se cancela, el grupo sigue abierto.
    if let Ok(mut map) = TRACKED.lock() {
        if let Some(entries) = map.get_mut(&group) {
            entries.retain(|e| !e.shared);
        }
    }
    refresh(&app);
    let count = list.len();
    thread::spawn(move || {
        for _ in 0..20 {
            thread::sleep(Duration::from_millis(200));
            refresh(&app);
        }
    });
    count
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, LPARAM, RECT},
        Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
        System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::{
            EnumWindows, GetForegroundWindow, GetWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
            IsIconic, IsWindow, IsWindowVisible, IsZoomed, PostMessageW, SetForegroundWindow, SetWindowPos, ShowWindow, GW_OWNER,
            HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_MINIMIZE, SW_RESTORE,
            WM_CLOSE,
        },
    };

    pub struct Win {
        pub hwnd: isize,
        pub title: String,
    }

    impl Win {
        /// Nombre del ejecutable en minúsculas, por ejemplo «code.exe». Abre el proceso: se pide solo si hace falta.
        pub fn exe(&self) -> String {
            exe_of(h(self.hwnd))
        }
    }

    fn h(hwnd: isize) -> HWND {
        hwnd as HWND
    }

    fn exe_of(hwnd: HWND) -> String {
        let mut pid = 0u32;
        // SAFETY: llamadas Win32 con punteros a variables locales; el handle se cierra al terminar.
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) != 0;
            CloseHandle(process);
            if !ok {
                return String::new();
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit('\\').next().unwrap_or_default().to_ascii_lowercase()
        }
    }

    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
        // SAFETY: `data` es el puntero al Vec que pasa `list`, vivo durante EnumWindows.
        let out = unsafe { &mut *(data as *mut Vec<isize>) };
        out.push(hwnd as isize);
        1
    }

    /// Ventanas de primer nivel visibles y con título, en orden de adelante hacia atrás.
    pub fn list() -> Vec<Win> {
        let mut handles: Vec<isize> = Vec::new();
        // SAFETY: `collect` solo agrega al Vec, que vive hasta que EnumWindows vuelve.
        unsafe { EnumWindows(Some(collect), &mut handles as *mut Vec<isize> as LPARAM) };
        handles
            .into_iter()
            .filter_map(|hwnd| {
                let w = h(hwnd);
                // SAFETY: consultas de solo lectura sobre una ventana recién enumerada.
                unsafe {
                    if IsWindowVisible(w) == 0 || !GetWindow(w, GW_OWNER).is_null() {
                        return None;
                    }
                    // Las «encubiertas» (otro escritorio virtual, apps suspendidas) no se ven.
                    let mut cloaked = 0u32;
                    DwmGetWindowAttribute(w, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, 4);
                    if cloaked != 0 {
                        return None;
                    }
                    let mut buf = [0u16; 512];
                    let n = GetWindowTextW(w, buf.as_mut_ptr(), buf.len() as i32);
                    if n <= 0 {
                        return None;
                    }
                    Some(Win { hwnd, title: String::from_utf16_lossy(&buf[..n as usize]) })
                }
            })
            .collect()
    }

    pub fn foreground() -> isize {
        // SAFETY: sin argumentos.
        unsafe { GetForegroundWindow() as isize }
    }

    pub fn pid(hwnd: isize) -> u32 {
        let mut pid = 0u32;
        // SAFETY: puntero a una variable local.
        unsafe { GetWindowThreadProcessId(h(hwnd), &mut pid) };
        pid
    }

    pub fn alive(hwnd: isize) -> bool {
        // SAFETY: IsWindow acepta cualquier valor.
        unsafe { IsWindow(h(hwnd)) != 0 && IsWindowVisible(h(hwnd)) != 0 }
    }

    /// El ejecutable de una ventana, en minúsculas.
    pub fn exe(hwnd: isize) -> String {
        exe_of(h(hwnd))
    }

    pub fn minimize(hwnd: isize) {
        // SAFETY: operación sobre una ventana viva.
        unsafe { ShowWindow(h(hwnd), SW_MINIMIZE) };
    }

    pub fn restore(hwnd: isize) {
        // SAFETY: operaciones sobre una ventana viva.
        unsafe {
            if IsIconic(h(hwnd)) != 0 {
                ShowWindow(h(hwnd), SW_RESTORE);
            }
        }
    }

    /// Mueve la ventana al rectángulo, descontando el borde invisible que Windows 10/11 deja alrededor.
    pub fn place(hwnd: isize, (x, y, w, hgt): (i32, i32, i32, i32)) {
        let win = h(hwnd);
        let flags = SWP_NOZORDER | SWP_NOACTIVATE;
        // SAFETY: operaciones sobre una ventana viva, con punteros a variables locales.
        unsafe {
            if IsZoomed(win) != 0 || IsIconic(win) != 0 {
                ShowWindow(win, SW_RESTORE);
            }
            SetWindowPos(win, std::ptr::null_mut(), x, y, w, hgt, flags);
            let mut outer = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            let mut frame = outer;
            if GetWindowRect(win, &mut outer) == 0
                || DwmGetWindowAttribute(
                    win,
                    DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                    &mut frame as *mut RECT as *mut _,
                    std::mem::size_of::<RECT>() as u32,
                ) != 0
            {
                return;
            }
            let (l, t) = (frame.left - outer.left, frame.top - outer.top);
            let (r, b) = (outer.right - frame.right, outer.bottom - frame.bottom);
            if l != 0 || t != 0 || r != 0 || b != 0 {
                SetWindowPos(win, std::ptr::null_mut(), x - l, y - t, w + l + r, hgt + t + b, flags);
            }
        }
    }

    /// La pone adelante sin darle el foco (Windows no deja pasar el foco a varias ventanas seguidas).
    pub fn raise(hwnd: isize) {
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        // SAFETY: operaciones sobre una ventana viva.
        unsafe {
            SetWindowPos(h(hwnd), HWND_TOPMOST, 0, 0, 0, 0, flags);
            SetWindowPos(h(hwnd), HWND_NOTOPMOST, 0, 0, 0, 0, flags);
        }
    }

    pub fn focus(hwnd: isize) {
        raise(hwnd);
        // SAFETY: operación sobre una ventana viva.
        unsafe { SetForegroundWindow(h(hwnd)) };
    }

    pub fn close(hwnd: isize) {
        // SAFETY: un mensaje a una ventana; si ya no existe, falla sin más.
        unsafe { PostMessageW(h(hwnd), WM_CLOSE, 0, 0) };
    }
}

#[cfg(not(windows))]
mod win {
    pub struct Win {
        pub hwnd: isize,
        pub title: String,
    }
    impl Win {
        pub fn exe(&self) -> String {
            String::new()
        }
    }
    pub fn list() -> Vec<Win> {
        Vec::new()
    }
    pub fn foreground() -> isize {
        0
    }
    pub fn pid(_: isize) -> u32 {
        0
    }
    pub fn alive(_: isize) -> bool {
        false
    }
    pub fn exe(_: isize) -> String {
        String::new()
    }
    pub fn minimize(_: isize) {}
    pub fn restore(_: isize) {}
    pub fn place(_: isize, _: (i32, i32, i32, i32)) {}
    pub fn raise(_: isize) {}
    pub fn focus(_: isize) {}
    pub fn close(_: isize) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(editors: &[&str], terminals: &[&str]) -> Track {
        Track {
            editors: editors.iter().map(|s| s.to_string()).collect(),
            terminals: terminals.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn names_programs() {
        assert_eq!(app_name("spotify.exe"), "Spotify");
        assert_eq!(app_name("msedge.exe"), "Edge");
        assert_eq!(app_name(""), "Windows");
    }

    #[test]
    fn recognizes_vscode_and_terminal_titles() {
        let t = track(&["api", "Tienda (Workspace)"], &["Tienda · api"]);
        assert!(role_of("code.exe", "main.rs - api - Visual Studio Code", &t) == Some(Role::Editor));
        assert!(role_of("code.exe", "● App.tsx - Tienda (Workspace) - Visual Studio Code", &t) == Some(Role::Editor));
        assert!(role_of("windowsterminal.exe", "Tienda · api", &t) == Some(Role::Terminal));
        // Otra carpeta que contiene el nombre, u otro programa con el mismo título, no cuentan.
        assert!(role_of("code.exe", "main.rs - api-docs - Visual Studio Code", &t).is_none());
        assert!(role_of("chrome.exe", "api - Google Chrome", &t).is_none());
    }
}
