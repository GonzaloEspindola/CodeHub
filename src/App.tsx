import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { STORE_CHANGED, findIcon, gitInfo, loadStore, pickFolders, saveStore } from "./api";
import AddFolderDialog, { type Target } from "./AddFolderDialog";
import { ackClaude, ago, claudeHooks, CLAUDE_LABEL, inFolder, sessionsOf, topState, useClaudeSessions, type ClaudeSession } from "./claude";
import ClaudeConnect from "./ClaudeConnect";
import DataDialog from "./DataDialog";
import DockDialog from "./DockDialog";
import { addFolders } from "./groups";
import { useUpdate } from "./update";
import { LayoutDialog } from "./LayoutEditor";
import { DEFAULT_LAYOUT, focusGroup } from "./layout";
import GroupConfig from "./GroupConfig";
import GroupSection, { type View } from "./GroupSection";
import {
  IconAlert,
  IconArrowUp,
  IconArrowUpRight,
  IconBriefcase,
  IconChat,
  IconCheck,
  IconChevron,
  IconCompact,
  IconDock,
  IconDownload,
  IconFolder,
  IconFolderPlus,
  IconGrid,
  IconHome,
  IconLayers,
  IconLayout,
  IconList,
  IconMinus,
  IconPin,
  IconPlay,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconVolumeOff,
  IconVolumeOn,
  IconX,
} from "./icons";
import { Mascot, MiniMascot, mascotColor } from "./Mascot";
import ProjectDetail, { type Tab } from "./ProjectDetail";
import Tabs from "./Tabs";
import { launch, launchGroup, rememberMode, savedMode, setMode, startedHidden, type Mode } from "./launch";
import { navigate } from "./motion";
import { readNotify, saveNotify } from "./notify";
import { folderSummary, groupSummary, taskCount } from "./status";
import { GroupAvatar, IconButton } from "./ui";
import {
  CATEGORY_LABEL,
  getAutomation,
  newTask,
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
  | { kind: "home" }
  | { kind: "chat" }
  | { kind: "groups" }
  | { kind: "settings" }
  | { kind: "group"; groupId: string }
  | { kind: "project"; groupId: string; folderId: string; tab?: Tab; task?: string };

interface Pending {
  paths: string[];
  defaultGroupId?: string;
}

interface ChatEntry {
  id: string;
  user: string;
  reply: string;
  groupId?: string;
  folderId?: string;
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "todos", label: "Todos" },
  { id: "pendientes", label: "Con pendientes" },
];

type Section = "all" | Category;

const SECTIONS: { id: Section; label: string; icon: typeof IconLayers }[] = [
  { id: "all", label: "Todos", icon: IconLayers },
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

function folderLabel(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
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
  const [route, setRoute] = useState<Route>({ kind: "home" });
  const [compact, setCompact] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupPage, setGroupPage] = useState(0);
  const [dismissedAlert, setDismissedAlert] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(() => readNotify().sound);
  const [chatTargetId, setChatTargetId] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState("");
  const [chatEntries, setChatEntries] = useState<ChatEntry[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claudeSessions = useClaudeSessions();
  const [claudeConnected, setClaudeConnected] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [editingData, setEditingData] = useState(false);
  const [editingDock, setEditingDock] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const update = useUpdate();
  const [mode, setModeState] = useState<Mode>(savedMode);
  const changeMode = (next: Mode) => {
    setModeState(next);
    setMode(next).catch((e) => setError(String(e)));
  };
  const main = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const [morphId, setMorphId] = useState<string | null>(null);

  const infosRef = useRef(infos);
  infosRef.current = infos;
  const lastScan = useRef(0);

  const hasModal = !!(pending || editingLayout || editingData || editingDock || connecting);

  // Ajusta el tamaño de la ventana flotante según la vista actual.
  useEffect(() => {
    let w = 600;
    let h = 244;
    if (hasModal) {
      w = editingLayout ? 780 : 640;
      h = 580;
    } else if (compact) {
      w = 340;
      h = 84;
    } else if (route.kind === "home") {
      w = 600;
      h = 244;
    } else if (route.kind === "chat") {
      w = 600;
      h = 340;
    } else if (route.kind === "project" || route.kind === "group") {
      w = 840;
      h = 600;
    } else {
      w = 740;
      h = 540;
    }
    getCurrentWindow().setSize(new LogicalSize(w, h)).catch(() => {});
  }, [compact, route.kind, hasModal, editingLayout]);

  const refresh = useCallback(async (s: Store, onlyNew = false) => {
    const paths = s.groups.flatMap((g) => g.folders.map((f) => f.path)).filter((p) => !onlyNew || !(p in infosRef.current));
    if (paths.length === 0) return;
    if (!onlyNew) lastScan.current = Date.now();
    const entries = await Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const));
    setInfos((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
  }, []);

  useEffect(() => {
    const m = savedMode();
    startedHidden()
      .catch(() => false)
      .then((hidden) => (hidden && m === "full" ? undefined : setMode(m)))
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    claudeHooks().then((s) => setClaudeConnected(s.installed), () => setClaudeConnected(false));
  }, []);

  useEffect(() => {
    const un = listen<Mode>("codehub-mode", (e) => {
      rememberMode(e.payload);
      setModeState(e.payload);
    });
    return () => {
      un.then((off) => off());
    };
  }, []);

  useEffect(() => {
    const un = listen<string>("codehub-configure", (e) => showGroupConfigRef.current(e.payload));
    const unTasks = listen<{ groupId: string; folderId: string; taskId?: string; tab?: Tab }>("codehub-open-tasks", (e) =>
      showProjectRef.current(e.payload.groupId, e.payload.folderId, e.payload.tab ?? "tasks", e.payload.taskId),
    );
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
    const onFocus = () => Date.now() - lastScan.current > 15_000 && refresh(store);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store, refresh]);

  useEffect(() => {
    const un = listen<string>("codehub-notice", (e) => setError(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);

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

  const setExpandedSaved = (updateFn: (prev: Set<string>) => Set<string>) =>
    setExpanded((prev) => {
      const next = updateFn(prev);
      writePref(EXPANDED_KEY, JSON.stringify([...next]));
      return next;
    });

  const toggleGroup = (id: string) => {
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
    setCompact(false);
    listScroll.current = main.current?.scrollTop ?? 0;
    flushSync(() => setMorphId(folderId));
    navigate(() => setRoute({ kind: "project", groupId, folderId, tab, task }), "forward", () => main.current?.scrollTo(0, 0));
  };
  const showProjectRef = useRef(showProject);
  showProjectRef.current = showProject;

  const showGroupConfig = (groupId: string) => {
    setCompact(false);
    listScroll.current = main.current?.scrollTop ?? 0;
    navigate(() => setRoute({ kind: "group", groupId }), "forward", () => main.current?.scrollTo(0, 0));
  };
  const showGroupConfigRef = useRef(showGroupConfig);
  showGroupConfigRef.current = showGroupConfig;

  const showGroups = () => {
    setCompact(false);
    navigate(() => setRoute({ kind: "groups" }), "back", () => main.current?.scrollTo(0, listScroll.current));
  };

  const goTopRoute = (kind: "home" | "chat" | "settings") => {
    setCompact(false);
    setRoute({ kind });
  };

  const startAdd = async (defaultGroupId?: string) => {
    setCompact(false);
    const paths = await pickFolders();
    if (paths.length > 0) setPending({ paths, defaultGroupId });
  };

  const confirmAdd = (target: Target, paths: string[]) => {
    const { store: next, touched } = addFolders(store, target, paths, section === "all" ? undefined : section);
    commit(next);
    setExpandedSaved((prev) => new Set([...prev, ...touched]));
    if (touched[0]) setSelectedId(touched[0]);
    setPending(null);
  };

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
    setSection(s);
  };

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
    if (route.kind !== "groups" && route.kind !== "home") showGroups();
    commit({ ...store, groups: store.groups.filter((g) => g.id !== group.id) });
  };

  const toggleSound = () => {
    const prefs = readNotify();
    const next = { ...prefs, sound: !prefs.sound };
    saveNotify(next);
    setSoundOn(next.sound);
  };

  const dragWindow = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, textarea, select, a")) return;
    getCurrentWindow().startDragging().catch(() => {});
  };

  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      store.groups.filter((g) => {
        if (section !== "all" && g.category !== section) return false;
        if (q && !g.name.toLowerCase().includes(q) && !g.folders.some((f) => f.name.toLowerCase().includes(q))) return false;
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

  const groupTile = (g: Group, idx?: number) => {
    const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
    return (
      <span className="tile">
        <GroupAvatar group={g} icon={icon} index={idx} size={26} />
      </span>
    );
  };

  // Estado global de Claude Code
  const globalClaude = topState(claudeSessions);
  const latestAttentionSession = useMemo(() => {
    const candidates = claudeSessions.filter((s) => s.state === "waiting" || s.state === "done");
    candidates.sort((a, b) => (a.state === "waiting" ? 0 : 1) - (b.state === "waiting" ? 0 : 1) || b.at - a.at);
    return candidates[0] ?? null;
  }, [claudeSessions]);

  const alertKey = latestAttentionSession ? `${latestAttentionSession.id}:${latestAttentionSession.state}:${latestAttentionSession.at}` : null;
  const showAlertHero = route.kind === "home" && !!latestAttentionSession && alertKey !== dismissedAlert;

  // Grupo activo en la tarjeta principal de Inicio
  const activeGroup = useMemo(() => {
    if (selectedId) {
      const found = store.groups.find((g) => g.id === selectedId);
      if (found) return found;
    }
    const claudeGroup = store.groups.find((g) => topState(sessionsOf(g, claudeSessions)) !== null);
    return claudeGroup ?? store.groups[0] ?? null;
  }, [store.groups, selectedId, claudeSessions]);

  const activeGroupClaude = activeGroup ? topState(sessionsOf(activeGroup, claudeSessions)) : null;
  const activeGroupSummary = activeGroup ? groupSummary(activeGroup, infos) : null;
  const activeGroupTasks = activeGroup ? taskCount(activeGroup.folders) : { todo: 0, doing: 0 };

  const totalPages = Math.max(1, Math.ceil(store.groups.length / 4));
  const safePage = Math.min(groupPage, totalPages - 1);
  const pagedGroups = store.groups.slice(safePage * 4, safePage * 4 + 4);

  const chatGroup = store.groups.find((g) => g.id === chatTargetId) ?? activeGroup ?? store.groups[0] ?? null;

  const submitChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text) return;
    setChatDraft("");
    const targetGroup = chatGroup;
    const targetFolder = targetGroup?.folders[0];

    if (!targetGroup || !targetFolder) {
      setChatEntries((prev) => [...prev, { id: crypto.randomUUID(), user: text, reply: "Agregá un proyecto primero para anotar tareas o abrir sesiones." }]);
      return;
    }

    if (text.toLowerCase().startsWith("/abrir")) {
      setChatEntries((prev) => [
        ...prev,
        { id: crypto.randomUUID(), user: text, reply: `Abriendo el espacio de trabajo de «${targetGroup.name}»…`, groupId: targetGroup.id },
      ]);
      await openGroup(targetGroup);
      return;
    }

    updateFolder(targetGroup.id, targetFolder.id, { tasks: [...(targetFolder.tasks ?? []), newTask(text)] });
    setChatEntries((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        user: text,
        reply: `Tarea agregada en ${targetFolder.name} (${targetGroup.name}).`,
        groupId: targetGroup.id,
        folderId: targetFolder.id,
      },
    ]);
  };

  const handleAlertPrimary = async (s: ClaudeSession) => {
    const group = store.groups.find((g) => g.folders.some((f) => inFolder(s, f)));
    if (s.state === "done") ackClaude([s]);
    if (alertKey) setDismissedAlert(alertKey);
    if (group) {
      const brought = await focusGroup(group, store.layout).catch(() => false);
      if (!brought) await openGroup(group);
    }
  };

  const handleAlertOk = (s: ClaudeSession) => {
    if (s.state === "done") ackClaude([s]);
    if (alertKey) setDismissedAlert(alertKey);
  };

  // ---------- MODO COMPACTO (Imagen 4) ----------
  if (compact && !hasModal) {
    const compactStatus =
      globalClaude === "waiting"
        ? "Claude espera"
        : globalClaude === "done"
          ? "Claude terminó"
          : globalClaude === "working"
            ? "Claude trabajando"
            : store.groups.length === 0
              ? "Sin proyectos"
              : `${store.groups.length} ${store.groups.length === 1 ? "grupo" : "grupos"}`;

    return (
      <div className="island-viewport">
        <div className="island compact" onMouseDown={dragWindow}>
          <button
            type="button"
            className="compact-left"
            title="Expandir CodeHub"
            onClick={() => {
              setCompact(false);
              setRoute({ kind: "home" });
            }}
          >
            <Mascot size={46} mood={globalClaude ?? "normal"} badge={globalClaude} />
            <span className="compact-meta">
              <span className="compact-title">CodeHub</span>
              <span className="compact-sub">{compactStatus}</span>
            </span>
          </button>

          <div className="compact-grid" aria-label="Accesos rápidos de grupos">
            {store.groups.slice(0, 4).map((g, idx) => (
              <button
                key={g.id}
                type="button"
                className="compact-mini-btn"
                title={`${g.name}: clic para ver`}
                onClick={() => {
                  setSelectedId(g.id);
                  setCompact(false);
                  setRoute({ kind: "home" });
                }}
              >
                <MiniMascot color={mascotColor(g.id, idx)} size={22} />
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const stageClass = [
    "island-stage",
    route.kind === "home" && !showAlertHero && store.groups.length > 0 && "split",
    showAlertHero && (latestAttentionSession?.state === "waiting" ? "glow-waiting" : "glow-done"),
    route.kind === "chat" && "glow-chat",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="island-viewport">
      <div className="island">
        {/* Barra superior flotante (Imágenes 1, 2, 3, 5) */}
        <header className="island-bar" onMouseDown={dragWindow}>
          <div className="island-bar-group">
            <button
              type="button"
              className={route.kind === "home" || route.kind === "groups" || route.kind === "group" || route.kind === "project" ? "island-nav-btn active icon-only" : "island-nav-btn icon-only"}
              aria-label="Inicio"
              title="Inicio"
              onClick={() => goTopRoute("home")}
            >
              <IconHome size={15} />
            </button>
            <button
              type="button"
              className={route.kind === "chat" ? "island-nav-btn active icon-only" : "island-nav-btn icon-only"}
              aria-label="Actividad y notas rápidas"
              title="Actividad y notas rápidas"
              onClick={() => goTopRoute("chat")}
            >
              <IconChat size={15} />
              {globalClaude && <span className={`island-nav-badge ${globalClaude}`} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="island-nav-btn icon-only"
              aria-label="Agregar proyecto"
              title="Agregar proyecto"
              onClick={() => startAdd()}
            >
              <IconPlus size={16} />
            </button>
          </div>

          <div className="island-bar-group">
            <button
              type="button"
              className="island-nav-btn icon-only"
              aria-label="Vista compacta"
              title="Vista compacta"
              onClick={() => setCompact(true)}
            >
              <IconCompact size={15} />
            </button>
            <button
              type="button"
              className={[
                "island-nav-btn icon-only",
                route.kind === "settings" && "active",
                update.info && "update-dot",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-label="Ajustes"
              title="Ajustes"
              onClick={() => goTopRoute("settings")}
            >
              <IconSettings size={15} />
            </button>
            <button
              type="button"
              className={soundOn ? "island-nav-btn icon-only" : "island-nav-btn icon-only muted"}
              aria-label={soundOn ? "Silenciar avisos" : "Activar sonido de avisos"}
              title={soundOn ? "Sonido activado" : "Sonido silenciado"}
              onClick={toggleSound}
            >
              {soundOn ? <IconVolumeOn size={15} /> : <IconVolumeOff size={15} />}
            </button>
            <button
              type="button"
              className="island-nav-btn icon-only"
              aria-label="Ocultar en la bandeja"
              title="Ocultar en la bandeja"
              onClick={() => getCurrentWindow().hide().catch(() => {})}
            >
              <IconMinus size={15} />
            </button>
          </div>
        </header>

        <div className={stageClass}>
          {error && (
            <div className="notice" role="alert" style={{ margin: "10px 12px 0" }}>
              <IconAlert size={15} />
              <span className="notice-text">{error}</span>
              <IconButton label="Cerrar aviso" tip={false} onClick={() => setError(null)}>
                <IconX size={14} />
              </IconButton>
            </div>
          )}

          {/* ---------- INICIO ---------- */}
          {route.kind === "home" ? (
            showAlertHero && latestAttentionSession ? (
              (() => {
                const s = latestAttentionSession;
                const g = store.groups.find((x) => x.folders.some((f) => inFolder(s, f)));
                const f = g?.folders.find((x) => inFolder(s, x));
                const name = f?.name ?? g?.name ?? folderLabel(s.cwd);
                const isWait = s.state === "waiting";
                return (
                  <div className="alert-hero">
                    <Mascot size={66} mood={isWait ? "waiting" : "done"} />
                    <div className="alert-hero-body">
                      <div className="alert-status-line">
                        <span className={isWait ? "dot dot-warn" : "dot dot-ok"} aria-hidden="true" />
                        <span className="alert-project">{name}</span>
                        <span className="muted">{isWait ? "Claude necesita tu permiso" : "Claude Code terminó"}</span>
                      </div>
                      <div className="alert-cmd">
                        {isWait ? "Esperando confirmación" : "Ejecutó"} · {f?.path ? folderLabel(f.path) : folderLabel(s.cwd)}
                      </div>
                      <div className="alert-cta-row">
                        <button type="button" className="btn-primary" onClick={() => handleAlertPrimary(s)}>
                          Abrir proyecto
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => handleAlertOk(s)}>
                          OK
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : loaded && store.groups.length === 0 ? (
              <div className="welcome-hero">
                <button type="button" className="welcome-hero-btn" onClick={() => startAdd()}>
                  <Mascot size={76} mood="waving" glow />
                  <span className="welcome-hint">Todavía no hay proyectos · Tocá para agregar</span>
                </button>
              </div>
            ) : (
              <div className="home-split">
                {/* Tarjeta izquierda (Imagen 3) */}
                <section className={["island-card hero-card", activeGroupClaude && `state-${activeGroupClaude}`].filter(Boolean).join(" ")}>
                  <Mascot size={56} mood={activeGroupClaude ?? "normal"} />
                  {activeGroup && (
                    <div className="hero-info">
                      <div className="hero-head">
                        <span
                          className={
                            activeGroupSummary?.tone === "warn"
                              ? "dot dot-warn"
                              : activeGroupSummary?.tone === "info"
                                ? "dot"
                                : "dot dot-ok"
                          }
                          aria-hidden="true"
                        />
                        <span className="hero-title">{activeGroup.name}</span>
                        <span className="hero-sub">
                          {activeGroupClaude ? "Claude Code" : groupBranch(activeGroup, infos) || "workspace"}
                        </span>
                        <span className="hero-right">
                          <span className="hero-count">
                            {activeGroup.folders.length}/{activeGroup.folders.length}
                          </span>
                          <button
                            type="button"
                            className="circle-arrow"
                            aria-label={`Configurar ${activeGroup.name}`}
                            title="Ver detalle y configuración"
                            onClick={() => showGroupConfig(activeGroup.id)}
                          >
                            <IconArrowUpRight size={12} />
                          </button>
                        </span>
                      </div>

                      <div className="hero-lines">
                        <div className="hero-line">
                          <IconCheck size={12} />
                          <span className="hero-line-text">
                            {groupBranch(activeGroup, infos) || "sin git"} · {activeGroupSummary?.label ?? "listo"}
                          </span>
                        </div>
                        <div className="hero-line active">
                          <IconChevron size={12} />
                          <span className="hero-line-text">
                            {activeGroupClaude
                              ? CLAUDE_LABEL[activeGroupClaude]
                              : activeGroupTasks.todo + activeGroupTasks.doing > 0
                                ? `${activeGroupTasks.todo + activeGroupTasks.doing} tareas abiertas`
                                : "Listo para abrir el entorno"}
                          </span>
                        </div>
                      </div>

                      <div className="hero-actions">
                        <button type="button" className="btn-primary sm" onClick={() => openGroup(activeGroup)}>
                          <IconPlay size={11} />
                          Abrir
                        </button>
                        {activeGroup.folders[0] && (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ height: 28, padding: "0 11px", fontSize: 12 }}
                            onClick={() => showProject(activeGroup.id, activeGroup.folders[0]!.id)}
                          >
                            Detalle
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {/* Tarjeta derecha: grilla 2x2 de grupos (Imagen 3) */}
                <section className="island-card group-grid-card" aria-label="Grupos">
                  <div className="group-pills">
                    {pagedGroups.map((g, i) => {
                      const idx = safePage * 4 + i;
                      const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
                      const isSelected = activeGroup?.id === g.id;
                      return (
                        <button
                          key={g.id}
                          type="button"
                          className={isSelected ? "group-pill active" : "group-pill"}
                          title={`${g.name} · Doble clic para abrir`}
                          onClick={() => setSelectedId(g.id)}
                          onDoubleClick={() => openGroup(g)}
                        >
                          <GroupAvatar group={g} icon={icon} index={idx} size={22} />
                          <span className="group-pill-name">{g.name}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="group-grid-foot">
                    <button type="button" className="pill-link" onClick={showGroups}>
                      Todos ({store.groups.length})
                      <IconArrowUpRight size={11} />
                    </button>
                    {totalPages > 1 && (
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="pill-link"
                          disabled={safePage === 0}
                          onClick={() => setGroupPage((p) => Math.max(0, p - 1))}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          className="pill-link"
                          disabled={safePage >= totalPages - 1}
                          onClick={() => setGroupPage((p) => Math.min(totalPages - 1, p + 1))}
                        >
                          ›
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )
          ) : route.kind === "chat" ? (
            /* ---------- ACTIVIDAD / NOTAS RÁPIDAS (Imagen 5) ---------- */
            <div className="chat-stage">
              <div className="chat-chips" aria-label="Contexto del grupo">
                {store.groups.slice(0, 5).map((g, i) => {
                  const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
                  const active = chatGroup?.id === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      className={active ? "chat-chip active" : "chat-chip"}
                      onClick={() => setChatTargetId(g.id)}
                    >
                      <GroupAvatar group={g} icon={icon} index={i} size={16} />
                      {g.name}
                    </button>
                  );
                })}
              </div>

              <div className="chat-feed">
                {claudeSessions.length === 0 && chatEntries.length === 0 && (
                  <div className="chat-bubble-bot">
                    <span>
                      {chatGroup
                        ? `Listo en «${chatGroup.name}». Escribí una tarea rápida abajo o usá /abrir para lanzar tu entorno.`
                        : "Agregá un proyecto para empezar a registrar tareas y seguir sesiones de Claude Code."}
                    </span>
                  </div>
                )}

                {claudeSessions.map((s) => {
                  const g = store.groups.find((x) => x.folders.some((f) => inFolder(s, f)));
                  const f = g?.folders.find((x) => inFolder(s, x));
                  return (
                    <div key={s.id} className="chat-session-row">
                      <span className={`claude-mark ${s.state}`} aria-hidden="true">
                        {s.state === "waiting" ? "!" : s.state === "done" ? <IconCheck size={9} strokeWidth={3.5} /> : null}
                      </span>
                      <div className="chat-session-main">
                        <span className="chat-session-title">
                          {f?.name ?? g?.name ?? folderLabel(s.cwd)} · {CLAUDE_LABEL[s.state]}
                        </span>
                        <span className="chat-session-sub">
                          {g ? `${g.name} · ` : ""}
                          {ago(s.at)}
                        </span>
                      </div>
                      {g && (
                        <button type="button" className="btn-secondary" style={{ height: 26, fontSize: 11.5 }} onClick={() => handleAlertPrimary(s)}>
                          Ir
                        </button>
                      )}
                    </div>
                  );
                })}

                {chatEntries.map((entry) => (
                  <div key={entry.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="chat-bubble-user">{entry.user}</div>
                    <div className="chat-bubble-bot">
                      <span>{entry.reply}</span>
                      {entry.groupId && entry.folderId && (
                        <button
                          type="button"
                          className="link inline"
                          style={{ alignSelf: "flex-start", fontSize: 12 }}
                          onClick={() => showProject(entry.groupId!, entry.folderId!, "tasks")}
                        >
                          Ver en tablero →
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="chat-composer">
                <Mascot size={46} mood="happy" />
                <form className="chat-pill-form" onSubmit={submitChat}>
                  <input
                    type="text"
                    placeholder={chatGroup ? `Nueva tarea en ${chatGroup.name}… (o /abrir)` : "Escribí una tarea…"}
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                  />
                  <button type="submit" className="chat-send" disabled={!chatDraft.trim()} aria-label="Enviar">
                    <IconArrowUp size={15} strokeWidth={2.5} />
                  </button>
                </form>
              </div>
            </div>
          ) : (
            /* ---------- VISTAS EXPANDIDAS ---------- */
            <main className="island-scroll main" ref={main}>
              {route.kind === "settings" ? (
                <div className="panel">
                  <div className="head">
                    <h1>Ajustes</h1>
                    <button type="button" className="btn-secondary" onClick={() => goTopRoute("home")}>
                      Volver a inicio
                    </button>
                  </div>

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
                          <span
                            style={{ width: `${Math.round((update.progress ?? 0.15) * 100)}%` }}
                            className={update.progress === null ? "indeterminate" : undefined}
                          />
                        </div>
                      ) : (
                        <button className="btn-primary update-btn" onClick={update.install}>
                          Actualizar y reiniciar
                        </button>
                      )}
                    </div>
                  )}

                  <div className="settings-grid">
                    <button type="button" className="settings-tile" onClick={() => setEditingLayout(true)}>
                      <span className="settings-tile-icon">
                        <IconLayout size={18} />
                      </span>
                      <span className="settings-tile-text">
                        <span className="settings-tile-title">Ventanas</span>
                        <span className="muted small">
                          {store.layout?.enabled ? "Disposición activada" : "Disposición automática"}
                        </span>
                      </span>
                    </button>

                    <button type="button" className="settings-tile" onClick={() => setConnecting(true)}>
                      <span className="settings-tile-icon">
                        <IconSparkles size={18} />
                      </span>
                      <span className="settings-tile-text">
                        <span className="settings-tile-title">Claude Code</span>
                        <span className="muted small">
                          {claudeConnected ? "Avisos conectados" : "Sin conectar"}
                        </span>
                      </span>
                    </button>

                    <button type="button" className="settings-tile" onClick={() => setEditingData(true)}>
                      <span className="settings-tile-icon">
                        <IconFolder size={18} />
                      </span>
                      <span className="settings-tile-text">
                        <span className="settings-tile-title">Tus datos</span>
                        <span className="muted small">Carpeta local y copias</span>
                      </span>
                    </button>

                    <button type="button" className="settings-tile" onClick={() => setEditingDock(true)}>
                      <span className="settings-tile-icon">
                        <IconPin size={18} />
                      </span>
                      <span className="settings-tile-text">
                        <span className="settings-tile-title">Barra de trabajo</span>
                        <span className="muted small">Posición y estilo del dock</span>
                      </span>
                    </button>
                  </div>

                  <div className="setting card">
                    <span className="setting-icon">
                      <IconDock size={18} />
                    </span>
                    <div className="setting-text">
                      <span className="setting-title">Modo trabajo (Dock)</span>
                      <span className="muted small">
                        Oculta esta isla y deja una barra rápida en el borde de la pantalla.
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      className="switch"
                      aria-checked={mode === "work"}
                      aria-label="Modo trabajo"
                      onClick={() => changeMode(mode === "work" ? "full" : "work")}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                </div>
              ) : configGroup ? (
                <GroupConfig
                  key={configGroup.id}
                  group={configGroup}
                  automation={getAutomation(configGroup)}
                  summary={groupSummary(configGroup, infos)}
                  tile={groupTile(configGroup, store.groups.indexOf(configGroup))}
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
                        <IconSearch size={14} />
                        <label className="sr-only" htmlFor="buscar">Buscar grupo o proyecto</label>
                        <input
                          id="buscar"
                          className="search"
                          type="text"
                          placeholder="Buscar"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                        {query && (
                          <IconButton label="Limpiar búsqueda" tip={false} className="search-clear" onClick={() => setQuery("")}>
                            <IconX size={12} />
                          </IconButton>
                        )}
                      </div>
                      <button className="btn-primary" onClick={() => startAdd()}>
                        <IconPlus size={14} />
                        Agregar proyecto
                      </button>
                    </div>
                  </div>

                  <div className="section-pills" role="group" aria-label="Categorías">
                    {SECTIONS.map((s) => {
                      const Icon = s.icon;
                      const active = section === s.id;
                      const count = s.id === "all" ? store.groups.length : store.groups.filter((g) => g.category === s.id).length;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          className={active ? "section-pill active" : "section-pill"}
                          onClick={() => changeSection(s.id)}
                        >
                          <Icon size={13} />
                          {s.label}
                          <span className="section-pill-count">{count}</span>
                        </button>
                      );
                    })}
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
                      <span className="empty-icon">
                        <IconFolderPlus size={20} />
                      </span>
                      <h2>Todavía no hay proyectos</h2>
                      <p>Agregá carpetas para agruparlas y abrirlas juntas con su editor, terminales y navegador.</p>
                      <button className="btn-primary" onClick={() => startAdd()}>
                        <IconPlus size={14} />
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
          )}
        </div>
      </div>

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
