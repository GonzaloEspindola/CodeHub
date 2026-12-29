import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ClaudeState } from "./claude";
import { reducedMotion } from "./motion";

type Side = "left" | "right" | null;

/** Lo que devuelve Rust: el centro del notch respecto del de la ventana, antes (`from`) y después (`to`). */
interface Placed {
  from: number;
  to: number;
  side: Side;
}

const GROW_MS = 340;
const SHRINK_MS = 260;

interface FrameProps {
  width: number;
  height: number;
  /** Redondeo de las esquinas de abajo. */
  radius: number;
  /** Dónde va el centro (fracción del monitor); solo se usa la primera vez. */
  center: () => number | null;
  children: ReactNode;
}

/**
 * La forma del notch. Al cambiar de tamaño, la ventana (transparente) primero abarca el tamaño viejo y el nuevo, acá se
 * anima la forma, y al terminar la ventana se ajusta. Donde toca el borde de la pantalla se une con una curva; contra
 * un costado, la curva pasa a estar abajo de ese lado.
 */
export function NotchFrame({ width, height, radius, center, children }: FrameProps) {
  const frame = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const run = useRef(0);
  const [side, setSide] = useState<Side>(null);

  useLayoutEffect(() => {
    const el = frame.current!;
    const id = ++run.current;
    const first = !placed.current;
    placed.current = true;
    // Si había una animación a medias, se sigue desde donde se ve ahora.
    const now = el.getBoundingClientRect();
    const from = first ? { w: width, h: height } : { w: now.width, h: now.height };
    const put = (w: number, h: number, dx: number) => {
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.transform = `translateX(${dx}px)`;
    };
    el.getAnimations().forEach((a) => a.cancel());
    const animate = !first && !reducedMotion() && (Math.abs(from.w - width) > 1 || Math.abs(from.h - height) > 1);
    if (!animate) {
      put(width, height, 0);
      invoke<Placed>("notch_layout", { width, height, center: first ? center() : null }).then((p) => id === run.current && setSide(p.side), () => {});
      return;
    }
    el.style.width = `${from.w}px`;
    el.style.height = `${from.h}px`;
    const settle = () => {
      if (id !== run.current) return;
      invoke<Placed>("notch_layout", { width, height }).then(
        (p) => {
          if (id !== run.current) return;
          put(width, height, p.to);
          setSide(p.side);
        },
        () => {},
      );
    };
    invoke<Placed>("notch_layout", { width, height, hold: [from.w, from.h] }).then(
      (p) => {
        if (id !== run.current) return;
        setSide(p.side);
        put(width, height, p.to);
        const grow = width * height > from.w * from.h;
        el.animate(
          [
            { width: `${from.w}px`, height: `${from.h}px`, transform: `translateX(${p.from}px)` },
            { width: `${width}px`, height: `${height}px`, transform: `translateX(${p.to}px)` },
          ],
          { duration: grow ? GROW_MS : SHRINK_MS, easing: grow ? "cubic-bezier(.22, 1.12, .36, 1)" : "cubic-bezier(.4, 0, .1, 1)" },
        ).finished.then(settle, () => {});
      },
      () => put(width, height, 0),
    );
  }, [width, height]);

  // Mientras se arrastra, Rust avisa cuando llega a un costado o se despega.
  useEffect(() => {
    const un = listen<Side>("notch-side", (e) => setSide(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);

  // Los diálogos van directo al body: necesitan saber de qué lado no hay esquina redondeada.
  useEffect(() => {
    document.documentElement.dataset.notchSide = side ?? "none";
  }, [side]);

  return (
    <div className="notch-stage">
      <div ref={frame} className="notch-frame" data-side={side ?? undefined} style={{ "--r": `${radius}px` } as CSSProperties}>
        <span className="notch-ear left" aria-hidden="true" />
        <span className="notch-ear right" aria-hidden="true" />
        <div className="notch-clip">
          <div className="notch-content" style={{ minWidth: width, minHeight: height }}>{children}</div>
        </div>
      </div>
    </div>
  );
}

export type DockState = ClaudeState | "running" | null;

/** Un lugar en la isla: un proyecto abierto, u «Ocio». */
export interface DockItem {
  id: string;
  name: string;
  /** Qué está haciendo o qué espera. */
  detail: string;
  state: DockState;
  front: boolean;
  tile: ReactNode;
  /** Atajo de teclado, si tiene. */
  keys?: string;
  onPick: () => void;
}

/** El ícono de un proyecto sobre su color; sin ícono, su inicial. */
export function Tile({ color, icon, children }: { color: string; icon?: string | null; children?: ReactNode }) {
  return (
    <span className={icon ? "tile-c has-icon" : "tile-c"} style={{ "--pc": color } as CSSProperties} aria-hidden="true">
      {icon ? <img src={icon} alt="" draggable={false} /> : children}
    </span>
  );
}

/** Cuántos proyectos entran (sin contar «Ocio»); el resto se cuenta al final. */
const MAX = 8;
/** Medidas de la isla: las mismas que .strip e .strip-item en styles.css. */
const ITEM = 34;
const GAP = 2;
const PAD = 6;
/** Lo que rodea al texto de un lugar abierto. */
const TEXT_SPACE = 15;
const TEXT_MIN = 130;
const TEXT_MAX = 250;

let ruler: CanvasRenderingContext2D | null | undefined;
/** Cuánto ocupa «nombre detalle» en una línea, dentro de lo razonable. */
function textWidth(name: string, detail: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return TEXT_MAX;
  const measure = (font: string, text: string) => {
    ruler!.font = `${font} "Inter Variable", Inter, system-ui, sans-serif`;
    return ruler!.measureText(text).width;
  };
  return Math.round(Math.min(TEXT_MAX, Math.max(TEXT_MIN, measure("600 12.5px", name) + measure("400 11.5px", detail) + 12)));
}

const describe = (i: DockItem) => [i.name, i.front && "al frente", i.detail, i.keys].filter(Boolean).join(" · ");

/** Si no entran todos, lo que pide atención y lo que está al frente no puede quedar escondido. */
function fitting(projects: DockItem[]): DockItem[] {
  if (projects.length <= MAX) return projects;
  const weight = (i: DockItem) => (i.state === "waiting" ? 0 : i.front ? 1 : i.state ? 2 : 3);
  const kept = [...projects].sort((a, b) => weight(a) - weight(b)).slice(0, MAX);
  return projects.filter((i) => kept.includes(i));
}

/** Lo que cuenta la isla sobre sí misma (o sobre un proyecto que no tiene lugar en ella). */
export interface Hub {
  title: string;
  detail: string;
  state: DockState;
  /** Si se muestra abierto: pasa algo que no se ve en ningún otro lugar. */
  open: boolean;
}

/**
 * Qué lugares están abiertos y cuánto mide cada uno. Abiertos: los que piden permiso y uno más, el que está al frente o
 * el que tiene el mouse encima. Ese último usa siempre el mismo ancho (el del que está al frente): así, al pasar de uno
 * a otro la isla no cambia de tamaño y el ícono no se escapa de abajo del cursor.
 */
export function stripLayout(items: DockItem[], hub: Hub, hover: string | null) {
  const projects = items.slice(0, -1);
  const shown = [...fitting(projects), ...items.slice(-1)];
  const rest = projects.length - MAX;
  const front = shown.find((i) => i.front);
  const lead = shown.find((i) => i.id === hover && i.state !== "waiting") ?? front;
  const slot = front ? textWidth(front.name, front.detail) : TEXT_MIN;
  const text = new Map<string, number>();
  for (const i of shown) {
    if (i.state === "waiting") text.set(i.id, textWidth(i.name, i.detail));
    else if (i === lead) text.set(i.id, slot);
  }
  if (hub.open) text.set("hub", textWidth(hub.title, hub.detail));
  const places = shown.length + 1 + (rest > 0 ? 1 : 0);
  let width = PAD * 2 + places * ITEM + (places - 1) * GAP;
  for (const w of text.values()) width += w + TEXT_SPACE;
  return { shown, rest, text, width };
}

interface StripProps {
  layout: ReturnType<typeof stripLayout>;
  hub: Hub & { icon: ReactNode; update: boolean };
  onHover: (id: string | null) => void;
  /** Se apretó el mouse sobre un lugar: puede ser un arrastre o, si no se movió, un clic. */
  onPress: (e: MouseEvent, click: () => void) => void;
  onExpand: () => void;
  onExpandSoon: () => void;
  onCancelExpand: () => void;
  onMore: () => void;
}

/** El notch plegado: una sola isla con un ícono por proyecto. El anillo de cada uno es su estado. */
export function Strip({ layout, hub, ...p }: StripProps) {
  const place = (id: string, state: DockState, icon: ReactNode, name: string, detail: string, label: string, pick: () => void, enter: () => void) => {
    const w = layout.text.get(id);
    return (
      <button
        key={id}
        type="button"
        className={["strip-item", w && "open", state && `is-${state}`].filter(Boolean).join(" ")}
        aria-label={label}
        title={label}
        onMouseEnter={enter}
        onMouseDown={(e) => p.onPress(e, pick)}
        // Con el teclado (Enter o espacio) no hay arrastre.
        onClick={(e) => e.detail === 0 && pick()}
      >
        <span className="ring">{icon}</span>
        <span className="strip-text" style={{ width: w ?? 0 }} aria-hidden="true">
          <span className="strip-name">{name}</span>
          <span className="strip-detail">{detail}</span>
        </span>
      </button>
    );
  };
  return (
    <div className="strip" onMouseLeave={() => p.onHover(null)}>
      <span className={hub.update ? "strip-hub update" : "strip-hub"}>
        {place("hub", hub.state, hub.icon, hub.title, hub.detail, `${hub.title} · ${hub.detail}`, p.onExpand, () => {
          p.onHover(null);
          p.onExpandSoon();
        })}
      </span>
      {layout.shown.map((i, k) => (
        <Fragment key={i.id}>
          {k === layout.shown.length - 1 && layout.rest > 0 && (
            <button type="button" className="strip-item more" title="Ver todos los grupos" onMouseEnter={p.onCancelExpand} onClick={p.onMore}>
              +{layout.rest}
            </button>
          )}
          {place(i.id, i.state, i.tile, i.name, i.detail, describe(i), i.onPick, () => {
            // Pasar por un proyecto no despliega el notch.
            p.onCancelExpand();
            p.onHover(i.id);
          })}
        </Fragment>
      ))}
    </div>
  );
}

/** Lo mismo con el notch abierto: los íconos en la barra de arriba. */
export function MiniDock(p: { items: DockItem[]; onMore: () => void }) {
  const projects = p.items.slice(0, -1);
  return (
    <div className="mini-dock" role="group" aria-label="Proyectos abiertos">
      {[...fitting(projects), ...p.items.slice(-1)].map((i) => (
        <button
          key={i.id}
          type="button"
          className={["mini", i.front && "front", i.state && `is-${i.state}`].filter(Boolean).join(" ")}
          aria-label={describe(i)}
          title={describe(i)}
          onClick={i.onPick}
        >
          <span className="ring">{i.tile}</span>
        </button>
      ))}
      {projects.length > MAX && (
        <button type="button" className="mini-more" title="Ver todos los grupos" onClick={p.onMore}>
          +{projects.length - MAX}
        </button>
      )}
    </div>
  );
}
