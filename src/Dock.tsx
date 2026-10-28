import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { findIcon, gitInfo, loadStore, pickFolders, saveStore } from "./api";
import { baseName, type Target } from "./AddFolderDialog";
import { addFolders, freshPaths } from "./groups";
import { CLAUDE_LABEL, ackClaude, ago, inFolder, sessionsOf, topState, useClaudeSessions, type ClaudeSession, type ClaudeState } from "./claude";
import { IconCheck, IconChevron, IconFolderPlus, IconFront, IconMaximize, IconPin, IconPlay, IconPlus, IconSettings, IconSparkles } from "./icons";
import { focusGroup, useActiveGroups, useFrontGroup } from "./layout";
import { launchGroup, savedDockStyle, setDockStyle, setMode } from "./launch";
import { folderSummary, groupSummary } from "./status";
import { IconButton, ProjectIcon, initials } from "./ui";
import { reducedMotion } from "./motion";
import { CATEGORY_LABEL, type Category, type GitInfo, type Group, type Store, type WindowLayout } from "./types";

/**
 * closed: la ventana angosta (solo la pestaña, o solo la barra fija). open: ancha, con lugar para los nombres y el
 * panel del grupo. closing: animando la salida antes de achicar la ventana.
 */
type Phase = "closed" | "open" | "closing";

/** Proyectos que el usuario destildó en cada grupo; los nuevos quedan tildados. */
const EXCLUDED_KEY = "codehub.dock.excluded";

/** Demoras: intención al acercarse a la pestaña, gracia al salir del panel y la animación de salida. */
const HOVER_INTENT = 110;
const LEAVE_GRACE = 380;
const EXIT_MS = 190;

function readExcluded(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(EXCLUDED_KEY) ?? "{}") as Record<string, string[]>;
  } catch {
    return {};
  }
}

type RailItem = { sep: string } | Group;

/**
 * Arriba los grupos activos (con ventanas abiertas); abajo el resto: trabajo, personal y los que no tienen categoría.
 * Es una lista plana a propósito: así un grupo que se activa se mueve dentro del mismo contenedor (sin volver a
 * montarse) y se puede animar el cambio de lugar.
 */
function railItems(groups: Group[], running: string[]): RailItem[] {
  const idle = groups.filter((g) => !running.includes(g.id));
  const blocks: [string, Group[]][] = [
    ["live", groups.filter((g) => running.includes(g.id))],
    ["work", idle.filter((g) => g.category === "work")],
    ["personal", idle.filter((g) => g.category === "personal")],
    ["none", idle.filter((g) => !g.category)],
  ];
  return blocks.filter(([, list]) => list.length > 0).flatMap(([key, list]) => [{ sep: key }, ...list]);
}

/** Anima los cambios de lugar de los elementos con `data-flip` (FLIP): parten de donde estaban y se deslizan. */
function useFlip(container: React.RefObject<HTMLElement>) {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = container.current;
    // Sin la barra (plegada) no hay de dónde partir: al volver a desplegarse arranca de cero.
    if (!el) return void tops.current.clear();
    const next = new Map<string, number>();
    el.querySelectorAll<HTMLElement>("[data-flip]").forEach((item) => {
      const id = item.dataset.flip!;
      // offsetTop no incluye transformaciones: la animación de entrada de la barra no cuenta como movimiento.
      const top = item.offsetTop;
      const before = tops.current.get(id);
      next.set(id, top);
      if (before !== undefined && before !== top && !reducedMotion()) {
        item.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], {
          duration: 460,
          easing: "cubic-bezier(.2, .8, .2, 1)",
        });
      }
    });
    tops.current = next;
  });
}

export default function Dock() {
  const [bar, setBar] = useState(() => savedDockStyle() === "bar");
  const [phase, setPhase] = useState<Phase>("closed");
  const [store, setStore] = useState<Store>({ groups: [] });
  const [infos, setInfos] = useState<Record<string, GitInfo>>({});
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  const [active, setActive] = useState<{ id: string; top: number } | null>(null);
  const [excluded, setExcluded] = useState<Record<string, string[]>>(readExcluded);
  /** Carpetas elegidas con el «+», esperando a que se elija dónde agregarlas. */
  const [adding, setAdding] = useState<{ paths: string[]; top: number } | null>(null);
  /** Mientras está abierto el selector de carpetas (otra ventana), el dock no se pliega. */
  const picking = useRef(false);
  const addingRef = useRef(adding);
  addingRef.current = adding;
  const sessions = useClaudeSessions();
  const running = useActiveGroups(store.groups);
  const frontId = useFrontGroup();
  const zone = useRef<HTMLDivElement>(null);
  const railList = useRef<HTMLDivElement>(null);
  useFlip(railList);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const load = useCallback(async () => {
    const s = await loadStore();
    setStore(s);
    const paths = s.groups.flatMap((g) => g.folders.map((f) => f.path));
    Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const)).then((e) => setInfos(Object.fromEntries(e)));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Al cambiar de estilo (desde acá o desde la app), Rust ya acomodó la ventana: se arranca de cero.
  useEffect(() => {
    const un = listen<boolean>("codehub-dock-style", (e) => {
      cancel();
      setBar(e.payload);
      setActive(null);
      to("closed");
      load();
    });
    return () => {
      un.then((off) => off());
    };
  }, [load]);

  // Favicons, una sola vez por proyecto.
  useEffect(() => {
    const missing = store.groups.flatMap((g) => g.folders.map((f) => f.path)).filter((p) => !(p in icons));
    if (missing.length === 0) return;
    Promise.all(missing.map(async (p) => [p, await findIcon(p).catch(() => null)] as const)).then((entries) =>
      setIcons((prev) => ({ ...prev, ...Object.fromEntries(entries) })),
    );
  }, [store.groups, icons]);

  // Un temporizador por cosa: si uno cancelara al otro, el dock podía quedar trabado a mitad del cierre (invisible y
  // con la ventana ancha tapando clics).
  const intent = useRef<number>();
  const leaving = useRef<number>();
  const exiting = useRef<number>();
  const clear = (t: React.MutableRefObject<number | undefined>) => {
    window.clearTimeout(t.current);
    t.current = undefined;
  };
  const cancel = () => [intent, leaving, exiting].forEach(clear);

  const to = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const expand = async () => {
    clear(intent);
    if (phaseRef.current !== "closed") return;
    // Primero se agranda la ventana (transparente, no se nota) y después entra lo que se dibuja.
    phaseRef.current = "open";
    await invoke("dock_layout", { open: true });
    to("open");
    load();
  };

  const collapse = () => {
    clear(leaving);
    if (phaseRef.current !== "open" || picking.current) return;
    to("closing");
    // En la barra fija sin panel no hay nada que animar.
    const exit = bar && !active && !adding ? 0 : EXIT_MS;
    exiting.current = window.setTimeout(async () => {
      exiting.current = undefined;
      await invoke("dock_layout", { open: false });
      setActive(null);
      setAdding(null);
      to("closed");
    }, exit);
  };

  const enter = () => {
    clear(leaving);
    // Si vuelve mientras se estaba yendo, se queda.
    if (phaseRef.current === "closing") {
      clear(exiting);
      to("open");
    }
  };

  /** Pliega después de un momento, salvo que vuelva antes. Llamarla de nuevo no posterga el plazo. */
  const leaveSoon = () => {
    // Con el panel de agregar abierto no se pliega solo (se está escribiendo); sí al hacer clic afuera.
    if (leaving.current !== undefined || phaseRef.current !== "open" || picking.current || addingRef.current) return;
    leaving.current = window.setTimeout(collapse, LEAVE_GRACE);
  };

  // Afuera de la barra y el panel (lo transparente de la ventana) o afuera de la ventana: se pliega.
  useEffect(() => {
    if (phase === "closed") return;
    const onOver = (e: MouseEvent) => (zone.current?.contains(e.target as Node) ? enter() : leaveSoon());
    const onLeave = () => leaveSoon();
    document.addEventListener("mouseover", onOver);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("mouseover", onOver);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  });

  // Por las dudas: si el cursor se fue sin que la página se entere (un salto, otra ventana encima), se mira dónde
  // está de verdad.
  const hoverRef = useRef({ enter, leaveSoon });
  hoverRef.current = { enter, leaveSoon };
  useEffect(() => {
    if (phase !== "open") return;
    const win = getCurrentWindow();
    const id = window.setInterval(async () => {
      const el = zone.current;
      if (!el) return;
      const [cursor, origin, scale] = await Promise.all([cursorPosition(), win.outerPosition(), win.scaleFactor()]);
      const x = (cursor.x - origin.x) / scale;
      const y = (cursor.y - origin.y) / scale;
      const r = el.getBoundingClientRect();
      const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      if (inside) hoverRef.current.enter();
      else hoverRef.current.leaveSoon();
    }, 400);
    return () => window.clearInterval(id);
  }, [phase]);

  // Un clic en otra ventana también lo pliega.
  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;
  useEffect(() => {
    const un = getCurrentWindow().onFocusChanged(({ payload: focused }) => !focused && collapseRef.current());
    return () => {
      un.then((off) => off());
    };
  }, []);

  /** Vuelve a la app completa; con `configure`, abierta en la configuración de ese grupo. */
  const toApp = async (configure?: string) => {
    cancel();
    setActive(null);
    to("closed");
    await invoke("dock_layout", { open: false });
    if (configure) await emitTo("main", "codehub-configure", configure);
    await setMode("full");
  };

  /** El «+»: la app completa abre el selector de carpetas y, al terminar, vuelve al dock. */
  /** El «+»: elegir carpetas y, en un panel al lado, dónde agregarlas, sin salir del dock. */
  const addProject = async (button: HTMLElement) => {
    const top = button.getBoundingClientRect().top - zone.current!.getBoundingClientRect().top - 12;
    if (phaseRef.current === "closed") await expand();
    enter();
    setActive(null);
    picking.current = true;
    const paths = await pickFolders().finally(() => (picking.current = false));
    if (paths.length > 0) setAdding({ paths, top });
  };

  /** Guarda sobre lo último en disco (la app pudo haber cambiado algo) y le avisa a la app para que recargue. */
  const confirmAdd = async (target: Target, paths: string[], category?: Category) => {
    const { store: next } = addFolders(await loadStore(), target, paths, category);
    await saveStore(next);
    await emitTo("main", "codehub-store");
    setAdding(null);
    load();
  };

  const toggleGroup = async (g: Group, tile: HTMLElement) => {
    if (active?.id === g.id) return setActive(null);
    setAdding(null);
    // El panel arranca alineado con el ícono; después se acomoda para no salirse de la pantalla.
    const top = tile.getBoundingClientRect().top - zone.current!.getBoundingClientRect().top - 12;
    if (phaseRef.current === "closed") await expand();
    enter();
    setActive({ id: g.id, top });
  };

  /** Trae al frente las ventanas del grupo y se pliega para no taparlas. */
  const front = async (g: Group) => {
    setActive(null);
    await focusGroup(g, store.layout).catch(() => false);
    collapse();
  };

  const setGroupExcluded = (groupId: string, ids: string[]) =>
    setExcluded((prev) => {
      const next = { ...prev, [groupId]: ids };
      try {
        localStorage.setItem(EXCLUDED_KEY, JSON.stringify(next));
      } catch {
        // Sin almacenamiento local, la selección dura mientras el dock esté abierto.
      }
      return next;
    });

  // Lo que terminó y se vio en el panel de un grupo deja de avisar al cerrarlo.
  const latest = useRef({ store, sessions });
  latest.current = { store, sessions };
  useEffect(() => {
    const id = active?.id;
    if (!id) return;
    return () => {
      const g = latest.current.store.groups.find((x) => x.id === id);
      if (g) ackClaude(sessionsOf(g, latest.current.sessions));
    };
  }, [active?.id]);

  const group = active ? store.groups.find((g) => g.id === active.id) : undefined;
  const mine = sessions.filter((s) => store.groups.some((g) => g.folders.some((f) => inFolder(s, f))));
  // La pestaña plegada avisa si algo necesita atención (que Claude esté trabajando no hace falta avisarlo).
  const attention = topState(mine.filter((s) => s.state !== "working"));
  let i = 0;

  return (
    <div className={bar ? "dock-root bar" : "dock-root"} data-phase={phase}>
      {!bar && phase === "closed" ? (
        <button
          className="dock-handle"
          data-attention={attention ?? undefined}
          aria-label={attention ? `Mostrar CodeHub: ${CLAUDE_LABEL[attention]}` : "Mostrar CodeHub"}
          onMouseEnter={() => {
            clear(intent);
            intent.current = window.setTimeout(expand, HOVER_INTENT);
          }}
          onMouseLeave={() => clear(intent)}
          onClick={expand}
        >
          <IconChevron size={13} strokeWidth={2.5} />
        </button>
      ) : (
        <div className="dock-zone" ref={zone} onMouseEnter={bar ? expand : undefined}>
          <nav className="dock-rail" aria-label="Grupos">
            <span className="brand-mark rail-brand" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
                <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
              </svg>
            </span>
            <div className="rail-groups" ref={railList}>
              {railItems(store.groups, running).map((item) => {
                if ("sep" in item) return <span key={`sep-${item.sep}`} data-flip={`sep-${item.sep}`} className="rail-sep" aria-hidden="true" />;
                const g = item;
                const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
                const tone = groupSummary(g, infos).tone;
                const claude = topState(sessionsOf(g, sessions));
                const on = active?.id === g.id;
                const live = running.includes(g.id);
                const atFront = live && frontId === g.id;
                const name = [g.name, atFront && "al frente", claude && CLAUDE_LABEL[claude]].filter(Boolean).join(" · ");
                return (
                  <div key={g.id} data-flip={g.id} className={live ? "rail-item" : "rail-item idle"}>
                    <button
                      className={["rail-tile", on && "active", live && "running", atFront && "front"].filter(Boolean).join(" ")}
                      style={{ "--i": i++ } as CSSProperties}
                      data-name={name}
                      aria-label={name}
                      aria-pressed={on}
                      onClick={(e) => toggleGroup(g, e.currentTarget)}
                    >
                      {claude && <ClaudeGlow state={claude} />}
                      <span className="rail-face">{icon ? <img src={icon} alt="" /> : initials(g.name)}</span>
                      {(tone === "warn" || tone === "info") && <span className={`rail-badge tone-${tone}`} aria-hidden="true" />}
                    </button>
                    {live && (
                      <button className="rail-front" data-name="Traer al frente" aria-label={`Traer al frente las ventanas de ${g.name}`} onClick={() => front(g)}>
                        <IconFront size={11} strokeWidth={2.25} />
                      </button>
                    )}
                  </div>
                );
              })}
              {store.groups.length === 0 && <span className="rail-empty">Sin grupos</span>}
              <button
                className={adding ? "rail-btn rail-add active" : "rail-btn rail-add"}
                data-name="Agregar proyecto"
                aria-label="Agregar proyecto"
                onClick={(e) => addProject(e.currentTarget)}
              >
                <IconPlus size={18} />
              </button>
            </div>
            <span className="rail-sep" aria-hidden="true" />
            <button
              className={bar ? "rail-btn pinned" : "rail-btn"}
              data-name={bar ? "Ocultar automáticamente" : "Fijar como barra"}
              aria-label={bar ? "Ocultar automáticamente" : "Fijar como barra"}
              aria-pressed={bar}
              onClick={() => setDockStyle(bar ? "auto" : "bar")}
            >
              <IconPin size={16} />
            </button>
            <button className="rail-btn" data-name="Volver a la app" aria-label="Salir del modo trabajo" onClick={() => toApp()}>
              <IconMaximize size={16} />
            </button>
          </nav>

          {adding && (
            <AddPanel
              paths={adding.paths}
              top={adding.top}
              store={store}
              icons={icons}
              onConfirm={confirmAdd}
              onCancel={() => setAdding(null)}
            />
          )}
          {group && active && (
            <GroupPanel
              key={group.id}
              group={group}
              top={active.top}
              infos={infos}
              icons={icons}
              sessions={sessionsOf(group, sessions)}
              general={store.layout}
              running={running.includes(group.id)}
              onFront={() => front(group)}
              excluded={excluded[group.id] ?? []}
              onExcluded={(ids) => setGroupExcluded(group.id, ids)}
              onConfigure={() => toApp(group.id)}
              onDone={collapse}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Claude Code en el fondo del ícono (lo que queda alrededor del logo): un brillo que gira mientras trabaja, ámbar que
 * late si necesita algo y verde cuando terminó.
 */
function ClaudeGlow({ state }: { state: ClaudeState }) {
  return <span className={`claude-glow ${state}`} aria-hidden="true" />;
}

/** Alineado con el ícono que lo abrió, pero siempre dentro de la pantalla. */
function usePanelY(panel: React.RefObject<HTMLElement>, top: number, setY: (y: number) => void, deps: unknown[]) {
  useLayoutEffect(() => {
    const el = panel.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return;
    const zoneTop = parent.getBoundingClientRect().top;
    const min = 8 - zoneTop;
    const max = window.innerHeight - 8 - el.offsetHeight - zoneTop;
    setY(Math.max(min, Math.min(top, max)));
    // Las dependencias son las que cambian el alto del panel.
  }, [top, ...deps]);
}

const CATEGORIES: Category[] = ["work", "personal"];

interface AddProps {
  paths: string[];
  top: number;
  store: Store;
  icons: Record<string, string | null>;
  onConfirm: (target: Target, paths: string[], category?: Category) => Promise<void>;
  onCancel: () => void;
}

/** Dónde van las carpetas del «+»: un grupo nuevo (con su categoría), uno por carpeta o uno existente. */
function AddPanel({ paths, top, store, icons, onConfirm, onCancel }: AddProps) {
  const panel = useRef<HTMLFormElement>(null);
  const [y, setY] = useState(top);
  const fresh = freshPaths(store, paths);
  const multiple = fresh.length > 1;
  const [choice, setChoice] = useState("new");
  const [name, setName] = useState(baseName(fresh[0] ?? paths[0] ?? ""));
  const [category, setCategory] = useState<Category | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  usePanelY(panel, top, setY, [fresh.length, choice, store.groups.length]);

  const target: Target =
    choice === "new" ? { kind: "new", name: name.trim() } : choice === "each" ? { kind: "each" } : { kind: "existing", groupId: choice };
  const ok = fresh.length > 0 && (choice !== "new" || name.trim() !== "");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    await onConfirm(target, fresh, target.kind === "existing" ? undefined : category);
  };

  const option = (id: string, label: React.ReactNode, extra?: React.ReactNode) => (
    <li key={id}>
      <label className={choice === id ? "dp-row on" : "dp-row"}>
        <input type="radio" name="dock-add" className="sr-only" checked={choice === id} onChange={() => setChoice(id)} />
        <span className="dp-radio" aria-hidden="true" />
        {label}
      </label>
      {choice === id && extra}
    </li>
  );

  return (
    <form ref={panel} className="dock-panel" style={{ top: y }} aria-label="Agregar proyectos" onSubmit={submit}>
      <header className="dp-head">
        <span className="tile dp-tile dp-add-tile"><IconFolderPlus size={18} /></span>
        <div className="dp-title">
          <span className="dp-name">{paths.length === 1 ? "Agregar proyecto" : `Agregar ${paths.length} proyectos`}</span>
          <span className="dp-branch mono" title={paths.join("\n")}>{paths.map(baseName).join(", ")}</span>
        </div>
      </header>

      {fresh.length === 0 ? (
        <div className="dp-msg" role="alert">{paths.length === 1 ? "Esa carpeta ya está" : "Esas carpetas ya están"} en un grupo.</div>
      ) : (
        <ul className="dp-list" aria-label="Dónde agregarlo">
          {option(
            "new",
            <span className="dp-text"><span className="dp-row-name">{multiple ? "Un grupo nuevo con todas" : "Grupo nuevo"}</span></span>,
            <div className="dp-new">
              <input type="text" aria-label="Nombre del grupo nuevo" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              <div className="dp-cats" role="radiogroup" aria-label="Categoría">
                {CATEGORIES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={category === c}
                    className={`dp-cat cat-${c}`}
                    onClick={() => setCategory(category === c ? undefined : c)}
                  >
                    {CATEGORY_LABEL[c]}
                  </button>
                ))}
              </div>
            </div>,
          )}
          {multiple && option("each", <span className="dp-text"><span className="dp-row-name">Un grupo por carpeta</span></span>)}
          {store.groups.length > 0 && <li key="existing" className="dp-list-head dp-sub-head"><span>Agregar a un grupo</span></li>}
          {store.groups.map((g) => {
            const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
            return option(
              g.id,
              <>
                <span className="fav">{icon ? <img src={icon} alt="" /> : initials(g.name)}</span>
                <span className="dp-text">
                  <span className="dp-row-name">{g.name}</span>
                  <span className="dp-branch">{g.folders.length} {g.folders.length === 1 ? "proyecto" : "proyectos"}</span>
                </span>
              </>,
            );
          })}
        </ul>
      )}

      <div className="dp-actions">
        <button type="button" className="btn-ghost dp-front" onClick={onCancel}>Cancelar</button>
        <button type="submit" className="btn-primary dp-open" disabled={!ok || busy}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <IconPlus size={14} />}
          Agregar
        </button>
      </div>
    </form>
  );
}

interface PanelProps {
  group: Group;
  top: number;
  infos: Record<string, GitInfo>;
  icons: Record<string, string | null>;
  sessions: ClaudeSession[];
  general: WindowLayout | undefined;
  /** Si el grupo tiene ventanas abiertas. */
  running: boolean;
  onFront: () => void;
  excluded: string[];
  onExcluded: (ids: string[]) => void;
  onConfigure: () => void;
  onDone: () => void;
}

/** Acciones rápidas de un grupo: elegir qué proyectos abrir y abrirlos. */
function GroupPanel({ group, top, infos, icons, sessions, general, running, onFront, excluded, onExcluded, onConfigure, onDone }: PanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [y, setY] = useState(top);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [message, setMessage] = useState<string | null>(null);

  const selected = group.folders.filter((f) => !excluded.includes(f.id));
  const all = selected.length === group.folders.length;
  const summary = groupSummary(group, infos);

  usePanelY(panel, top, setY, [group.folders.length, message, sessions.length]);

  const toggle = (id: string) => onExcluded(excluded.includes(id) ? excluded.filter((x) => x !== id) : [...excluded, id]);

  const open = async () => {
    setState("busy");
    setMessage(null);
    const warning = await launchGroup(group, general, all ? undefined : selected.map((f) => f.id));
    if (warning) {
      setMessage(warning);
      setState("idle");
      return;
    }
    setState("done");
    setTimeout(onDone, 650);
  };

  return (
    <div ref={panel} className="dock-panel" style={{ top: y }} role="dialog" aria-label={`Abrir ${group.name}`}>
      <header className="dp-head">
        <span className="tile dp-tile">
          {(() => {
            const icon = group.folders.map((f) => icons[f.path]).find(Boolean);
            return icon ? <img src={icon} alt="" /> : initials(group.name);
          })()}
        </span>
        <div className="dp-title">
          <span className="dp-name">{group.name}</span>
          <span className={`dp-sub tone-${summary.tone}`}>
            <span className="dot" aria-hidden="true" />
            {summary.label}
            {group.category && <span className="muted"> · {CATEGORY_LABEL[group.category]}</span>}
          </span>
        </div>
        <IconButton label={`Configurar ${group.name}`} tip="Configurar" className="spin" onClick={onConfigure}>
          <IconSettings />
        </IconButton>
      </header>

      {sessions.length > 0 && (
        <ul className="dp-claude" aria-label="Claude Code">
          {[...sessions].sort((a, b) => b.at - a.at).map((s) => (
            <li key={s.id} className={`dp-claude-row ${s.state}`}>
              <span className="dp-claude-icon">
                <IconSparkles size={14} />
              </span>
              <span className="dp-text">
                <span className="dp-row-name">{CLAUDE_LABEL[s.state]}</span>
                <span className="dp-branch">
                  {group.folders.find((f) => inFolder(s, f))?.name} · {ago(s.at)}
                </span>
              </span>
              {s.state === "working" && <span className="spinner dark" aria-hidden="true" />}
            </li>
          ))}
        </ul>
      )}

      {group.folders.length === 0 ? (
        <p className="muted small dp-empty">Este grupo no tiene proyectos.</p>
      ) : (
        <>
          <div className="dp-list-head">
            <span>Proyectos</span>
            <button className="dp-all" onClick={() => onExcluded(all ? group.folders.map((f) => f.id) : [])}>
              {all ? "Ninguno" : "Todos"}
            </button>
          </div>
          <ul className="dp-list">
            {group.folders.map((f, n) => {
              const on = !excluded.includes(f.id);
              const info = infos[f.path];
              const s = folderSummary(info);
              return (
                <li key={f.id} style={{ "--i": n } as CSSProperties}>
                  <label className={on ? "dp-row on" : "dp-row"}>
                    <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(f.id)} />
                    <span className="dp-check" aria-hidden="true">{on && <IconCheck size={12} strokeWidth={3} />}</span>
                    <ProjectIcon folder={f} icon={icons[f.path]} />
                    <span className="dp-text">
                      <span className="dp-row-name">{f.name}</span>
                      <span className="dp-branch mono">{info?.isRepo ? info.branch : "sin git"}</span>
                    </span>
                    <span className={`tone-${s.tone}`} title={s.label}>
                      <span className="dot" aria-hidden="true" />
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {message && <div className="dp-msg" role="alert">{message}</div>}

      <div className="dp-actions">
        {running && (
          <button className="btn-ghost dp-front" onClick={onFront}>
            <IconFront size={14} />
            Al frente
          </button>
        )}
        <button className={state === "done" ? "btn-primary dp-open done" : "btn-primary dp-open"} disabled={selected.length === 0 || state !== "idle"} onClick={open}>
          {state === "busy" ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Abriendo…
            </>
          ) : state === "done" ? (
            <>
              <IconCheck size={15} strokeWidth={2.5} />
              Abierto
            </>
          ) : (
            <>
              <IconPlay size={14} />
              {all ? "Abrir grupo" : `Abrir ${selected.length} de ${group.folders.length}`}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
