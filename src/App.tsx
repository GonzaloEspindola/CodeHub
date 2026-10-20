import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { findIcon, gitInfo, loadStore, pickFolders, runActions, saveStore, type ActionSpec } from "./api";
import AddFolderDialog, { baseName, type Target } from "./AddFolderDialog";
import GroupPanel, { type Summary } from "./GroupPanel";
import {
  defaultActions,
  defaultAutomation,
  getAutomation,
  terminalTitle,
  type ActionCfg,
  type Automation,
  type Folder,
  type GitInfo,
  type Group,
  type Store,
} from "./types";

type Tab = "todos" | "pendientes";

interface Pending {
  paths: string[];
  defaultGroupId?: string;
}

const initials = (name: string) =>
  name
    .split(/[\s_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

function folderSummary(info?: GitInfo): Summary {
  if (!info) return { label: "…", tone: "none" };
  if (!info.isRepo) return { label: "sin git", tone: "none" };
  if (info.changes > 0) return { label: `${info.changes} ${info.changes === 1 ? "cambio" : "cambios"}`, tone: "warn" };
  if (info.ahead > 0) return { label: `${info.ahead} sin push`, tone: "info" };
  return { label: "limpio", tone: "ok" };
}

function groupSummary(group: Group, infos: Record<string, GitInfo>): Summary {
  let changes = 0;
  let ahead = 0;
  for (const f of group.folders) {
    const i = infos[f.path];
    if (i?.isRepo) {
      changes += i.changes;
      ahead += i.ahead;
    }
  }
  if (changes > 0) return { label: `${changes} ${changes === 1 ? "cambio" : "cambios"}`, tone: "warn" };
  if (ahead > 0) return { label: `${ahead} sin push`, tone: "info" };
  if (group.folders.length === 0) return { label: "vacío", tone: "none" };
  return { label: "limpio", tone: "ok" };
}

function groupBranch(group: Group, infos: Record<string, GitInfo>): string {
  if (group.folders.length === 0) return "Sin carpetas";
  const repos = group.folders.filter((f) => infos[f.path]?.isRepo);
  if (repos.length === 0) return `${group.folders.length} ${group.folders.length === 1 ? "carpeta" : "carpetas"}`;
  const main = repos.find((f) => (infos[f.path]?.changes ?? 0) > 0) ?? repos[0]!;
  const extra = group.folders.length - 1;
  return infos[main.path]!.branch + (extra > 0 ? `  +${extra}` : "");
}

export default function App() {
  const [store, setStore] = useState<Store>({ groups: [] });
  const [loaded, setLoaded] = useState(false);
  const [infos, setInfos] = useState<Record<string, GitInfo>>({});
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  const [tab, setTab] = useState<Tab>("todos");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (s: Store) => {
    const paths = s.groups.flatMap((g) => g.folders.map((f) => f.path));
    const entries = await Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const));
    setInfos(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    loadStore().then((s) => {
      setStore(s);
      setLoaded(true);
      refresh(s);
    });
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => refresh(store);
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

  // Busca el favicon de cada carpeta una sola vez.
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
    refresh(next);
  };

  const startAdd = async (defaultGroupId?: string) => {
    const paths = await pickFolders();
    if (paths.length > 0) setPending({ paths, defaultGroupId });
  };

  const confirmAdd = (target: Target, paths: string[]) => {
    const folders: Folder[] = paths.map((path) => ({ id: crypto.randomUUID(), name: baseName(path), path }));
    const newGroup = (name: string, fs: Folder[]): Group => {
      const group: Group = { id: crypto.randomUUID(), name, folders: fs };
      group.automation = defaultAutomation(group);
      return group;
    };
    if (target.kind === "existing") {
      commit({
        groups: store.groups.map((g) => {
          if (g.id !== target.groupId) return g;
          const a = getAutomation(g);
          return {
            ...g,
            folders: [...g.folders, ...folders],
            automation: { ...a, actions: [...a.actions, ...folders.flatMap(defaultActions)] },
          };
        }),
      });
      setOpen(target.groupId);
    } else {
      const added =
        target.kind === "new" ? [newGroup(target.name, folders)] : folders.map((f) => newGroup(f.name, [f]));
      commit({ groups: [...store.groups, ...added] });
      setOpen(added.length === 1 ? added[0]!.id : null);
    }
    setPending(null);
  };

  // La automatización no cambia el estado de git, así que se guarda sin volver a consultarlo.
  const updateAutomation = (groupId: string, automation: Automation) => {
    const next = { groups: store.groups.map((g) => (g.id === groupId ? { ...g, automation } : g)) };
    setStore(next);
    saveStore(next);
  };

  const run = async (group: Group, actions: ActionCfg[]) => {
    const specs: ActionSpec[] = actions.flatMap((a) => {
      const folder = group.folders.find((f) => f.id === a.folderId);
      if (!folder) return [];
      return [{
        kind: a.kind,
        name: a.kind === "terminal" ? terminalTitle(group, a) : a.name.trim() || folder.name,
        cwd: folder.path,
        command: a.command,
        host: a.host,
      }];
    });
    if (specs.length === 0) {
      setError(`No hay acciones activas para abrir en «${group.name}».`);
      return;
    }
    try {
      const warnings = await runActions(specs, {
        id: group.id,
        name: group.name,
        join: getAutomation(group).joinFolders !== false,
      });
      setError(warnings.length > 0 ? warnings.join(" ") : null);
    } catch (e) {
      setError(String(e));
    }
  };

  /** Abre el grupo completo, o solo una de sus carpetas: ejecuta sus acciones activas. */
  const openGroup = (group: Group, onlyFolderId?: string) =>
    run(
      group,
      getAutomation(group).actions.filter((a) => a.enabled && (!onlyFolderId || a.folderId === onlyFolderId)),
    );

  const removeFolder = (groupId: string, folderId: string) =>
    commit({
      groups: store.groups.map((g) => {
        if (g.id !== groupId) return g;
        const a = getAutomation(g);
        return {
          ...g,
          folders: g.folders.filter((f) => f.id !== folderId),
          automation: { ...a, actions: a.actions.filter((x) => x.folderId !== folderId) },
        };
      }),
    });

  const removeGroup = async (group: Group) => {
    const ok = await ask(`Se quitará «${group.name}» de CodeHub. Las carpetas no se borran del disco.`, {
      title: "Quitar grupo",
      kind: "warning",
      okLabel: "Quitar",
      cancelLabel: "Cancelar",
    });
    if (ok) commit({ groups: store.groups.filter((g) => g.id !== group.id) });
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return store.groups.filter((g) => {
      if (q && !g.name.toLowerCase().includes(q)) return false;
      if (tab === "pendientes") return ["warn", "info"].includes(groupSummary(g, infos).tone);
      return true;
    });
  }, [store.groups, query, tab, infos]);

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Secciones">
        <div className="brand">CodeHub</div>
        <a href="#" className="nav-item active" aria-current="page">Proyectos</a>
      </nav>

      <main className="main">
        <div className="head">
          <h1>Proyectos</h1>
          <div className="head-tools">
            <label className="sr-only" htmlFor="buscar">Buscar proyecto</label>
            <input id="buscar" className="search" type="text" placeholder="Buscar" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button className="btn-primary" onClick={() => startAdd()}>Nuevo</button>
          </div>
        </div>

        {error && (
          <div className="notice" role="alert">
            {error} <button className="link" onClick={() => setError(null)}>Cerrar</button>
          </div>
        )}

        <div className="tabs" role="tablist">
          {(["todos", "pendientes"] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "tab active" : "tab"} onClick={() => setTab(t)}>
              {t === "todos" ? "Todos" : "Con pendientes"}
            </button>
          ))}
        </div>

        {loaded && store.groups.length === 0 ? (
          <div className="empty">
            <p>Todavía no agregaste ningún proyecto.</p>
            <button className="btn-primary" onClick={() => startAdd()}>Elegir una carpeta</button>
          </div>
        ) : (
          <div className="list">
            {visible.map((g) => {
              const sum = groupSummary(g, infos);
              const expanded = open === g.id;
              const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
              return (
                <section key={g.id} className="row-wrap">
                  <div className="row-line">
                    <button className="row" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : g.id)}>
                      <span className="tile">{icon ? <img src={icon} alt="" /> : initials(g.name)}</span>
                      <span className="row-name">
                        <span className="row-title">{g.name}</span>
                        <span className="muted small">{g.folders.length} {g.folders.length === 1 ? "carpeta" : "carpetas"}</span>
                      </span>
                      <span className="row-branch mono">{groupBranch(g, infos)}</span>
                      <span className={`row-status tone-${sum.tone}`}>
                        <span className="dot" aria-hidden="true" />
                        {sum.label}
                      </span>
                    </button>
                    <button className="btn-secondary" onClick={() => openGroup(g)} aria-label={`Abrir ${g.name}`}>Abrir</button>
                  </div>

                  {expanded && (
                    <GroupPanel
                      group={g}
                      automation={getAutomation(g)}
                      infos={infos}
                      icons={icons}
                      summarize={folderSummary}
                      onAutomation={(a) => updateAutomation(g.id, a)}
                      onRunAction={(a) => run(g, [a])}
                      onOpenFolder={(fid) => openGroup(g, fid)}
                      onRemoveFolder={(fid) => removeFolder(g.id, fid)}
                      onAddFolder={() => startAdd(g.id)}
                      onRemoveGroup={() => removeGroup(g)}
                    />
                  )}
                </section>
              );
            })}
            {loaded && visible.length === 0 && <p className="muted empty-inline">No hay proyectos que coincidan.</p>}
          </div>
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
    </div>
  );
}
