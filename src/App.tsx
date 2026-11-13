import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { STORE_CHANGED, findIcon, gitInfo, loadStore, pickFolders, saveStore } from "./api";
import AddFolderDialog, { type Target } from "./AddFolderDialog";
import { ackClaude, claudeHooks, sessionsOf, topState, useClaudeSessions } from "./claude";
import ClaudeConnect from "./ClaudeConnect";
import DataDialog from "./DataDialog";
import DockDialog from "./DockDialog";
import { addFolders } from "./groups";
import { useUpdate } from "./update";
import { LayoutDialog } from "./LayoutEditor";
import { DEFAULT_LAYOUT } from "./layout";
import GroupConfig from "./GroupConfig";
import GroupSection, { type View } from "./GroupSection";
import { IconAlert, IconBriefcase, IconDock, IconDownload, IconFolder, IconFolderPlus, IconHome, IconGrid, IconLayers, IconList, IconPlus, IconLayout, IconPin, IconSearch, IconSparkles, IconX } from "./icons";
import ProjectDetail, { type Tab } from "./ProjectDetail";
import Tabs from "./Tabs";
import { launch, launchGroup, rememberMode, savedMode, setMode, startedHidden, type Mode } from "./launch";
import { navigate } from "./motion";
import { folderSummary, groupSummary } from "./status";
import { IconButton, initials } from "./ui";
import {
  CATEGORY_LABEL,
  getAutomation,
  type ActionCfg,
  type Automation,
  type Category,
  type Folder,
  type GitInfo,
  type Group,
  type Store,
  type WindowLayout,
} from "./types";

type Filter = "todos" | "pendientes";

type Route =
  | { kind: "groups" }
  | { kind: "group"; groupId: string }
  | { kind: "project"; groupId: string; folderId: string; tab?: Tab; task?: string };

interface Pending {
  paths: string[];
  defaultGroupId?: string;
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "todos", label: "Todos" },
  { id: "pendientes", label: "Con pendientes" },
];

/** Qué grupos muestra la lista: todos o los de una categoría. */
type Section = "all" | Category;

const SECTIONS: { id: Section; label: string; icon: typeof IconLayers }[] = [
  { id: "all", label: "Todos los grupos", icon: IconLayers },
  { id: "work", label: CATEGORY_LABEL.work, icon: IconBriefcase },
  { id: "personal", label: CATEGORY_LABEL.personal, icon: IconHome },
];

const SECTION_KEY = "codehub.section";
const VIEW_KEY = "codehub.view";
const EXPANDED_KEY = "codehub.expanded";

function readPref<T>(key: string, fallback: T, parse: (raw: string) => T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : parse(raw);
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento local, la preferencia dura solo esta sesión.
  }
}

function groupBranch(group: Group, infos: Record<string, GitInfo>): string {
  if (group.folders.length === 0) return "";
  const repos = group.folders.filter((f) => infos[f.path]?.isRepo);
  if (repos.length === 0) return "sin git";
  const main = repos.find((f) => (infos[f.path]?.changes ?? 0) > 0) ?? repos[0]!;
  const extra = group.folders.length - 1;
  return infos[main.path]!.branch + (extra > 0 ? `  +${extra}` : "");
}

export default function App() {
  const [store, setStore] = useState<Store>({ groups: [] });
  const [loaded, setLoaded] = useState(false);
  const [infos, setInfos] = useState<Record<string, GitInfo>>({});
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  const [filter, setFilter] = useState<Filter>("todos");
  const [section, setSection] = useState<Section>(() =>
    readPref<Section>(SECTION_KEY, "all", (r) => (r === "work" || r === "personal" ? r : "all")),
  );
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(() => readPref<View>(VIEW_KEY, "list", (r) => (r === "cards" ? "cards" : "list")));
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(readPref<string[]>(EXPANDED_KEY, [], (r) => JSON.parse(r) as string[])),
  );
  const [route, setRoute] = useState<Route>({ kind: "groups" });
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claudeSessions = useClaudeSessions();
  const [claudeConnected, setClaudeConnected] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [editingData, setEditingData] = useState(false);
  const [editingDock, setEditingDock] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const update = useUpdate();
  /** Si el modo trabajo (el dock) está activo; puede estarlo con la app abierta al lado. */
  const [mode, setModeState] = useState<Mode>(savedMode);
  const changeMode = (next: Mode) => {
    setModeState(next);
    setMode(next).catch((e) => setError(String(e)));
  };
  const main = useRef<HTMLElement>(null);
  const listScroll = useRef(0);
  /** Último proyecto abierto: su ícono y nombre se transforman entre la lista y el detalle. */
  const [morphId, setMorphId] = useState<string | null>(null);

  const infosRef = useRef(infos);
  infosRef.current = infos;
  const lastScan = useRef(0);

  /**
   * Estado de git de los proyectos. Con `onlyNew`, solo de las carpetas que todavía no se conocen: guardar una tarea
   * o una nota no cambia git, y consultar todo lanzaba un proceso por proyecto en cada edición.
   */
  const refresh = useCallback(async (s: Store, onlyNew = false) => {
    const paths = s.groups.flatMap((g) => g.folders.map((f) => f.path)).filter((p) => !onlyNew || !(p in infosRef.current));
    if (paths.length === 0) return;
    if (!onlyNew) lastScan.current = Date.now();
    const entries = await Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const));
    setInfos((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
  }, []);

  useEffect(() => {
    // Al iniciar con Windows, la app completa espera en la bandeja; el modo trabajo sí aparece.
    const mode = savedMode();
    startedHidden()
      .catch(() => false)
      .then((hidden) => (hidden && mode === "full" ? undefined : setMode(mode)))
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    claudeHooks().then((s) => setClaudeConnected(s.installed), () => setClaudeConnected(false));
  }, []);

  // El ícono de la bandeja cambia de modo desde Rust; acá solo se recuerda.
  useEffect(() => {
    const un = listen<Mode>("codehub-mode", (e) => {
      rememberMode(e.payload);
      setModeState(e.payload);
    });
    return () => {
      un.then((off) => off());
    };
  }, []);

  // El dock pide mostrar la configuración de un grupo al volver a la app.
  useEffect(() => {
    const un = listen<string>("codehub-configure", (e) => showGroupConfigRef.current(e.payload));
    // El dock pide mostrar las tareas de un proyecto (y abrir una).
    const unTasks = listen<{ groupId: string; folderId: string; taskId?: string; tab?: Tab }>("codehub-open-tasks", (e) =>
      showProjectRef.current(e.payload.groupId, e.payload.folderId, e.payload.tab ?? "tasks", e.payload.taskId),
    );
    // El dock guardó algo (por ejemplo, agregó proyectos): se recarga.
    const unAdd = listen<string>(STORE_CHANGED, (e) => e.payload !== "main" && reloadRef.current());
    return () => {
      un.then((off) => off());
      unAdd.then((off) => off());
      unTasks.then((off) => off());
    };
  }, []);

  const reload = useCallback(
    () =>
      loadStore().then((s) => {
        setStore(s);
        setLoaded(true);
        refresh(s, true);
      }),
    [refresh],
  );
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    // Al volver a la app se pone al día git (lo que cambió mientras tanto), pero no más de una vez cada 15 s.
    const onFocus = () => Date.now() - lastScan.current > 15_000 && refresh(store);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store, refresh]);

  // Avisos que llegan desde segundo plano (por ejemplo, un puerto que no se detectó).
  useEffect(() => {
    const un = listen<string>("codehub-notice", (e) => setError(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);

  // Busca el favicon de cada proyecto una sola vez.
  useEffect(() => {
    const missing = store.groups.flatMap((g) => g.folders.map((f) => f.path)).filter((p) => !(p in icons));
    if (missing.length === 0) return;
    Promise.all(missing.map(async (p) => [p, await findIcon(p).catch(() => null)] as const)).then((entries) =>
      setIcons((prev) => ({ ...prev, ...Object.fromEntries(entries) })),
    );
  }, [store.groups, icons]);

  const commit = (next: Store) => {
    setStore(next);
    saveStore(next);
    refresh(next, true);
  };

  const setExpandedSaved = (update: (prev: Set<string>) => Set<string>) =>
    setExpanded((prev) => {
      const next = update(prev);
      writePref(EXPANDED_KEY, JSON.stringify([...next]));
      return next;
    });

  const toggleGroup = (id: string) => {
    // Al desplegar un grupo se ve lo que Claude terminó en él.
    const g = store.groups.find((x) => x.id === id);
    if (g && !expanded.has(id)) ackClaude(sessionsOf(g, claudeSessions));
    setExpandedSaved((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const changeView = (v: View) => {
    setView(v);
    writePref(VIEW_KEY, v);
  };

  const showProject = (groupId: string, folderId: string, tab?: Tab, task?: string) => {
    listScroll.current = main.current?.scrollTop ?? 0;
    // Se marca antes de capturar la transición, para que solo ese proyecto se transforme.
    flushSync(() => setMorphId(folderId));
    navigate(() => setRoute({ kind: "project", groupId, folderId, tab, task }), "forward", () => main.current?.scrollTo(0, 0));
  };
  const showProjectRef = useRef(showProject);
  showProjectRef.current = showProject;

  const showGroupConfig = (groupId: string) => {
    listScroll.current = main.current?.scrollTop ?? 0;
    navigate(() => setRoute({ kind: "group", groupId }), "forward", () => main.current?.scrollTo(0, 0));
  };

  const showGroupConfigRef = useRef(showGroupConfig);
  showGroupConfigRef.current = showGroupConfig;

  const showGroups = () =>
    navigate(() => setRoute({ kind: "groups" }), "back", () => main.current?.scrollTo(0, listScroll.current));

  const startAdd = async (defaultGroupId?: string) => {
    const paths = await pickFolders();
    if (paths.length > 0) setPending({ paths, defaultGroupId });
  };

  const confirmAdd = (target: Target, paths: string[]) => {
    // Un grupo creado mientras se mira una categoría queda en esa categoría.
    const { store: next, touched } = addFolders(store, target, paths, section === "all" ? undefined : section);
    commit(next);
    // Se despliega el grupo para que se vean los proyectos recién agregados.
    setExpandedSaved((prev) => new Set([...prev, ...touched]));
    setPending(null);
  };

  // La automatización no cambia el estado de git, así que se guarda sin volver a consultarlo.
  const updateAutomation = (groupId: string, automation: Automation) => {
    const next = { ...store, groups: store.groups.map((g) => (g.id === groupId ? { ...g, automation } : g)) };
    setStore(next);
    saveStore(next);
  };

  const setGlobalLayout = (layout: WindowLayout) => {
    const next = { ...store, layout };
    setStore(next);
    saveStore(next);
  };

  const setGroupLayout = (groupId: string, layout: WindowLayout | undefined) => {
    const next = { ...store, groups: store.groups.map((g) => (g.id === groupId ? { ...g, layout } : g)) };
    setStore(next);
    saveStore(next);
  };

  const setCategory = (groupId: string, category: Category | undefined) => {
    const next = { ...store, groups: store.groups.map((g) => (g.id === groupId ? { ...g, category } : g)) };
    setStore(next);
    saveStore(next);
  };

  const changeSection = (s: Section) => {
    writePref(SECTION_KEY, s);
    if (route.kind === "groups") {
      setSection(s);
      return;
    }
    // Ruta y sección cambian juntas, para que la transición muestre directamente la lista filtrada.
    navigate(() => {
      setRoute({ kind: "groups" });
      setSection(s);
    }, "back", () => main.current?.scrollTo(0, 0));
  };

  // Igual que la automatización: las tareas y las notas no tocan git.
  const updateFolder = (groupId: string, folderId: string, patch: Partial<Folder>) => {
    const next = {
      ...store,
      groups: store.groups.map((g) =>
        g.id !== groupId ? g : { ...g, folders: g.folders.map((f) => (f.id === folderId ? { ...f, ...patch } : f)) },
      ),
    };
    setStore(next);
    saveStore(next);
  };

  /**
   * Abre solo un proyecto (sus acciones activas) o el grupo completo: las acciones activas de todos los proyectos,
   * más las del grupo y el chat de Claude Code.
   */
  const openGroup = async (group: Group, onlyFolderId?: string) => {
    if (!onlyFolderId) return setError(await launchGroup(group, store.layout));
    const own = getAutomation(group).actions.filter((x) => x.enabled && x.folderId === onlyFolderId);
    setError(await launch(group, own, store.layout));
  };

  const run = async (group: Group, actions: ActionCfg[]) => setError(await launch(group, actions, store.layout));

  const removeFolder = async (group: Group, folder: Folder) => {
    const ok = await ask(`Se quitará «${folder.name}» del grupo «${group.name}». La carpeta no se borra del disco.`, {
      title: "Quitar proyecto",
      kind: "warning",
      okLabel: "Quitar",
      cancelLabel: "Cancelar",
    });
    if (!ok) return;
    showGroups();
    commit({
      ...store,
      groups: store.groups.map((g) => {
        if (g.id !== group.id) return g;
        const a = getAutomation(g);
        const folders = g.folders.filter((f) => f.id !== folder.id);
        // Las acciones del grupo que corrían en esa carpeta pasan a la primera que quede.
        const groupActions = (a.groupActions ?? []).flatMap((x) =>
          x.folderId !== folder.id ? [x] : folders[0] ? [{ ...x, folderId: folders[0].id }] : [],
        );
        return {
          ...g,
          folders,
          automation: { ...a, actions: a.actions.filter((x) => x.folderId !== folder.id), groupActions },
        };
      }),
    });
  };

  const removeGroup = async (group: Group) => {
    const ok = await ask(`Se quitará el grupo «${group.name}» de CodeHub. Las carpetas no se borran del disco.`, {
      title: "Quitar grupo",
      kind: "warning",
      okLabel: "Quitar",
      cancelLabel: "Cancelar",
    });
    if (!ok) return;
    if (route.kind !== "groups") showGroups();
    commit({ ...store, groups: store.groups.filter((g) => g.id !== group.id) });
  };

  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      store.groups.filter((g) => {
        if (section !== "all" && g.category !== section) return false;
        if (q &&!g.name.toLowerCase().includes(q) && !g.folders.some((f) => f.name.toLowerCase().includes(q))) return false;
        if (filter === "pendientes") return ["warn", "info"].includes(groupSummary(g, infos).tone);
        return true;
      }),
    [store.groups, section, q, filter, infos],
  );

  const current =
    route.kind === "project"
      ? (() => {
          const group = store.groups.find((g) => g.id === route.groupId);
          const folder = group?.folders.find((f) => f.id === route.folderId);
          return group && folder ? { group, folder, tab: route.tab, task: route.task } : null;
        })()
      : null;
  const configGroup = route.kind === "group" ? store.groups.find((g) => g.id === route.groupId) : undefined;

  const groupTile = (g: Group) => {
    const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
    return <span className="tile">{icon ? <img src={icon} alt="" /> : initials(g.name)}</span>;
  };

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Secciones">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
              <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
            </svg>
          </span>
          CodeHub
        </div>
        {SECTIONS.map((s, i) => {
          const Icon = s.icon;
          const active = section === s.id;
          const count = s.id === "all" ? store.groups.length : store.groups.filter((g) => g.category === s.id).length;
          return (
            <Fragment key={s.id}>
              {i === 1 && <div className="nav-label">Categorías</div>}
              <button
                className={active ? "nav-item active" : "nav-item"}
                aria-current={active ? "page" : undefined}
                onClick={() => changeSection(s.id)}
              >
                <Icon size={16} />
                {s.label}
                <span className="nav-count">{count}</span>
              </button>
            </Fragment>
          );
        })}
        {update.info && (
          <div className="update-card" role="status">
            <span className="update-title">
              <IconDownload size={15} />
              Versión {update.info.version} disponible
            </span>
            {update.info.notes && <p className="update-notes">{update.info.notes}</p>}
            {update.error && <p className="update-error">{update.error}</p>}
            {update.installing ? (
              <div className="update-progress" aria-label="Descargando la actualización">
                <span style={{ width: `${Math.round((update.progress ?? 0.15) * 100)}%` }} className={update.progress === null ? "indeterminate" : undefined} />
              </div>
            ) : (
              <button className="btn-primary update-btn" onClick={update.install}>Actualizar y reiniciar</button>
            )}
          </div>
        )}
        <button className="nav-item layout-nav" onClick={() => setEditingLayout(true)}>
          <IconLayout size={16} />
          Ventanas
          {store.layout?.enabled && <span className="dot dot-ok nav-dot" title="Disposición activada" aria-label="Disposición activada" />}
        </button>
        <button className="nav-item claude-nav" onClick={() => setConnecting(true)}>
          <IconSparkles size={16} />
          Claude Code
          {claudeConnected !== null && (
            <span
              className={claudeConnected ? "dot dot-ok nav-dot" : "dot nav-dot"}
              title={claudeConnected ? "Avisos conectados" : "Sin conectar"}
              aria-label={claudeConnected ? "Avisos conectados" : "Sin conectar"}
            />
          )}
        </button>
        <button className="nav-item" onClick={() => setEditingData(true)}>
          <IconFolder size={16} />
          Tus datos
        </button>
        <button className="nav-item" onClick={() => setEditingDock(true)}>
          <IconPin size={16} />
          Barra de trabajo
        </button>
        <button
          className={mode === "work" ? "nav-item work-mode on" : "nav-item work-mode"}
          aria-pressed={mode === "work"}
          title={mode === "work" ? "Apagar el modo trabajo (oculta el dock)" : "Ocultar la app y dejar el dock en el borde"}
          onClick={() => changeMode(mode === "work" ? "full" : "work")}
        >
          <IconDock size={16} />
          Modo trabajo
          <span className="nav-switch" aria-hidden="true" />
        </button>
      </nav>

      <main className="main" ref={main}>
        {error && (
          <div className="notice" role="alert">
            <IconAlert size={16} />
            <span className="notice-text">{error}</span>
            <IconButton label="Cerrar aviso" tip={false} onClick={() => setError(null)}>
              <IconX size={15} />
            </IconButton>
          </div>
        )}

        {configGroup ? (
          <GroupConfig
            key={configGroup.id}
            group={configGroup}
            automation={getAutomation(configGroup)}
            summary={groupSummary(configGroup, infos)}
            tile={groupTile(configGroup)}
            onAutomation={(a) => updateAutomation(configGroup.id, a)}
            onCategory={(c) => setCategory(configGroup.id, c)}
            general={store.layout}
            onLayout={(l) => setGroupLayout(configGroup.id, l)}
            onEditGeneral={() => setEditingLayout(true)}
            onRunAction={(a) => run(configGroup, [a])}
            onOpen={() => openGroup(configGroup)}
            onBack={showGroups}
            onAddProject={() => startAdd(configGroup.id)}
            onRemove={() => removeGroup(configGroup)}
          />
        ) : current ? (
          <ProjectDetail
            // Con otra tarea elegida desde el dock se vuelve a montar, para abrirla.
            key={`${current.folder.id}:${current.tab ?? ""}:${current.task ?? ""}`}
            initialTab={current.tab}
            initialTask={current.task}
            group={current.group}
            folder={current.folder}
            info={infos[current.folder.path]}
            icon={icons[current.folder.path]}
            summary={folderSummary(infos[current.folder.path])}
            automation={getAutomation(current.group)}
            onAutomation={(a) => updateAutomation(current.group.id, a)}
            onTasks={(tasks) => updateFolder(current.group.id, current.folder.id, { tasks })}
            onFolder={(patch) => updateFolder(current.group.id, current.folder.id, patch)}
            onRunAction={(a) => run(current.group, [a])}
            onOpen={() => openGroup(current.group, current.folder.id)}
            onBack={showGroups}
            onRemove={() => removeFolder(current.group, current.folder)}
            onError={setError}
          />
        ) : (
          <>
            <div className="head">
              <h1>{section === "all" ? "Grupos" : CATEGORY_LABEL[section]}</h1>
              <div className="head-tools">
                <div className="search-box">
                  <IconSearch size={15} />
                  <label className="sr-only" htmlFor="buscar">Buscar grupo o proyecto</label>
                  <input id="buscar" className="search" type="text" placeholder="Buscar" value={query} onChange={(e) => setQuery(e.target.value)} />
                  {query && (
                    <IconButton label="Limpiar búsqueda" tip={false} className="search-clear" onClick={() => setQuery("")}>
                      <IconX size={13} />
                    </IconButton>
                  )}
                </div>
                <button className="btn-primary" onClick={() => startAdd()}>
                  <IconPlus size={15} />
                  Agregar proyecto
                </button>
              </div>
            </div>

            <Tabs items={FILTERS} value={filter} onChange={setFilter} label="Filtro">
              <div className="view-toggle" role="group" aria-label="Ver proyectos como">
                {(["list", "cards"] as const).map((v) => (
                  <button
                    key={v}
                    className={view === v ? "seg-btn active" : "seg-btn"}
                    aria-pressed={view === v}
                    aria-label={v === "list" ? "Lista" : "Tarjetas"}
                    data-tip={v === "list" ? "Lista" : "Tarjetas"}
                    onClick={() => changeView(v)}
                  >
                    {v === "list" ? <IconList /> : <IconGrid />}
                  </button>
                ))}
              </div>
            </Tabs>

            {loaded && store.groups.length === 0 ? (
              <div className="empty">
                <span className="empty-icon"><IconFolderPlus size={22} /></span>
                <h2>Todavía no hay proyectos</h2>
                <p>Agregá carpetas para agruparlas y abrirlas juntas con su editor, terminales y navegador.</p>
                <button className="btn-primary" onClick={() => startAdd()}>
                  <IconPlus size={15} />
                  Agregar proyecto
                </button>
              </div>
            ) : (
              <div className="list">
                {visible.map((g, i) => (
                  <GroupSection
                    key={g.id}
                    group={g}
                    index={i}
                    // Al buscar se despliegan todos los grupos que coinciden.
                    expanded={q !== "" || expanded.has(g.id)}
                    view={view}
                    infos={infos}
                    icons={icons}
                    summary={groupSummary(g, infos)}
                    claude={topState(sessionsOf(g, claudeSessions))}
                    branch={groupBranch(g, infos)}
                    summarize={folderSummary}
                    onToggle={() => toggleGroup(g.id)}
                    onOpen={(fid) => openGroup(g, fid)}
                    onView={(fid, tab) => showProject(g.id, fid, tab)}
                    onConfigure={() => showGroupConfig(g.id)}
                    onAddProject={() => startAdd(g.id)}
                    onRemove={() => removeGroup(g)}
                    morphId={morphId}
                    showCategory={section === "all"}
                  />
                ))}
                {loaded && visible.length === 0 && (
                  <p className="muted empty-inline">
                    {section !== "all" && !q && filter === "todos"
                      ? `Todavía no hay grupos en ${CATEGORY_LABEL[section]}. Elegí la categoría desde la configuración de un grupo.`
                      : "No hay grupos que coincidan."}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {pending && (
        <AddFolderDialog
          paths={pending.paths}
          groups={store.groups}
          defaultGroupId={pending.defaultGroupId}
          onConfirm={confirmAdd}
          onCancel={() => setPending(null)}
        />
      )}
      {editingLayout && (
        <LayoutDialog
          value={store.layout ?? DEFAULT_LAYOUT}
          onChange={setGlobalLayout}
          onClose={() => setEditingLayout(false)}
        />
      )}
      {editingData && <DataDialog onClose={() => setEditingData(false)} />}
      {editingDock && <DockDialog onClose={() => setEditingDock(false)} />}
      {connecting && (
        <ClaudeConnect onClose={() => setConnecting(false)} onChange={(s) => setClaudeConnected(s.installed)} />
      )}
    </div>
  );
}
