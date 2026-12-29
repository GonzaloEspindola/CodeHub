import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { STORE_CHANGED, findIcon, gitInfo, loadStore, openFolder, pickFolders, saveStore } from "./api";
import AddFolderDialog, { type Target } from "./AddFolderDialog";
import { CHAT_MODES, claudeBinary, saveChatMode, savedChatMode, useClaudeChats, type ChatItem, type ChatMode } from "./agent";
import { ackClaude, ago, claudeHooks, CLAUDE_LABEL, inFolder, sessionsOf, topState, useClaudeSessions, type ClaudeSession } from "./claude";
import ClaudeConnect from "./ClaudeConnect";
import { BranchPicker, TerminalPanel } from "./TerminalPanel";
import { useTerminals } from "./terminal";
import DataDialog from "./DataDialog";
import { addFolders } from "./groups";
import { useUpdate } from "./update";
import { LayoutDialog } from "./LayoutEditor";
import { DEFAULT_LAYOUT, closeGroup, focusGroup, goLeisure, useActiveGroups, useFrontApp, useFrontGroup } from "./layout";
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
  IconCode,
  IconCompact,
  IconCup,
  IconDownload,
  IconFolder,
  IconFolderPlus,
  IconGrid,
  IconHome,
  IconLayers,
  IconLayout,
  IconList,
  IconMinus,
  IconPlay,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconTerminal,
  IconVolumeOff,
  IconVolumeOn,
  IconX,
} from "./icons";
import { Mascot, mascotColor, mascotHex } from "./Mascot";
import ProjectDetail, { type Tab } from "./ProjectDetail";
import { fromHex, useIconColors } from "./colors";
import { MiniDock, NotchFrame, Strip, Tile, stripLayout, type DockItem, type DockState, type Hub } from "./Notch";
import Tabs, { Glider } from "./Tabs";
import { launch, launchGroup, setMode } from "./launch";
import { navigate } from "./motion";
import { ALERT_EVENT, alertMessage, readNotify, saveNotify, type ClaudeAlert } from "./notify";
import { folderSummary, groupSummary, taskCount } from "./status";
import { CloseButton, GroupAvatar, IconButton, initials } from "./ui";
import {
  CATEGORY_LABEL,
  getAutomation,
  newAction,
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

/** El alto del notch plegado (el ancho depende de los proyectos abiertos). */
const NOTCH_H = 40;
/** «Ocio»: el dock para usar la PC fuera de los proyectos. */
const LEISURE_COLOR = "rgb(45 178 166)";
/** Dónde quedó el centro del notch (fracción del ancho del monitor), para el próximo inicio. */
const NOTCH_CENTER_KEY = "codehub.notch.center";
/** El notch con un aviso de Claude: más ancho y alto, como una notificación que sale del notch. */
const ALERT_W = 470;
const ALERT_H = 104;
/** Lo que terminó se va solo; lo que pide permiso se queda hasta que se resuelve. */
const ALERT_DONE_MS = 9000;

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
  const iconColors = useIconColors(icons);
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
  // Plegado como notch: una pastilla arriba al centro; al pasar el mouse se agranda.
  const [compact, setCompact] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupPage, setGroupPage] = useState(0);
  const [dismissedAlert, setDismissedAlert] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(() => readNotify().sound);
  const [chatFolderId, setChatFolderId] = useState<string | null>(null);
  const [chatTab, setChatTab] = useState<"open" | "closed" | null>(null);
  // El panel del chat puede ser Claude o una terminal del proyecto (varias por proyecto, siguen corriendo de fondo).
  const [panel, setPanel] = useState<"claude" | "terminal">("claude");
  const [activeTerm, setActiveTerm] = useState<Record<string, string>>({});
  const terminals = useTerminals();
  const runningIn = (folderId: string) => terminals.terms.filter((t) => t.folderId === folderId && t.running);
  const [chatDraft, setChatDraft] = useState("");
  const [chatNote, setChatNote] = useState<string | null>(null);
  const [chatMode, setChatMode] = useState<ChatMode>(savedChatMode);
  const [claudePath, setClaudePath] = useState<string | null | undefined>(undefined);
  const chats = useClaudeChats();
  const frontId = useFrontGroup();
  const frontApp = useFrontApp();
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claudeSessions = useClaudeSessions();
  const [claudeConnected, setClaudeConnected] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [editingData, setEditingData] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const update = useUpdate();
  const main = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const [morphId, setMorphId] = useState<string | null>(null);

  const infosRef = useRef(infos);
  infosRef.current = infos;
  const lastScan = useRef(0);

  const hasModal = !!(pending || editingLayout || editingData || connecting);

  const collapsed = compact && !hasModal;

  // Avisos de Claude (terminó / pide permiso): salen en el notch mismo, arriba y con su color.
  const [notchAlert, setNotchAlert] = useState<ClaudeAlert | null>(null);
  useEffect(() => {
    const un = listen<ClaudeAlert>(ALERT_EVENT, async (e) => {
      const prefs = readNotify();
      if (!prefs.enabled && !e.payload.test) return;
      if (prefs.skipFront && !e.payload.test) {
        const s = await loadStore();
        const g = s.groups.find((x) => x.folders.some((f) => inFolder({ ...e.payload, at: 0 }, f)));
        const front = await invoke<string | null>("front_group").catch(() => null);
        if (g && front === g.id) return;
      }
      setNotchAlert(e.payload);
      if (prefs.sound) invoke("toast_sound", { state: e.payload.state }).catch(() => {});
    });
    return () => {
      un.then((off) => off());
    };
  }, []);

  // Tamaño del notch según la vista; siempre pegado arriba, en la posición horizontal que elegiste. NotchFrame anima
  // los cambios; la primera vez arranca donde lo dejaste (después Rust lo recuerda mientras la app está abierta).
  const notchSize = (strip: number): [number, number] => {
    if (hasModal) return [editingLayout ? 780 : 640, 580];
    if (compact && notchAlert) return [ALERT_W, ALERT_H];
    if (compact) return [strip, NOTCH_H];
    if (route.kind === "home") return [600, 244];
    if (route.kind === "chat") return [680, 500];
    if (route.kind === "project" || route.kind === "group") return [840, 600];
    return [740, 540];
  };
  const savedCenter = () => readPref<number | null>(NOTCH_CENTER_KEY, null, Number);

  // Se agranda al pasar el mouse y se pliega al salir, salvo mientras escribís o hay un diálogo abierto.
  const hovering = useRef(false);
  const notchTimer = useRef<number | undefined>(undefined);
  const hasModalRef = useRef(hasModal);
  hasModalRef.current = hasModal;
  const tryCollapse = useCallback((delay: number) => {
    window.clearTimeout(notchTimer.current);
    notchTimer.current = window.setTimeout(() => {
      if (hovering.current || hasModalRef.current) return;
      const el = document.activeElement;
      const typing = document.hasFocus() && !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && !!(el as HTMLInputElement).value;
      if (!typing) setCompact(true);
    }, delay);
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    const enter = () => {
      hovering.current = true;
      window.clearTimeout(notchTimer.current);
    };
    const leave = () => {
      hovering.current = false;
      tryCollapse(650);
    };
    const blur = () => tryCollapse(250);
    root.addEventListener("mouseenter", enter);
    root.addEventListener("mouseleave", leave);
    window.addEventListener("blur", blur);
    return () => {
      root.removeEventListener("mouseenter", enter);
      root.removeEventListener("mouseleave", leave);
      window.removeEventListener("blur", blur);
    };
  }, [tryCollapse]);
  const expandSoon = () => {
    window.clearTimeout(notchTimer.current);
    notchTimer.current = window.setTimeout(() => hovering.current && !dragging.current && setCompact(false), 140);
  };

  // El notch se arrastra solo en horizontal (siempre queda pegado arriba). Rust sigue al mouse mientras el botón
  // esté apretado y al soltar avisa el centro nuevo, o null si no se movió (fue un clic).
  const dragging = useRef(false);
  const onDragEnd = useRef<((moved: boolean) => void) | null>(null);
  useEffect(() => {
    const un = listen<number | null>("notch-moved", (e) => {
      dragging.current = false;
      if (e.payload !== null) writePref(NOTCH_CENTER_KEY, String(e.payload));
      onDragEnd.current?.(e.payload !== null);
      onDragEnd.current = null;
    });
    return () => {
      un.then((off) => off());
    };
  }, []);
  const startDrag = (e: React.MouseEvent, after?: (moved: boolean) => void) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button:not(.strip-item), input, textarea, select, a")) return;
    window.clearTimeout(notchTimer.current);
    dragging.current = true;
    onDragEnd.current = after ?? null;
    invoke("notch_drag").catch(() => {
      dragging.current = false;
    });
  };

  useEffect(() => {
    if (route.kind === "chat" && claudePath === undefined) claudeBinary().then(setClaudePath, () => setClaudePath(null));
  }, [route.kind, claudePath]);

  const refresh = useCallback(async (s: Store, onlyNew = false) => {
    const paths = s.groups.flatMap((g) => g.folders.map((f) => f.path)).filter((p) => !onlyNew || !(p in infosRef.current));
    if (paths.length === 0) return;
    if (!onlyNew) lastScan.current = Date.now();
    const entries = await Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const));
    setInfos((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
  }, []);

  // Siempre el notch (también al iniciar con Windows: es chico). El modo trabajo con el dock al costado ya no se usa.
  useEffect(() => {
    setMode("full").catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    claudeHooks().then((s) => setClaudeConnected(s.installed), () => setClaudeConnected(false));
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

  /** Hacia dónde entra la vista nueva: del lado del botón que se tocó. */
  const [navDir, setNavDir] = useState(0);
  const goTopRoute = (kind: "home" | "chat" | "settings") => {
    const place = (k: Route["kind"]) => (k === "chat" ? 1 : k === "settings" ? 2 : 0);
    setCompact(false);
    setNavDir(Math.sign(place(kind) - place(route.kind)));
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

  /** Trae al frente las ventanas del grupo; si ya no tenía ninguna, lo abre. */
  const bringGroup = async (group: Group) => {
    const brought = await focusGroup(group, store.layout).catch(() => false);
    if (!brought) await openGroup(group);
  };

  const shutGroup = (group: Group) => closeGroup(group).catch((e) => setError(String(e)));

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

  // ---------- Chat de Claude Code ----------
  // Los proyectos en el orden en que más probablemente los quieras: el que tenés al frente, los abiertos, el resto.
  const activeIds = useActiveGroups(store.groups);
  const chatTargets = useMemo(() => {
    const rank = (g: Group) => (g.id === frontId ? 0 : activeIds.includes(g.id) ? 1 : 2);
    return [...store.groups]
      .sort((a, b) => rank(a) - rank(b))
      .flatMap((g) => g.folders.map((f) => ({ group: g, folder: f, front: g.id === frontId, open: activeIds.includes(g.id) })));
  }, [store.groups, frontId, activeIds]);
  const chatTarget =
    chatTargets.find((t) => t.folder.id === chatFolderId) ??
    chatTargets.find((t) => claudeSessions.some((s) => s.state !== "done" && inFolder(s, t.folder)) && (t.front || t.open)) ??
    chatTargets[0] ??
    null;
  const chat = chatTarget ? chats.get(chatTarget.folder.id) : null;
  // La fila de arriba muestra grupos (no cada proyecto). Abiertos: el grupo al frente, los que tienen ventanas
  // abiertas y los que tienen a Claude respondiendo o un proceso corriendo en alguno de sus proyectos.
  const groupTargets = useMemo(() => {
    const seen = new Set<string>();
    return chatTargets.flatMap((t) => (seen.has(t.group.id) ? [] : (seen.add(t.group.id), [t])));
  }, [chatTargets]);
  const groupBusy = (g: Group) => g.folders.some((f) => chats.get(f.id).busy);
  const groupRunning = (g: Group) => g.folders.some((f) => runningIn(f.id).length > 0);
  const openTargets = groupTargets.filter((t) => t.front || t.open || groupBusy(t.group) || groupRunning(t.group));
  const closedTargets = groupTargets.filter((t) => !openTargets.includes(t));
  // «hace 3 min» se pone al día solo.
  const [, setTick] = useState(0);
  const anyDone = claudeSessions.some((s) => s.state === "done");
  useEffect(() => {
    if (!anyDone) return;
    const t = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [anyDone]);

  /** Lo último que hizo Claude en un chat de acá, si está respondiendo. */
  const chatDoing = (folderId: string) => {
    const last = [...chats.get(folderId).items].reverse().find((i) => i.kind === "tool" || i.kind === "text");
    return last?.kind === "tool" ? `${last.name} ${last.detail}`.trim() : "Claude escribiendo…";
  };
  /** Qué está pasando en un grupo: primero lo que te espera, después lo que está en marcha. */
  const groupStatus = (g: Group): { state: DockState; detail: string } => {
    const mine = sessionsOf(g, claudeSessions).sort((x, y) => y.at - x.at);
    const waiting = mine.find((s) => s.state === "waiting");
    if (waiting) return { state: "waiting", detail: alertMessage(waiting.detail ?? "").replace(/^Pide permiso para usar /, "Permiso: ") || "Espera tu permiso" };
    const busy = g.folders.find((f) => chats.get(f.id).busy);
    if (busy) return { state: "working", detail: chatDoing(busy.id) };
    const working = mine.find((s) => s.state === "working");
    if (working) return { state: "working", detail: working.detail || "Claude trabajando" };
    const done = mine.find((s) => s.state === "done");
    if (done) return { state: "done", detail: `Listo ${ago(done.at)}` };
    const running = g.folders.flatMap((f) => runningIn(f.id));
    if (running.length > 0) return { state: "running", detail: running[0]!.running! + (running.length > 1 ? ` +${running.length - 1}` : "") };
    const summary = groupSummary(g, infos);
    return { state: null, detail: [groupBranch(g, infos), (summary.tone === "warn" || summary.tone === "info") && summary.label].filter(Boolean).join(" · ") || "Abierto" };
  };
  /** Pasa a un proyecto abierto: trae sus ventanas o, si solo tiene el chat o una terminal de acá, los muestra. */
  const switchTo = async (g: Group) => {
    ackClaude(sessionsOf(g, claudeSessions).filter((s) => s.state === "done"));
    if (activeIds.includes(g.id) && (await focusGroup(g, store.layout).catch(() => false))) return;
    pickGroup(g);
    setPanel(groupRunning(g) && !groupBusy(g) ? "terminal" : "claude");
    goTopRoute("chat");
  };
  // Un lugar en la isla por proyecto abierto, en el orden de siempre (no saltan de lugar al cambiar de uno a otro), y «Ocio».
  const openGroups = store.groups.filter((g) => openTargets.some((t) => t.group.id === g.id));
  const docks: DockItem[] = [
    ...openGroups.map((g) => {
      const index = store.groups.indexOf(g);
      const withIcon = g.folders.find((f) => icons[f.path]);
      const status = groupStatus(g);
      return {
        id: g.id,
        name: g.name,
        ...status,
        front: g.id === frontId,
        // El del ícono que se muestra; si no tiene o es gris, el de su avatar.
        tile: (
          <Tile color={iconColors[withIcon?.path ?? ""] ?? fromHex(mascotHex(mascotColor(g.id, index)))} icon={withIcon && icons[withIcon.path]}>
            {initials(g.name)[0]}
          </Tile>
        ),
        keys: index < 9 ? `Ctrl+Alt+${index + 1}` : undefined,
        onPick: () => void switchTo(g),
      };
    }),
    {
      id: "leisure",
      name: "Ocio",
      detail: frontId === null ? (frontApp ?? "Tiempo libre") : "Tiempo libre",
      state: null,
      front: frontId === null,
      tile: <Tile color={LEISURE_COLOR}><IconCup size={14} strokeWidth={2.2} /></Tile>,
      onPick: () => void goLeisure().catch((e) => setError(String(e))),
    },
  ];
  // Lo que pasa en un proyecto sin dock (cerrado, o una carpeta que no está en CodeHub) se cuenta en la pastilla.
  const hasDock = (s: ClaudeSession) => openGroups.some((g) => g.folders.some((f) => inFolder(s, f)));
  const outside = claudeSessions.filter((s) => !hasDock(s)).sort((x, y) => y.at - x.at);
  const outsideTop = topState(outside);
  const outsideSession = outside.find((x) => x.state === outsideTop);
  const owner = outsideSession && store.groups.find((x) => x.folders.some((f) => inFolder(outsideSession, f)));
  const count = (state: DockState) => docks.filter((d) => d.state === state).length;
  const [waiting, working] = [count("waiting"), count("working")];
  const hubTitle = outsideSession ? (owner?.folders.find((x) => inFolder(outsideSession, x))?.name ?? folderLabel(outsideSession.cwd)) : "CodeHub";
  const hubDetail = outsideSession
    ? outsideSession.state === "waiting"
      ? alertMessage(outsideSession.detail ?? "") || "Espera tu permiso"
      : outsideSession.state === "working"
        ? outsideSession.detail || "Claude trabajando"
        : `Terminó ${ago(outsideSession.at)}`
    : waiting > 0
      ? `${waiting} ${waiting === 1 ? "te espera" : "te esperan"}`
      : working > 0
        ? `${working} trabajando`
        : openGroups.length > 0
          ? `${openGroups.length} ${openGroups.length === 1 ? "abierto" : "abiertos"}`
          : "Nada abierto";
  const hubMood = outsideTop ?? (waiting > 0 ? "waiting" : working > 0 ? "working" : count("done") > 0 ? "done" : count("running") > 0 ? "running" : openGroups.length > 0 ? "normal" : "sleeping");
  const hub: Hub = { title: hubTitle, detail: hubDetail, state: outsideTop, open: !!outsideTop };
  const [stripHover, setStripHover] = useState<string | null>(null);
  // Al cambiar de vista la isla desaparece sin que el mouse «salga»: se olvida lo que tenía encima.
  useEffect(() => setStripHover(null), [collapsed, !!notchAlert]);
  const strip = stripLayout(docks, hub, stripHover);
  const [frameW, frameH] = notchSize(strip.width);

  /** Al elegir un grupo se vuelve al proyecto que usaste la última vez en él (o al primero). */
  const lastFolder = useRef<Record<string, string>>({});
  if (chatTarget) lastFolder.current[chatTarget.group.id] = chatTarget.folder.id;
  const pickGroup = (g: Group) => {
    const last = lastFolder.current[g.id];
    setChatFolderId(g.folders.some((f) => f.id === last) ? last! : (g.folders[0]?.id ?? null));
  };
  const shownTab = chatTab ?? (openTargets.length > 0 ? "open" : "closed");
  const chatLen = chat?.items.length ?? 0;
  const chatTail = chat?.items[chatLen - 1];
  // El chat siempre arranca abajo de todo, con lo último. Se queda pegado abajo mientras llega texto o la ventana
  // cambia de tamaño (al desplegar el notch), salvo que hayas subido a leer algo anterior.
  const chatStick = useRef(true);
  const chatFeedCleanup = useRef<(() => void) | null>(null);
  const chatFeedEl = useRef<HTMLDivElement | null>(null);
  const chatFeed = useCallback((el: HTMLDivElement | null) => {
    chatFeedCleanup.current?.();
    chatFeedCleanup.current = null;
    chatFeedEl.current = el;
    if (!el) return;
    chatStick.current = true;
    const toBottom = () => {
      if (chatStick.current) el.scrollTop = el.scrollHeight;
    };
    const onScroll = () => {
      chatStick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    const resize = new ResizeObserver(toBottom);
    resize.observe(el);
    const content = new MutationObserver(toBottom);
    content.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    toBottom();
    chatFeedCleanup.current = () => {
      resize.disconnect();
      content.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, []);
  // Al cambiar de proyecto, también a lo último.
  useLayoutEffect(() => {
    chatStick.current = true;
    const el = chatFeedEl.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatTarget?.folder.id]);

  const changeChatMode = (m: ChatMode) => {
    setChatMode(m);
    saveChatMode(m);
  };

  /** Abre solo lo que hace falta del proyecto: el editor, la carpeta o la terminal de acá mismo. */
  const openTool = async (tool: "editor" | "terminal" | "folder", group: Group, folder: Folder) => {
    if (tool === "folder") return openFolder(folder.path).catch((e) => setError(String(e)));
    if (tool === "terminal") {
      setChatFolderId(folder.id);
      setPanel("terminal");
      return;
    }
    const own = getAutomation(group).actions.find((a) => a.folderId === folder.id && a.kind === "editor");
    await run(group, [own ?? newAction("editor", folder.id)]);
  };

  /** Vuelve a leer el estado de git de una carpeta (por ejemplo, después de cambiar de rama). */
  const refreshPath = (path: string) => gitInfo(path).then((info) => setInfos((prev) => ({ ...prev, [path]: info })), () => {});

  const submitChat = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = chatDraft.trim();
    if (!text || !chatTarget) return;
    const { group, folder } = chatTarget;
    setChatNote(null);

    if (/^\/abrir\b/i.test(text)) {
      setChatDraft("");
      setChatNote(`Abriendo el espacio de trabajo de «${group.name}»…`);
      await openGroup(group);
      return;
    }
    const tool = text.match(/^\/(code|vscode|editor|terminal|carpeta)\b/i)?.[1]?.toLowerCase();
    if (tool) {
      setChatDraft("");
      const kind = tool === "terminal" ? "terminal" : tool === "carpeta" ? "folder" : "editor";
      if (kind !== "terminal") setChatNote(`Abriendo ${kind === "editor" ? "el editor" : "la carpeta"} de ${folder.name}…`);
      await openTool(kind, group, folder);
      return;
    }
    const task = text.match(/^\/tarea\s+([\s\S]+)/i);
    if (task) {
      setChatDraft("");
      updateFolder(group.id, folder.id, { tasks: [...(folder.tasks ?? []), newTask(task[1]!.trim())] });
      setChatNote(`Tarea agregada en ${folder.name}.`);
      return;
    }
    if (chats.get(folder.id).busy) return;
    setChatDraft("");
    await chats.send(folder.id, folder.path, text, chatMode);
  };

  const handleAlertPrimary = async (s: ClaudeSession) => {
    const group = store.groups.find((g) => g.folders.some((f) => inFolder(s, f)));
    if (s.state === "done") ackClaude([s]);
    if (alertKey) setDismissedAlert(alertKey);
    if (group) await bringGroup(group);
  };

  // El aviso de permiso se va cuando la sesión deja de esperar; el de «terminó», solo a los segundos.
  useEffect(() => {
    if (!notchAlert || notchAlert.test || notchAlert.state !== "waiting") return;
    if (!claudeSessions.some((s) => s.id === notchAlert.id && s.state === "waiting")) setNotchAlert(null);
  }, [claudeSessions, notchAlert]);
  useEffect(() => {
    if (notchAlert?.state !== "done") return;
    const t = window.setInterval(() => !hovering.current && setNotchAlert(null), ALERT_DONE_MS);
    return () => window.clearInterval(t);
  }, [notchAlert]);

  const alertTarget = notchAlert
    ? (() => {
        const session = { ...notchAlert, at: 0 };
        const group = store.groups.find((g) => g.folders.some((f) => inFolder(session, f)));
        const folder = group?.folders.find((f) => inFolder(session, f));
        return { group, folder, name: folder?.name ?? group?.name ?? folderLabel(notchAlert.cwd) };
      })()
    : null;
  const alertGo = async () => {
    if (!notchAlert) return;
    const a = notchAlert;
    setNotchAlert(null);
    if (a.state === "done") ackClaude([{ id: a.id, cwd: a.cwd, state: "done", at: 0 }]);
    // Si es una respuesta del chat de CodeHub, se abre el chat; si no, se traen las ventanas del proyecto.
    const folder = alertTarget?.folder;
    if (folder && chats.get(folder.id).session === a.id) {
      setChatFolderId(folder.id);
      goTopRoute("chat");
      return;
    }
    const group = alertTarget?.group;
    if (group) await bringGroup(group);
  };
  const alertOk = () => {
    if (notchAlert?.state === "done") ackClaude([{ id: notchAlert.id, cwd: notchAlert.cwd, state: "done", at: 0 }]);
    setNotchAlert(null);
  };

  const handleAlertOk = (s: ClaudeSession) => {
    if (s.state === "done") ackClaude([s]);
    if (alertKey) setDismissedAlert(alertKey);
  };

  // ---------- NOTCH PLEGADO: una pastilla con lo que está pasando ----------
  if (collapsed && notchAlert && alertTarget) {
    const waiting = notchAlert.state === "waiting";
    const message = alertMessage(notchAlert.message);
    return (
      <NotchFrame width={frameW} height={frameH} radius={24} center={savedCenter}>
        <div className={`notch-alert ${notchAlert.state}`} role="alert">
          <Mascot size={50} mood={notchAlert.state} />
          <div className="notch-alert-body">
            <div className="notch-alert-head">
              <span className="notch-alert-name">{alertTarget.name}</span>
              <span className="notch-alert-status">{waiting ? "Claude necesita tu permiso" : "Claude terminó"}</span>
            </div>
            <div className="notch-alert-msg" title={notchAlert.message}>
              {message || (waiting ? "Esperando confirmación" : "Listo para revisar")}
            </div>
            <div className="notch-alert-actions">
              <button type="button" className="notch-alert-go" onClick={alertGo}>
                {alertTarget.folder && chats.get(alertTarget.folder.id).session === notchAlert.id ? "Ver chat" : "Abrir proyecto"}
              </button>
              <button type="button" className="notch-alert-ok" onClick={alertOk}>
                OK
              </button>
            </div>
          </div>
          {!waiting && <span className="notch-alert-timer" style={{ animationDuration: `${ALERT_DONE_MS}ms` }} />}
        </div>
      </NotchFrame>
    );
  }

  if (collapsed) {
    return (
      <NotchFrame width={frameW} height={frameH} radius={20} center={savedCenter}>
        <Strip
          layout={strip}
          hub={{ ...hub, icon: <Mascot size={24} mood={hubMood} />, update: !!update.info }}
          onHover={setStripHover}
          onPress={(e, click) => startDrag(e, (moved) => !moved && click())}
          onExpand={() => setCompact(false)}
          onExpandSoon={expandSoon}
          onCancelExpand={() => window.clearTimeout(notchTimer.current)}
          onMore={showGroups}
        />
      </NotchFrame>
    );
  }

  const browsing = route.kind === "groups" || route.kind === "group" || route.kind === "project";
  const stageClass = [
    "island-stage",
    // Las vistas de grupos ya tienen su propia transición (navigate).
    !browsing && "enter",
    route.kind === "home" && !showAlertHero && store.groups.length > 0 && "split",
    showAlertHero && (latestAttentionSession?.state === "waiting" ? "glow-waiting" : "glow-done"),
    route.kind === "chat" && "glow-chat",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <NotchFrame width={frameW} height={frameH} radius={22} center={savedCenter}>
      <div className="island notch-open">
        <header className="island-bar" onMouseDown={(e) => startDrag(e)}>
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

          <MiniDock items={docks} onMore={showGroups} />

          <div className="island-bar-group">
            <button
              type="button"
              className="island-nav-btn icon-only"
              aria-label="Plegar"
              title="Plegar"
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

        {notchAlert && alertTarget && !(showAlertHero && !hasModal && !notchAlert.test) && (
          <div className={`notch-banner ${notchAlert.state}`} role="alert">
            <span className={notchAlert.state === "waiting" ? "dot dot-warn" : "dot dot-ok"} aria-hidden="true" />
            <span className="notch-alert-name">{alertTarget.name}</span>
            <span className="notch-banner-msg">
              {alertMessage(notchAlert.message) || (notchAlert.state === "waiting" ? "Claude necesita tu permiso" : "Claude terminó")}
            </span>
            <button type="button" className="notch-alert-go" onClick={alertGo}>
              Ir
            </button>
            <button type="button" className="notch-alert-ok" onClick={alertOk}>
              OK
            </button>
          </div>
        )}

        <div key={browsing ? "browse" : route.kind} className={stageClass} style={{ "--dir": navDir } as CSSProperties}>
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
                  <Mascot
                    size={56}
                    mood={activeGroupClaude ?? (activeGroup && activeGroup.folders.some((f) => runningIn(f.id).length > 0) ? "running" : "normal")}
                  />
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
                                : activeIds.includes(activeGroup.id)
                                  ? "Abierto"
                                  : "Listo para abrir el entorno"}
                          </span>
                        </div>
                      </div>

                      <div className="hero-actions">
                        {activeIds.includes(activeGroup.id) ? (
                          <>
                            <button type="button" className="btn-primary sm" onClick={() => bringGroup(activeGroup)}>
                              Al frente
                            </button>
                            <CloseButton key={activeGroup.id} className="sm" name={activeGroup.name} onClose={() => shutGroup(activeGroup)} />
                            {activeGroup.folders[0] && (
                              <IconButton label="Detalle" tip={false} onClick={() => showProject(activeGroup.id, activeGroup.folders[0]!.id)}>
                                <IconList size={14} />
                              </IconButton>
                            )}
                          </>
                        ) : (
                          <button type="button" className="btn-primary sm" onClick={() => openGroup(activeGroup)}>
                            <IconPlay size={11} />
                            Abrir
                          </button>
                        )}
                        {!activeIds.includes(activeGroup.id) && activeGroup.folders[0] && (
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
                  <div className="group-pills" key={safePage}>
                    {pagedGroups.map((g, i) => {
                      const idx = safePage * 4 + i;
                      const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
                      const isSelected = activeGroup?.id === g.id;
                      const live = activeIds.includes(g.id);
                      return (
                        <button
                          key={g.id}
                          type="button"
                          className={["group-pill", isSelected && "active", live && "live"].filter(Boolean).join(" ")}
                          title={live ? `${g.name} · Abierto · Doble clic para traerlo al frente` : `${g.name} · Doble clic para abrir`}
                          onClick={() => setSelectedId(g.id)}
                          onDoubleClick={() => (live ? bringGroup(g) : openGroup(g))}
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
            /* ---------- CHAT DE CLAUDE CODE en el proyecto que tenés abierto ---------- */
            <div className={panel === "terminal" ? "chat-stage is-terminal" : "chat-stage"}>
              <div className="chat-head">
                <div className="chat-tabs glide" role="tablist" aria-label="Grupos">
                  <Glider on={shownTab} />
                  {(["open", "closed"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={shownTab === tab}
                      className={shownTab === tab ? "chat-tab active" : "chat-tab"}
                      onClick={() => setChatTab(tab)}
                    >
                      {tab === "open" ? "Abiertos" : "Cerrados"}
                      <span className="chat-tab-count">{(tab === "open" ? openTargets : closedTargets).length}</span>
                    </button>
                  ))}
                </div>
                {chatTarget && (
                  <div className="chat-tools">
                    <div className="panel-switch glide" role="tablist" aria-label="Claude o terminal">
                      <Glider on={panel} />
                      <button
                        type="button"
                        role="tab"
                        aria-selected={panel === "claude"}
                        className={panel === "claude" ? "panel-btn active claude" : "panel-btn"}
                        onClick={() => setPanel("claude")}
                      >
                        <IconSparkles size={12} /> Claude
                        {chat?.busy && <span className="panel-led busy" aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={panel === "terminal"}
                        className={panel === "terminal" ? "panel-btn active terminal" : "panel-btn"}
                        title="Terminal en la carpeta del proyecto (/terminal)"
                        onClick={() => setPanel("terminal")}
                      >
                        <IconTerminal size={12} /> Terminal
                        {runningIn(chatTarget.folder.id).length > 0 && <span className="panel-led running">{runningIn(chatTarget.folder.id).length}</span>}
                      </button>
                    </div>
                  </div>
                )}
                {chatTarget && panel === "claude" && (
                  <div className="chat-tools">
                    <div className="chat-modes glide" role="radiogroup" aria-label="Permisos">
                      <Glider on={chatMode} />
                      {CHAT_MODES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          role="radio"
                          aria-checked={chatMode === m.id}
                          className={chatMode === m.id ? "chat-mode active" : "chat-mode"}
                          title={m.hint}
                          onClick={() => changeChatMode(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="chat-mode"
                      title="Empezar una conversación nueva en este proyecto"
                      disabled={!chat || chat.busy || (chat.items.length === 0 && !chat.session)}
                      onClick={() => chats.reset(chatTarget.folder.id)}
                    >
                      Nueva
                    </button>
                  </div>
                )}
              </div>

              <div
                key={shownTab}
                className="chat-slider"
                aria-label={shownTab === "open" ? "Grupos abiertos" : "Grupos cerrados"}
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
                }}
              >
                {(shownTab === "open" ? openTargets : closedTargets).length === 0 && (
                  <span className="muted small chat-slider-empty">
                    {shownTab === "open" ? "No hay grupos abiertos ahora." : "Todos tus grupos están abiertos."}
                  </span>
                )}
                {(shownTab === "open" ? openTargets : closedTargets).map((t) => {
                  const icon = t.group.folders.map((f) => icons[f.path]).find(Boolean);
                  const active = chatTarget?.group.id === t.group.id;
                  const busy = groupBusy(t.group);
                  const running = groupRunning(t.group);
                  const n = t.group.folders.length;
                  return (
                    <button
                      key={t.group.id}
                      type="button"
                      className={active ? "chat-chip active" : "chat-chip"}
                      title={`${t.group.name} · ${n} ${n === 1 ? "proyecto" : "proyectos"}${t.front ? " · al frente" : ""}${running ? " · con procesos corriendo" : ""}`}
                      onClick={() => pickGroup(t.group)}
                    >
                      <GroupAvatar group={t.group} icon={icon} index={store.groups.indexOf(t.group)} size={16} />
                      {t.group.name}
                      {n > 1 && <span className="chat-chip-count">{n}</span>}
                      {(busy || running || t.front) && (
                        <span className={busy ? "chat-chip-dot busy" : running ? "chat-chip-dot running" : "chat-chip-dot front"} aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              {chatTarget && (
                <div className="chat-context">
                  {chatTarget.group.folders.length > 1 ? (
                    // Varios proyectos en el grupo: en cuál corre Claude o la terminal.
                    <span className="chat-folders" role="radiogroup" aria-label={`Proyectos de ${chatTarget.group.name}`}>
                      {chatTarget.group.folders.map((f) => {
                        const on = f.id === chatTarget.folder.id;
                        const live = chats.get(f.id).busy || runningIn(f.id).length > 0;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            className={on ? "chat-folder active" : "chat-folder"}
                            title={f.path}
                            onClick={() => setChatFolderId(f.id)}
                          >
                            {f.name}
                            {live && <span className="chat-chip-dot running" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </span>
                  ) : (
                    <span className="chat-context-name">{chatTarget.folder.name}</span>
                  )}
                  <BranchPicker
                    key={chatTarget.folder.path}
                    path={chatTarget.folder.path}
                    branch={infos[chatTarget.folder.path]?.branch ?? null}
                    isRepo={infos[chatTarget.folder.path]?.isRepo ?? true}
                    onSwitched={(msg) => {
                      setChatNote(msg);
                      refreshPath(chatTarget.folder.path);
                    }}
                    onError={(msg) => setChatNote(msg)}
                  />
                  <span className="muted">
                    {chatTarget.front ? "al frente" : chatTarget.open ? "abierto" : ""}
                    {panel === "claude" && chat?.session && chat.items.length === 0 ? " · sigue la conversación anterior" : ""}
                  </span>
                  <span className="chat-open">
                    <button type="button" className="chat-open-btn" title="Abrir en el editor (/code)" onClick={() => openTool("editor", chatTarget.group, chatTarget.folder)}>
                      <IconCode size={12} /> Editor
                    </button>
                    <button type="button" className="chat-open-btn" title="Abrir la carpeta (/carpeta)" onClick={() => openTool("folder", chatTarget.group, chatTarget.folder)}>
                      <IconFolder size={12} /> Carpeta
                    </button>
                  </span>
                </div>
              )}

              {chatNote && panel === "terminal" && (
                <div className="chat-note" role="status">
                  {chatNote}
                  <button type="button" className="link inline" onClick={() => setChatNote(null)}>
                    OK
                  </button>
                </div>
              )}

              {panel === "terminal" && chatTarget ? (
                <TerminalPanel
                  key={chatTarget.folder.id}
                  folder={chatTarget.folder}
                  terminals={terminals}
                  activeId={activeTerm[chatTarget.folder.id] ?? null}
                  onActive={(id) => setActiveTerm((m) => ({ ...m, [chatTarget.folder.id]: id }))}
                />
              ) : (
              <>
              <div className="chat-feed" ref={chatFeed} key={chatTarget?.folder.id}>
                {!chatTarget ? (
                  <div className="chat-bubble-bot">Agregá un proyecto para hablar con Claude Code desde acá.</div>
                ) : claudePath === null ? (
                  <div className="chat-bubble-bot">
                    No encontré Claude Code en esta máquina. Instalalo (o la extensión de VS Code) y volvé a abrir el chat.
                  </div>
                ) : chat && chat.items.length === 0 ? (
                  <div className="chat-empty">
                    <Mascot size={44} mood="happy" />
                    <span>
                      Pedile algo a Claude Code en <b>{chatTarget.folder.name}</b>. Corre en esa carpeta, con el mismo historial que
                      en VS Code. <span className="muted">/code · /terminal · /carpeta abren lo que necesites · /tarea … anota una tarea · /abrir abre todo el entorno</span>
                    </span>
                  </div>
                ) : (
                  chat?.items.map((item) => <ChatLine key={item.id} item={item} />)
                )}
                {chat?.busy && chatTail?.kind !== "text" && (
                  <div className="chat-thinking" aria-label="Claude está pensando">
                    <i />
                    <i />
                    <i />
                  </div>
                )}
              </div>

              {chatNote && (
                <div className="chat-note" role="status">
                  {chatNote}
                  <button type="button" className="link inline" onClick={() => setChatNote(null)}>
                    OK
                  </button>
                </div>
              )}

              <form className="chat-pill-form" onSubmit={submitChat}>
                <textarea
                  rows={1}
                  placeholder={chatTarget ? `Pedile algo a Claude en ${chatTarget.folder.name}…` : "Agregá un proyecto primero"}
                  disabled={!chatTarget}
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submitChat();
                    }
                  }}
                />
                {chat?.busy ? (
                  <button type="button" className="chat-send stop" aria-label="Detener" title="Detener" onClick={() => chats.stop(chatTarget!.folder.id)}>
                    <span className="chat-stop-square" />
                  </button>
                ) : (
                  <button type="submit" className="chat-send" disabled={!chatDraft.trim()} aria-label="Enviar">
                    <IconArrowUp size={15} strokeWidth={2.5} />
                  </button>
                )}
              </form>
              </>
              )}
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
                  running={activeIds.includes(configGroup.id)}
                  onFront={() => bringGroup(configGroup)}
                  onClose={() => shutGroup(configGroup)}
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
                  // Las ventanas se siguen por grupo: con varios proyectos no se sabe si es este el que está abierto.
                  running={current.group.folders.length === 1 && activeIds.includes(current.group.id)}
                  onFront={() => bringGroup(current.group)}
                  onClose={() => shutGroup(current.group)}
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

                  <div className="section-pills glide" role="group" aria-label="Categorías">
                    <Glider on={section} />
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
                    <div className="view-toggle glide" role="group" aria-label="Ver proyectos como">
                      <Glider on={view} />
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
                    <div className="list" key={`${section}:${filter}:${view}`}>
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
                          running={activeIds.includes(g.id)}
                          onFront={() => bringGroup(g)}
                          onClose={() => shutGroup(g)}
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
      {connecting && (
        <ClaudeConnect onClose={() => setConnecting(false)} onChange={(s) => setClaudeConnected(s.installed)} />
      )}
    </NotchFrame>
  );
}

/** `código` en línea y bloques ``` como monoespaciado; el resto, texto tal cual. */
function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(```[\s\S]*?(?:```|$))/g).map((part, i) =>
        part.startsWith("```") ? (
          <pre key={i} className="chat-code">
            {part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}
          </pre>
        ) : (
          <span key={i}>
            {part.split(/(`[^`\n]+`)/g).map((seg, j) =>
              seg.length > 2 && seg.startsWith("`") && seg.endsWith("`") ? <code key={j}>{seg.slice(1, -1)}</code> : seg,
            )}
          </span>
        ),
      )}
    </>
  );
}

function ChatLine({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return <div className="chat-bubble-user">{item.text}</div>;
    case "text":
      return (
        <div className="chat-bubble-bot">
          <RichText text={item.text} />
        </div>
      );
    case "tool":
      return (
        <div className={item.failed ? "chat-tool failed" : "chat-tool"}>
          <span className="chat-tool-name">{item.name}</span>
          {item.detail && <span className="chat-tool-detail">{item.detail}</span>}
        </div>
      );
    case "done":
      return (
        <div className="chat-done">
          <IconCheck size={11} /> Listo{item.seconds > 0 ? ` en ${item.seconds} s` : ""}
        </div>
      );
    case "error":
      return <div className="chat-error">{item.text}</div>;
  }
}

/** La animación de Claude Code mientras trabaja: la estrellita que crece y se achica. */
const SPINNER = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
export function ClaudeSpinner() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => setI((n) => (n + 1) % SPINNER.length), 120);
    return () => window.clearInterval(t);
  }, []);
  return (
    <span className="claude-spinner" aria-hidden="true">
      {SPINNER[i]}
    </span>
  );
}

/** El mini ícono animado de la pastilla: qué está pasando, de un vistazo. */
export function NotchGlyph({ tone }: { tone: "waiting" | "done" | "working" | "running" | "idle" }) {
  switch (tone) {
    case "working":
      return <ClaudeSpinner />;
    case "idle":
      // Descanso: zetas que suben y se desvanecen.
      return (
        <span className="glyph glyph-idle" aria-label="En descanso" role="img">
          <i>z</i>
          <i>z</i>
          <i>z</i>
        </span>
      );
    case "running":
      // Un proceso corriendo: barritas que suben y bajan, como un ecualizador.
      return (
        <span className="glyph glyph-running" aria-label="Proceso corriendo" role="img">
          <i />
          <i />
          <i />
        </span>
      );
    case "waiting":
      // Pide permiso: un «!» que se sacude con un anillo que late.
      return (
        <span className="glyph glyph-waiting" aria-label="Necesita tu permiso" role="img">
          <b>!</b>
        </span>
      );
    case "done":
      // Terminó: un tilde que se dibuja.
      return (
        <span className="glyph glyph-done" aria-label="Terminó" role="img">
          <svg viewBox="0 0 16 16" fill="none">
            <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      );
  }
}
