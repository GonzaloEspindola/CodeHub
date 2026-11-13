import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { STORE_CHANGED, findIcon, loadStore, openFolder, pickFolders, saveStore } from "./api";
import { baseName, type Target } from "./AddFolderDialog";
import { addFolders, freshPaths } from "./groups";
import { CLAUDE_LABEL, ackClaude, ago, inFolder, sessionsOf, topState, useClaudeSessions, type ClaudeSession, type ClaudeState } from "./claude";
import {
  IconCheck,
  IconChevron,
  IconCode,
  IconDownload,
  IconFolder,
  IconFolderPlus,
  IconFront,
  IconGlobe,
  IconList,
  IconMaximize,
  IconNotes,
  IconPin,
  IconPlay,
  IconPlus,
  IconSettings,
  IconSparkles,
  IconTerminal,
  IconX,
} from "./icons";
import { closeGroup, focusGroup, useActiveGroups, useFrontGroup } from "./layout";
import { launch, launchGroup, savedDockEdge, savedDockStyle, setDockStyle, showApp, type DockEdge } from "./launch";
import type { Tab } from "./ProjectDetail";
import { taskCount, taskLabel, taskTone } from "./status";
import { ProjectIcon, initials } from "./ui";
import { reducedMotion } from "./motion";
import { useUpdate } from "./update";
import { CATEGORY_LABEL, getAutomation, newTask, type ActionKind, type Category, type Group, type Store, type WindowLayout } from "./types";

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
/** Moverse más que esto con el botón apretado sobre un ícono empieza a arrastrarlo (y ya no es un clic). */
const DRAG_SLOP = 5;

function readExcluded(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(EXCLUDED_KEY) ?? "{}") as Record<string, string[]>;
  } catch {
    return {};
  }
}

/** Un ícono que se está arrastrando para cambiarlo de lugar. Las posiciones son sobre el eje de la barra. */
interface Drag {
  id: string;
  from: number;
  to: number;
  /** Dónde se apretó el botón. */
  start: number;
  delta: number;
  /** El centro de cada lugar de la lista, medido al empezar. */
  slots: number[];
  moved: boolean;
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Los grupos en el orden de `ids`; los que no estén (por ejemplo, recién agregados en la app) quedan al final. */
function orderBy(groups: Group[], ids: string[]): Group[] {
  const rank = (g: Group, i: number) => {
    const at = ids.indexOf(g.id);
    return at >= 0 ? at : ids.length + i;
  };
  return groups.map((g, i) => [rank(g, i), g] as const).sort((a, b) => a[0] - b[0]).map(([, g]) => g);
}

/**
 * Anima los cambios de lugar de los elementos con `data-flip` (FLIP): parten de donde estaban y se deslizan. Solo
 * mide cuando cambian `deps` (el orden), no en cada render: leer posiciones obliga al navegador a recalcular el layout.
 */
function useFlip(container: React.RefObject<HTMLElement>, row: boolean, skip: React.MutableRefObject<boolean>, deps: unknown[]) {
  const spots = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = container.current;
    // Sin la barra (plegada) no hay de dónde partir: al volver a desplegarse arranca de cero.
    if (!el) return void spots.current.clear();
    // Al soltar un arrastre los íconos ya se ven en su lugar nuevo: solo se toma nota.
    const animate = !skip.current && !reducedMotion();
    skip.current = false;
    const next = new Map<string, number>();
    el.querySelectorAll<HTMLElement>("[data-flip]").forEach((item) => {
      const id = item.dataset.flip!;
      // offsetTop/offsetLeft no incluyen transformaciones: la entrada de la barra no cuenta como movimiento.
      const at = row ? item.offsetLeft : item.offsetTop;
      const before = spots.current.get(id);
      next.set(id, at);
      if (animate && before !== undefined && before !== at) {
        const from = row ? `translateX(${before - at}px)` : `translateY(${before - at}px)`;
        item.animate([{ transform: from }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2, .8, .2, 1)" });
      }
    });
    spots.current = next;
  }, deps);
}

/** Lo mínimo para mostrar el nombre de algo de la barra. */
interface Tip {
  text: string;
  x: number;
  y: number;
}

export default function Dock() {
  const [bar, setBar] = useState(() => savedDockStyle() === "bar");
  const [edge, setEdge] = useState<DockEdge>(savedDockEdge);
  const row = edge === "top" || edge === "bottom";
  const [phase, setPhase] = useState<Phase>("closed");
  const [store, setStore] = useState<Store>({ groups: [] });
  const [icons, setIcons] = useState<Record<string, string | null>>({});
  /** El grupo cuyo panel está abierto. */
  const [active, setActive] = useState<string | null>(null);
  const [excluded, setExcluded] = useState<Record<string, string[]>>(readExcluded);
  /** Carpetas elegidas con el «+», esperando a que se elija dónde agregarlas. */
  const [adding, setAdding] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  /** Mientras está abierto el selector de carpetas (otra ventana), el dock no se pliega. */
  const picking = useRef(false);
  const addingRef = useRef(adding);
  addingRef.current = adding;
  const dragRef = useRef<Drag | null>(null);
  /** Al soltar un arrastre, el navegador igual dispara el clic: se ignora. */
  const swallowClick = useRef(false);
  const sessions = useClaudeSessions();
  const running = useActiveGroups(store.groups);
  const frontId = useFrontGroup();
  const update = useUpdate();
  const zone = useRef<HTMLDivElement>(null);
  const railList = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  // Mientras se arrastra, el DOM no se reordena: si React moviera el ícono arrastrado, el navegador le quitaría la
  // captura del puntero y el arrastre se cortaría. Los demás se corren con transform para dejarle lugar.
  const groups = store.groups;
  const skipFlip = useRef(false);
  /** Mientras se acomoda lo soltado, sin transiciones (si no, los íconos volverían a deslizarse desde el corrimiento). */
  const [dropping, setDropping] = useState(false);
  useFlip(railList, row, skipFlip, [groups.map((g) => g.id).join(), row, phase === "closed"]);

  /** Cuánto se corre cada ícono mientras se arrastra otro. */
  const shiftOf = (index: number, id: string): number => {
    if (!drag?.moved) return 0;
    const { from, to, slots } = drag;
    if (id === drag.id) return drag.delta;
    if (from < to && index > from && index <= to) return slots[index - 1] - slots[index];
    if (to < from && index >= to && index < from) return slots[index + 1] - slots[index];
    return 0;
  };

  const load = useCallback(async () => setStore(await loadStore()), []);

  useEffect(() => {
    load();
  }, [load]);

  // Alguien guardó algo (la app, o el archivo cambió desde afuera): la barra se pone al día. No hace falta volver a
  // leer al desplegarse.
  useEffect(() => {
    const un = listen<string>(STORE_CHANGED, (e) => e.payload !== "dock" && load());
    return () => {
      un.then((off) => off());
    };
  }, [load]);

  // Al cambiar de estilo o de borde, Rust ya acomodó la ventana: se arranca de cero.
  useEffect(() => {
    const un = listen<{ bar: boolean; edge: DockEdge }>("codehub-dock-style", (e) => {
      // Si lo activó alguien que no sabía lo elegido (el ícono de la bandeja recién iniciada), se corrige.
      const want = { bar: savedDockStyle() === "bar", edge: savedDockEdge() };
      if (want.bar !== e.payload.bar || want.edge !== e.payload.edge) {
        invoke("set_mode", { mode: "work", ...want, hideApp: false }).catch(() => {});
        return;
      }
      cancel();
      setBar(e.payload.bar);
      setEdge(e.payload.edge);
      setActive(null);
      setAdding(null);
      setTip(null);
      to("closed");
    });
    return () => {
      un.then((off) => off());
    };
  }, []);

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
  };

  const collapse = () => {
    clear(leaving);
    if (phaseRef.current !== "open" || picking.current || dragRef.current) return;
    to("closing");
    setTip(null);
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
    if (leaving.current !== undefined || phaseRef.current !== "open" || picking.current || addingRef.current || dragRef.current) return;
    leaving.current = window.setTimeout(collapse, LEAVE_GRACE);
  };

  const hoverRef = useRef({ enter, leaveSoon });
  hoverRef.current = { enter, leaveSoon };

  // Afuera de la barra y el panel (lo transparente de la ventana) o afuera de la ventana: se pliega.
  useEffect(() => {
    if (phase === "closed") return;
    const onOver = (e: MouseEvent) => (zone.current?.contains(e.target as Node) ? hoverRef.current.enter() : hoverRef.current.leaveSoon());
    const onLeave = () => hoverRef.current.leaveSoon();
    document.addEventListener("mouseover", onOver);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("mouseover", onOver);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, [phase]);

  // Por las dudas: si el cursor se fue sin que la página se entere (un salto, otra ventana encima), se mira dónde
  // está de verdad. Una sola consulta a Rust por vuelta.
  useEffect(() => {
    if (phase !== "open") return;
    const id = window.setInterval(async () => {
      const el = zone.current;
      if (!el || dragRef.current) return;
      const at = await invoke<[number, number] | null>("dock_cursor").catch(() => null);
      if (!at) return;
      const [x, y] = at;
      // La barra y los paneles al lado (que quedan fuera del recuadro de la barra).
      const boxes = [el, ...el.querySelectorAll<HTMLElement>(".dock-panel")].map((b) => b.getBoundingClientRect());
      const inside = boxes.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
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

  // Escape cierra el panel (y si no hay, pliega).
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (activeRef.current || addingRef.current) {
        setActive(null);
        setAdding(null);
      } else collapseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Cierra el dock y abre la app completa; con `then`, le pide algo (mostrar un grupo, un proyecto). */
  const toApp = async (then?: () => Promise<void>) => {
    cancel();
    setActive(null);
    to("closed");
    await invoke("dock_layout", { open: false });
    if (then) await then();
    await showApp();
  };

  /** Abre la app completa en una pestaña de un proyecto (y en una tarea, si se eligió una). */
  const openInApp = (groupId: string, folderId: string, tab: Tab, taskId?: string) =>
    toApp(() => emitTo("main", "codehub-open-tasks", { groupId, folderId, taskId, tab }));

  /** El «+»: elegir carpetas y, en un panel al lado, dónde agregarlas, sin salir del dock. */
  const addProject = async () => {
    if (phaseRef.current === "closed") await expand();
    enter();
    setActive(null);
    setTip(null);
    picking.current = true;
    const paths = await pickFolders().finally(() => (picking.current = false));
    if (paths.length > 0) setAdding(paths);
  };

  /** Guarda sobre lo último en disco (la app pudo haber cambiado algo) y le avisa a la app para que recargue. */
  const confirmAdd = async (target: Target, paths: string[], category?: Category) => {
    const { store: next } = addFolders(await loadStore(), target, paths, category);
    setStore(next);
    await saveStore(next);
    setAdding(null);
  };

  const openPanel = async (g: Group) => {
    setAdding(null);
    setTip(null);
    if (phaseRef.current === "closed") await expand();
    enter();
    setActive(g.id);
  };

  const toggleGroup = (g: Group) => (active === g.id ? setActive(null) : openPanel(g));

  /** Trae al frente las ventanas del grupo y se pliega para no taparlas. */
  const front = async (g: Group) => {
    setActive(null);
    await focusGroup(g, store.layout).catch(() => false);
    collapse();
  };

  /** Guarda el orden nuevo sobre lo último en disco; la app lo toma del mismo archivo. */
  const saveOrder = async (ids: string[]) => {
    const latest = await loadStore();
    await saveStore({ ...latest, groups: orderBy(latest.groups, ids) });
  };

  // Arrastrar un ícono por la barra lo cambia de lugar.
  const along = (e: { clientX: number; clientY: number }) => (row ? e.clientX : e.clientY);
  const onTileDown = (e: React.PointerEvent<HTMLButtonElement>, index: number, id: string) => {
    if (e.button !== 0 || !railList.current) return;
    const slots = [...railList.current.querySelectorAll<HTMLElement>("[data-tile]")].map((t) => {
      const r = t.getBoundingClientRect();
      return row ? r.left + r.width / 2 : r.top + r.height / 2;
    });
    dragRef.current = { id, from: index, to: index, start: along(e), delta: 0, slots, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onTileMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const delta = along(e) - d.start;
    if (!d.moved && Math.abs(delta) < DRAG_SLOP) return;
    // El lugar más cercano a donde está ahora el centro del ícono.
    const at = d.slots[d.from] + delta;
    const to = d.slots.reduce((best, s, i) => (Math.abs(s - at) < Math.abs(d.slots[best] - at) ? i : best), 0);
    if (!d.moved) {
      setActive(null);
      setTip(null);
    }
    const next = { ...d, delta, to, moved: true };
    dragRef.current = next;
    setDrag(next);
  };
  const onTileUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d?.moved) {
      setDrag(null);
      return;
    }
    // El clic llega justo después del pointerup; si no llega, no tiene que tragarse el próximo.
    swallowClick.current = true;
    window.setTimeout(() => (swallowClick.current = false), 0);
    const ids = moveItem(store.groups, d.from, d.to).map((g) => g.id);
    // En un solo paso: el orden nuevo en el DOM, sin corrimientos ni transiciones (ya se ven en su lugar).
    skipFlip.current = true;
    flushSync(() => {
      setDrag(null);
      setDropping(true);
      if (d.to !== d.from) setStore((s) => ({ ...s, groups: orderBy(s.groups, ids) }));
    });
    // Lo soltado se desliza desde donde quedó el puntero hasta su lugar.
    const item = railList.current?.querySelector<HTMLElement>(`[data-flip="${d.id}"]`);
    const rest = d.delta - (d.slots[d.to] - d.slots[d.from]);
    if (item && rest !== 0 && !reducedMotion()) {
      item.animate([{ transform: row ? `translateX(${rest}px)` : `translateY(${rest}px)` }, { transform: "none" }], {
        duration: 200,
        easing: "cubic-bezier(.2, .8, .2, 1)",
      });
    }
    requestAnimationFrame(() => setDropping(false));
    if (d.to !== d.from) saveOrder(ids).catch((e) => console.warn(`No se pudo guardar el orden: ${e}`));
  };

  const onTileClick = (e: React.MouseEvent, g: Group) => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    // Doble clic en uno abierto: directo al frente.
    if (e.detail === 2) {
      if (running.includes(g.id)) front(g);
      return;
    }
    toggleGroup(g);
  };

  /** El nombre de algo de la barra, del lado de adentro de la pantalla. */
  const showTip = (text: string, el: HTMLElement) => {
    const z = zone.current?.getBoundingClientRect();
    if (!z || dragRef.current) return;
    const r = el.getBoundingClientRect();
    const gap = 12;
    const midX = r.left + r.width / 2 - z.left;
    const midY = r.top + r.height / 2 - z.top;
    const at =
      edge === "left" ? { x: r.right - z.left + gap, y: midY }
      : edge === "right" ? { x: r.left - z.left - gap, y: midY }
      : edge === "top" ? { x: midX, y: r.bottom - z.top + gap }
      : { x: midX, y: r.top - z.top - gap };
    setTip({ text, ...at });
  };
  const tipFor = (text: string) => ({
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => showTip(text, e.currentTarget),
    onPointerLeave: () => setTip(null),
  });

  // El grupo que estuvo al frente antes del actual, para ir y volver entre dos proyectos con Ctrl+Alt+0.
  const frontNow = useRef<string | null>(null);
  const frontBefore = useRef<string | null>(null);
  useEffect(() => {
    if (!frontId || frontId === frontNow.current) return;
    frontBefore.current = frontNow.current;
    frontNow.current = frontId;
  }, [frontId]);

  /** Abre el grupo con los proyectos marcados, sin pasar por el panel. */
  const openDirect = async (g: Group) => {
    const ex = excluded[g.id] ?? [];
    const ids = g.folders.filter((f) => !ex.includes(f.id)).map((f) => f.id);
    if (ids.length === 0) return;
    const warning = await launchGroup(g, store.layout, ids.length === g.folders.length ? undefined : ids);
    if (warning) console.warn(`Ctrl+Alt: ${warning}`);
  };

  // Atajos globales (los registra Rust): Ctrl+Alt+N es el grupo N de la barra (si está abierto, lo trae al frente; si
  // no, lo abre). Ctrl+Alt+0, el que estuvo al frente antes.
  const hotkey = useRef<(n: number) => void>(() => {});
  hotkey.current = (n) => {
    const live = store.groups.filter((g) => running.includes(g.id));
    if (n === 0) {
      const g = live.find((x) => x.id === frontBefore.current) ?? live.find((x) => x.id !== frontNow.current);
      if (g) front(g);
      return;
    }
    const g = store.groups[n - 1];
    if (!g) return;
    if (running.includes(g.id)) front(g);
    else openDirect(g);
  };
  useEffect(() => {
    const un = listen<number>("codehub-hotkey", (e) => hotkey.current(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);

  /** Agrega una tarea pendiente desde el panel, sobre lo último en disco. */
  const addTask = async (folderId: string, title: string) => {
    const s = await loadStore();
    const next = {
      ...s,
      groups: s.groups.map((g) => ({
        ...g,
        folders: g.folders.map((f) => (f.id === folderId ? { ...f, tasks: [...(f.tasks ?? []), newTask(title)] } : f)),
      })),
    };
    setStore(next);
    await saveStore(next);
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
    const id = active;
    if (!id) return;
    return () => {
      const g = latest.current.store.groups.find((x) => x.id === id);
      if (g) ackClaude(sessionsOf(g, latest.current.sessions));
    };
  }, [active]);

  const group = active ? store.groups.find((g) => g.id === active) : undefined;
  const mine = sessions.filter((s) => store.groups.some((g) => g.folders.some((f) => inFolder(s, f))));
  // La pestaña plegada avisa si algo necesita atención (que Claude esté trabajando no hace falta avisarlo).
  const attention = topState(mine.filter((s) => s.state !== "working"));

  return (
    <div className={bar ? "dock-root bar" : "dock-root"} data-phase={phase} data-edge={edge} data-dragging={drag?.moved || undefined} data-dropping={dropping || undefined}>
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
            <div className="rail-groups" ref={railList} role="list">
              {groups.map((g, index) => {
                const icon = g.folders.map((f) => icons[f.path]).find(Boolean);
                const tasks = taskCount(g.folders);
                const tone = taskTone(tasks);
                const claude = topState(sessionsOf(g, sessions));
                const on = active === g.id;
                const live = running.includes(g.id);
                const atFront = live && frontId === g.id;
                const slot = store.groups.indexOf(g) + 1;
                const key = slot <= 9 && `Ctrl+Alt+${slot}`;
                const state = atFront ? "al frente" : live ? "abierto" : null;
                const name = [g.name, state, taskLabel(tasks), claude && CLAUDE_LABEL[claude], key].filter(Boolean).join(" · ");
                const dragging = drag?.moved && drag.id === g.id;
                const shift = shiftOf(index, g.id);
                return (
                  <div
                    key={g.id}
                    role="listitem"
                    data-flip={g.id}
                    className={["rail-item", live && "live", atFront && "front", on && "on", dragging && "dragging"].filter(Boolean).join(" ")}
                    style={shift ? { transform: row ? `translateX(${shift}px)` : `translateY(${shift}px)` } : undefined}
                  >
                    <button
                      data-tile={g.id}
                      className={["rail-tile", on && "active", tone && "has-tasks"].filter(Boolean).join(" ")}
                      style={{ "--i": index } as CSSProperties}
                      aria-label={`${name}. Arrastrá para cambiarlo de lugar.`}
                      aria-pressed={on}
                      onPointerEnter={(e) => !on && showTip(name, e.currentTarget)}
                      onPointerLeave={() => setTip(null)}
                      onPointerDown={(e) => onTileDown(e, index, g.id)}
                      onPointerMove={onTileMove}
                      onPointerUp={onTileUp}
                      onPointerCancel={onTileUp}
                      onLostPointerCapture={onTileUp}
                      onClick={(e) => onTileClick(e, g)}
                    >
                      {claude && <ClaudeGlow state={claude} />}
                      <span className="rail-face">{icon ? <img src={icon} alt="" draggable={false} /> : initials(g.name)}</span>
                      {tone && <TaskFoot open={tasks.todo + tasks.doing} tone={tone} />}
                      {slot <= 9 && <span className="rail-key" aria-hidden="true">{slot}</span>}
                    </button>
                  </div>
                );
              })}
              {store.groups.length === 0 && <span className="rail-empty">Sin grupos</span>}
              <button
                data-anchor="add"
                className={adding ? "rail-btn rail-add active" : "rail-btn rail-add"}
                aria-label="Agregar proyecto"
                {...tipFor("Agregar proyecto")}
                onClick={addProject}
              >
                <IconPlus size={18} />
              </button>
            </div>
            <span className="rail-sep" aria-hidden="true" />
            {update.info && (
              <button
                className="rail-btn rail-update"
                aria-label={`Actualizar a la versión ${update.info.version}`}
                {...tipFor(update.error ?? (update.installing ? "Actualizando…" : `Actualizar a la versión ${update.info.version}`))}
                disabled={update.installing}
                onClick={update.install}
              >
                {update.installing ? <span className="spinner dark" aria-hidden="true" /> : <IconDownload size={16} />}
              </button>
            )}
            <button
              className={bar ? "rail-btn pinned" : "rail-btn"}
              aria-label={bar ? "Ocultar automáticamente" : "Fijar como barra"}
              aria-pressed={bar}
              {...tipFor(bar ? "Ocultar automáticamente" : "Fijar como barra")}
              onClick={() => setDockStyle(bar ? "auto" : "bar")}
            >
              <IconPin size={16} />
            </button>
            <button className="rail-btn" aria-label="Abrir la app completa" {...tipFor("Abrir CodeHub")} onClick={() => toApp()}>
              <IconMaximize size={16} />
            </button>
          </nav>

          {tip && !drag?.moved && phase === "open" && (
            <span key={tip.text} className="rail-tip" style={{ left: tip.x, top: tip.y }} aria-hidden="true">
              {tip.text}
            </span>
          )}

          {adding && (
            <AddPanel row={row} paths={adding} store={store} icons={icons} onConfirm={confirmAdd} onCancel={() => setAdding(null)} />
          )}
          {group && (
            <GroupPanel
              key={group.id}
              group={group}
              row={row}
              slot={store.groups.indexOf(group) + 1}
              icons={icons}
              sessions={sessionsOf(group, sessions)}
              general={store.layout}
              running={running.includes(group.id)}
              onFront={() => front(group)}
              excluded={excluded[group.id] ?? []}
              onExcluded={(ids) => setGroupExcluded(group.id, ids)}
              onConfigure={() => toApp(() => emitTo("main", "codehub-configure", group.id))}
              onOpenApp={(folderId, tab, taskId) => openInApp(group.id, folderId, tab, taskId)}
              onAddTask={addTask}
              onClose={async () => {
                setActive(null);
                await closeGroup(group).catch(() => 0);
                collapse();
              }}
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

/** Pie del ícono con las tareas abiertas: azul si hay algo en curso, ámbar si solo hay pendientes. */
function TaskFoot({ open, tone }: { open: number; tone: "doing" | "todo" }) {
  return (
    <span className={`rail-tasks tasks-${tone}`} aria-hidden="true">
      {open} {open === 1 ? "tarea" : "tareas"}
    </span>
  );
}

/**
 * Ubica un panel junto al ícono `anchor` de la barra (al lado si la barra es una columna; debajo o encima si es una
 * fila), sin salirse de la pantalla. Se mide antes de pintar, así no salta.
 */
function usePanelPos(panel: React.RefObject<HTMLElement>, anchor: string, row: boolean, deps: unknown[]): CSSProperties {
  const [pos, setPos] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const z = parent.getBoundingClientRect();
    const a = parent.querySelector<HTMLElement>(anchor)?.getBoundingClientRect();
    if (row) {
      const want = a ? a.left + a.width / 2 - el.offsetWidth / 2 - z.left : 0;
      setPos(Math.max(8 - z.left, Math.min(want, window.innerWidth - 8 - el.offsetWidth - z.left)));
    } else {
      const want = a ? a.top - 12 - z.top : 0;
      setPos(Math.max(8 - z.top, Math.min(want, window.innerHeight - 8 - el.offsetHeight - z.top)));
    }
    // Las dependencias son las que cambian el tamaño del panel.
  }, [anchor, row, ...deps]);
  if (pos === null) return { visibility: "hidden" };
  return row ? { left: pos } : { top: pos };
}

const CATEGORIES: Category[] = ["work", "personal"];

interface AddProps {
  row: boolean;
  paths: string[];
  store: Store;
  icons: Record<string, string | null>;
  onConfirm: (target: Target, paths: string[], category?: Category) => Promise<void>;
  onCancel: () => void;
}

/** Dónde van las carpetas del «+»: un grupo nuevo (con su categoría), uno por carpeta o uno existente. */
function AddPanel({ row, paths, store, icons, onConfirm, onCancel }: AddProps) {
  const panel = useRef<HTMLFormElement>(null);
  const fresh = freshPaths(store, paths);
  const multiple = fresh.length > 1;
  const [choice, setChoice] = useState("new");
  const [name, setName] = useState(baseName(fresh[0] ?? paths[0] ?? ""));
  const [category, setCategory] = useState<Category | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const style = usePanelPos(panel, '[data-anchor="add"]', row, [fresh.length, choice, store.groups.length]);

  const target: Target =
    choice === "new" ? { kind: "new", name: name.trim() } : choice === "each" ? { kind: "each" } : { kind: "existing", groupId: choice };
  const ok = fresh.length > 0 && (choice !== "new" || name.trim() !== "");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    await onConfirm(target, fresh, target.kind === "existing" ? undefined : category);
  };

  const option = (id: string, label: ReactNode, extra?: ReactNode) => (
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
    <form ref={panel} className="dock-panel" style={style} aria-label="Agregar proyectos" onSubmit={submit}>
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
        <ul className="dp-list dp-add-list" aria-label="Dónde agregarlo">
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

/** Cuántas tareas abiertas se listan en el panel; el resto se ve en la app. */
const TASKS_SHOWN = 3;

interface TasksProps {
  group: Group;
  /** Dónde va una tarea nueva: el primer proyecto marcado. */
  target: Group["folders"][number] | undefined;
  onTask: (folderId: string, taskId?: string) => void;
  onAdd: (folderId: string, title: string) => Promise<void>;
}

/** Las primeras tareas abiertas (en curso primero; cada una abre su tablero en la app) y un campo para anotar otra. */
function OpenTasks({ group, target, onTask, onAdd }: TasksProps) {
  const [draft, setDraft] = useState("");
  const open = group.folders
    .flatMap((f) => (f.tasks ?? []).filter((t) => t.status !== "done").map((t) => ({ t, f })))
    .sort((a, b) => Number(b.t.status === "doing") - Number(a.t.status === "doing"));
  const many = group.folders.length > 1;

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title || !target) return;
    setDraft("");
    await onAdd(target.id, title);
  };

  if (!target) return null;
  return (
    <section className="dp-section" aria-label="Tareas abiertas">
      <div className="dp-list-head">
        <span>Tareas</span>
        {open.length > TASKS_SHOWN && (
          <button className="dp-all" onClick={() => onTask(open[0].f.id)}>
            Ver las {open.length}
          </button>
        )}
      </div>
      <form className="dp-task-new" onSubmit={add}>
        <IconPlus size={13} />
        <input
          type="text"
          value={draft}
          placeholder={many ? `Nueva tarea en ${target.name}…` : "Nueva tarea…"}
          aria-label={`Nueva tarea en ${target.name}`}
          onChange={(e) => setDraft(e.target.value)}
        />
      </form>
      {open.length > 0 && (
        <ul className="dp-task-list">
          {open.slice(0, TASKS_SHOWN).map(({ t, f }) => (
            <li key={t.id}>
              <button className="dp-task" onClick={() => onTask(f.id, t.id)} title={t.title}>
                <span className={`dot task-dot-${t.status}`} aria-hidden="true" />
                <span className="dp-task-title">{t.title}</span>
                {many && <span className="dp-task-project">{f.name}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Lo que más importa de Claude Code en el grupo, en una línea: lo que necesita atención primero. */
function ClaudeLine({ group, sessions }: { group: Group; sessions: ClaudeSession[] }) {
  const top = topState(sessions);
  if (!top) return null;
  const s = sessions.filter((x) => x.state === top).sort((a, b) => b.at - a.at)[0];
  const where = group.folders.length > 1 ? group.folders.find((f) => inFolder(s, f))?.name : null;
  const more = sessions.length - 1;
  return (
    <div className={`dp-claude ${top}`} role="status">
      {top === "working" ? <span className="spinner dark" aria-hidden="true" /> : <IconSparkles size={14} />}
      <span className="dp-claude-text">
        {CLAUDE_LABEL[top]}
        {where && ` · ${where}`}
        {more > 0 && ` · +${more}`}
      </span>
      <span className="dp-claude-when">{ago(s.at)}</span>
    </div>
  );
}

type QuickId = ActionKind | "folder" | "tasks" | "notes" | "config";

interface Quick {
  id: QuickId;
  label: string;
  icon: ReactNode;
  /** Sin esto, el botón queda apagado (por ejemplo, el grupo no tiene terminales configuradas). */
  enabled: boolean;
  run: () => Promise<unknown> | void;
  /** Si al terminar se pliega el dock (las que abren algo afuera). */
  leaves?: boolean;
}

interface PanelProps {
  group: Group;
  row: boolean;
  /** Lugar en la barra (para el atajo Ctrl+Alt+N). */
  slot: number;
  icons: Record<string, string | null>;
  sessions: ClaudeSession[];
  general: WindowLayout | undefined;
  /** Si el grupo tiene ventanas abiertas. */
  running: boolean;
  onFront: () => void;
  excluded: string[];
  onExcluded: (ids: string[]) => void;
  onConfigure: () => void;
  /** Abre una pestaña de un proyecto en la app (y una tarea, si hay). */
  onOpenApp: (folderId: string, tab: Tab, taskId?: string) => void;
  onAddTask: (folderId: string, title: string) => Promise<void>;
  /** Cierra las ventanas del grupo. */
  onClose: () => void;
  onDone: () => void;
}

/**
 * El panel de un grupo, pensado como HUD: el nombre y su estado en una línea, la acción principal (abrir o traer al
 * frente), accesos rápidos a cada cosa del grupo y las primeras tareas. Elegir qué proyectos abrir queda a un clic.
 */
function GroupPanel(p: PanelProps) {
  const { group, row, slot, icons, sessions, general, running, excluded, onExcluded, onDone } = p;
  const panel = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [quick, setQuick] = useState<{ id: QuickId; done: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  /** Cerrar pide un segundo clic. */
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!closing) return;
    const t = window.setTimeout(() => setClosing(false), 3000);
    return () => window.clearTimeout(t);
  }, [closing]);

  // El grupo que se está mirando es al que se suman las ventanas que se acomodan con Ctrl.
  useEffect(() => {
    invoke("use_group", { group: group.id }).catch(() => {});
  }, [group.id]);

  const selected = group.folders.filter((f) => !excluded.includes(f.id));
  const all = selected.length === group.folders.length;
  const target = selected[0] ?? group.folders[0];
  const tasks = taskCount(group.folders);
  const style = usePanelPos(panel, `[data-tile="${group.id}"]`, row, [group.folders.length, message, choosing, sessions.length > 0]);

  const automation = getAutomation(group);
  const actions = [...automation.actions, ...(automation.groupActions ?? [])];
  const has = (kind: ActionKind) => actions.some((a) => a.kind === kind && selected.some((f) => f.id === a.folderId));

  /** Las acciones de un tipo de los proyectos marcados: las activas o, si no hay ninguna activa, todas. */
  const runKind = async (kind: ActionKind) => {
    const mine = actions.filter((a) => a.kind === kind && selected.some((f) => f.id === a.folderId));
    const on = mine.filter((a) => a.enabled);
    const warning = await launch(group, on.length > 0 ? on : mine, general);
    if (warning) throw new Error(warning);
  };

  const quicks: Quick[] = [
    { id: "editor", label: "Editor", icon: <IconCode size={18} />, enabled: has("editor"), run: () => runKind("editor"), leaves: true },
    { id: "terminal", label: "Terminal", icon: <IconTerminal size={18} />, enabled: has("terminal"), run: () => runKind("terminal"), leaves: true },
    { id: "url", label: "Navegador", icon: <IconGlobe size={18} />, enabled: has("url"), run: () => runKind("url"), leaves: true },
    { id: "folder", label: "Carpeta", icon: <IconFolder size={18} />, enabled: !!target, run: () => openFolder(target!.path), leaves: true },
    { id: "tasks", label: "Tareas", icon: <IconList size={18} />, enabled: !!target, run: () => p.onOpenApp(target!.id, "tasks") },
    { id: "notes", label: "Notas", icon: <IconNotes size={18} />, enabled: !!target, run: () => p.onOpenApp(target!.id, "notes") },
    { id: "command", label: "Comandos", icon: <IconPlay size={16} />, enabled: has("command"), run: () => runKind("command") },
    { id: "config", label: "Ajustes", icon: <IconSettings size={18} />, enabled: true, run: p.onConfigure },
  ];

  const runQuick = async (q: Quick) => {
    setMessage(null);
    setQuick({ id: q.id, done: false });
    try {
      await q.run();
      setQuick({ id: q.id, done: true });
      if (q.leaves) window.setTimeout(onDone, 450);
      else window.setTimeout(() => setQuick(null), 1200);
    } catch (e) {
      setQuick(null);
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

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

  const icon = group.folders.map((f) => icons[f.path]).find(Boolean);
  const status = [running ? "Abierto" : "Cerrado", taskLabel(tasks)].filter(Boolean).join(" · ");

  return (
    <div ref={panel} className="dock-panel" style={style} role="dialog" aria-label={group.name}>
      <header className="dp-head">
        <span className="tile dp-tile">{icon ? <img src={icon} alt="" /> : initials(group.name)}</span>
        <div className="dp-title">
          <span className="dp-name">{group.name}</span>
          <span className="dp-sub">
            <span className={running ? "dot live" : "dot tasks-none"} aria-hidden="true" />
            {status}
          </span>
        </div>
        {slot <= 9 && <kbd className="dp-kbd" title={`Ctrl+Alt+${slot}: ${running ? "traer al frente" : "abrir el grupo"}`}>Ctrl+Alt+{slot}</kbd>}
      </header>

      <ClaudeLine group={group} sessions={sessions} />

      <div className="dp-main">
        {running ? (
          <button className="btn-primary dp-open" onClick={p.onFront}>
            <IconFront size={15} />
            Traer al frente
          </button>
        ) : (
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
        )}
        {group.folders.length > 1 && (
          <button
            className="dp-side"
            aria-expanded={choosing}
            aria-label={`Elegir proyectos: ${selected.length} de ${group.folders.length}`}
            title="Elegir qué proyectos abrir"
            onClick={() => setChoosing(!choosing)}
          >
            {selected.length}/{group.folders.length}
            <IconChevron size={12} strokeWidth={2.5} style={{ transform: "rotate(90deg)" }} />
          </button>
        )}
        {running && (
          <button
            className={closing ? "dp-side dp-close confirm" : "dp-side dp-close"}
            aria-label={closing ? "Confirmar: cerrar las ventanas del grupo" : "Cerrar las ventanas del grupo"}
            title="Cerrar las ventanas del grupo"
            onClick={() => (closing ? p.onClose() : setClosing(true))}
          >
            <IconX size={15} />
            {closing && "¿Cerrar?"}
          </button>
        )}
      </div>

      {choosing && (
        <ul className="dp-list" aria-label="Proyectos a abrir">
          {group.folders.map((f) => {
            const on = !excluded.includes(f.id);
            return (
              <li key={f.id}>
                <label className={on ? "dp-row on" : "dp-row"}>
                  <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(f.id)} />
                  <span className="dp-check" aria-hidden="true">{on && <IconCheck size={11} strokeWidth={3} />}</span>
                  <ProjectIcon folder={f} icon={icons[f.path]} />
                  <span className="dp-text"><span className="dp-row-name">{f.name}</span></span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <div className="dp-hud" role="group" aria-label="Accesos rápidos">
        {quicks.map((q, i) => {
          const busy = quick?.id === q.id && !quick.done;
          const done = quick?.id === q.id && quick.done;
          return (
            <button
              key={q.id}
              className={done ? "dp-quick done" : "dp-quick"}
              style={{ "--i": i } as CSSProperties}
              disabled={!q.enabled || (!!quick && !done)}
              title={q.enabled ? q.label : `${q.label}: no hay nada configurado`}
              onClick={() => runQuick(q)}
            >
              <span className="dp-quick-icon">{busy ? <span className="spinner dark" aria-hidden="true" /> : done ? <IconCheck size={18} strokeWidth={2.5} /> : q.icon}</span>
              {q.label}
            </button>
          );
        })}
      </div>

      <OpenTasks group={group} target={target} onTask={(folderId, taskId) => p.onOpenApp(folderId, "tasks", taskId)} onAdd={p.onAddTask} />

      {message && <div className="dp-msg" role="alert">{message}</div>}
    </div>
  );
}
