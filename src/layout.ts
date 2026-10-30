import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getAutomation, terminalTitle, type ActionCfg, type Group, type LayoutTemplate, type WindowLayout, type WindowRole } from "./types";

/** Una zona como fracción del área libre de la pantalla. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Zones = Partial<Record<WindowRole, Rect>>;

/** Cómo reconoce Rust las ventanas de un grupo por su título. */
export interface WindowTrack {
  editors: string[];
  terminals: string[];
}

/** Un divisor que se arrastra: mueve `splits[i]` en su eje y ocupa de `from` a `to` en el otro. */
export interface Divider {
  axis: "x" | "y";
  i: number;
  from: number;
  to: number;
}

interface Template {
  label: string;
  /** Dónde están los divisores al elegir la plantilla. */
  defaults: number[];
  zones: (s: number[]) => Rect[];
  dividers: (s: number[]) => Divider[];
}

const box = (x0: number, x1: number, y0 = 0, y1 = 1): Rect => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
const full = (axis: "x" | "y", i: number): Divider => ({ axis, i, from: 0, to: 1 });

export const TEMPLATES: Record<LayoutTemplate, Template> = {
  "cols-2": { label: "Mitad y mitad", defaults: [0.5], zones: ([a]) => [box(0, a), box(a, 1)], dividers: () => [full("x", 0)] },
  "wide-left": { label: "Principal ancha", defaults: [0.62], zones: ([a]) => [box(0, a), box(a, 1)], dividers: () => [full("x", 0)] },
  "main-stack": {
    label: "Principal y dos apiladas",
    defaults: [0.62, 0.5],
    zones: ([a, b]) => [box(0, a), box(a, 1, 0, b), box(a, 1, b, 1)],
    dividers: ([a]) => [full("x", 0), { axis: "y", i: 1, from: a, to: 1 }],
  },
  "cols-3": {
    label: "Tres columnas",
    defaults: [1 / 3, 2 / 3],
    zones: ([a, b]) => [box(0, a), box(a, b), box(b, 1)],
    dividers: () => [full("x", 0), full("x", 1)],
  },
  "grid-4": {
    label: "Cuadrícula",
    defaults: [0.5, 0.5],
    zones: ([a, b]) => [box(0, a, 0, b), box(a, 1, 0, b), box(0, a, b, 1), box(a, 1, b, 1)],
    dividers: () => [full("x", 0), full("y", 1)],
  },
};

/** Ninguna zona más chica que esto (fracción de la pantalla). */
const MIN_ZONE = 0.12;

export function splitsOf(layout: WindowLayout): number[] {
  const { defaults } = TEMPLATES[layout.template];
  return layout.splits?.length === defaults.length ? layout.splits : defaults;
}

/** Las zonas de la disposición, con los divisores donde los dejó el usuario. */
export function rectsOf(layout: WindowLayout): Rect[] {
  return TEMPLATES[layout.template].zones(splitsOf(layout));
}

/** Mueve un divisor sin dejar ninguna zona demasiado chica. */
export function moveSplit(layout: WindowLayout, i: number, to: number): number[] {
  const s = [...splitsOf(layout)];
  const axis = TEMPLATES[layout.template].dividers(s).find((d) => d.i === i)?.axis;
  // Los divisores del mismo eje no se cruzan (las tres columnas).
  const same = TEMPLATES[layout.template].dividers(s).filter((d) => d.axis === axis && d.i !== i).map((d) => s[d.i]);
  const lo = Math.max(MIN_ZONE, ...same.filter((v) => v < s[i]).map((v) => v + MIN_ZONE));
  const hi = Math.min(1 - MIN_ZONE, ...same.filter((v) => v > s[i]).map((v) => v - MIN_ZONE));
  s[i] = Math.round(Math.min(hi, Math.max(lo, to)) * 1000) / 1000;
  return s;
}

export const ROLES: { id: WindowRole; label: string; hint: string }[] = [
  { id: "editor", label: "VS Code", hint: "El editor del grupo" },
  { id: "browser", label: "Navegador", hint: "Donde se abre la URL del proyecto" },
  { id: "terminal", label: "Windows Terminal", hint: "Las terminales que no van dentro de VS Code" },
];

export const DEFAULT_LAYOUT: WindowLayout = {
  enabled: false,
  template: "main-stack",
  zones: { editor: 0, browser: 1, terminal: 2 },
};

/** La disposición que usa un grupo: la propia, o la general. */
export function layoutOf(group: Group, general: WindowLayout | undefined): WindowLayout {
  return group.layout ?? general ?? DEFAULT_LAYOUT;
}

/** Zonas concretas de cada tipo de ventana, o null si la disposición está apagada. */
export function zonesOf(layout: WindowLayout): Zones | null {
  if (!layout.enabled) return null;
  const rects = rectsOf(layout);
  const zones: Zones = {};
  for (const { id } of ROLES) {
    const i = layout.zones[id];
    if (i !== undefined && rects[i]) zones[id] = rects[i];
  }
  return zones;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Mismo nombre de archivo que arma Rust para el .code-workspace del grupo. */
function workspaceTitle(group: Group): string {
  const name = group.name.replace(/[\\/:*?"<>|]/g, "-").trim().replace(/\.+$/, "") || "proyecto";
  return `${name} (Workspace)`;
}

/** Títulos con los que aparecen las ventanas del grupo: VS Code (carpeta o workspace) y sus terminales. */
export function windowTrack(group: Group, actions?: ActionCfg[]): WindowTrack {
  const a = getAutomation(group);
  const list = actions ?? [...a.actions, ...(a.groupActions ?? [])].filter((x) => x.enabled);
  const folders = (kind: ActionCfg["kind"]) =>
    list.filter((x) => x.kind === kind).flatMap((x) => group.folders.filter((f) => f.id === x.folderId));
  return {
    editors: [workspaceTitle(group), ...new Set(folders("editor").map((f) => baseName(f.path)))],
    terminals: list.filter((x) => x.kind === "terminal").map((x) => terminalTitle(group, x)),
  };
}

/** Trae al frente las ventanas del grupo; false si no tiene ninguna abierta. */
export function focusGroup(group: Group, general: WindowLayout | undefined): Promise<boolean> {
  return invoke<boolean>("focus_group", { group: group.id, zones: zonesOf(layoutOf(group, general)) });
}

/** Cierra las ventanas del grupo (cada programa pregunta si algo no está guardado). Devuelve cuántas eran. */
export function closeGroup(group: Group): Promise<number> {
  return invoke<number>("close_group", { group: group.id });
}

/** El grupo cuya ventana está adelante (la última que usaste fuera de CodeHub), o null. */
export function useFrontGroup(): string | null {
  const [front, setFront] = useState<string | null>(null);
  useEffect(() => {
    invoke<string | null>("front_group").then(setFront, () => {});
    const un = listen<string | null>("codehub-front", (e) => setFront(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);
  return front;
}

/** Grupos con ventanas abiertas («activos»); al montar, reconoce las que ya estaban abiertas. */
export function useActiveGroups(groups: Group[]): string[] {
  const [active, setActive] = useState<string[]>([]);
  useEffect(() => {
    const un = listen<string[]>("codehub-active", (e) => setActive(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);
  const key = groups.map((g) => g.id).join();
  useEffect(() => {
    if (groups.length === 0) return;
    const specs = groups.map((g) => ({ id: g.id, track: windowTrack(g) }));
    invoke<string[]>("track_windows", { groups: specs }).then(setActive, () => {});
    // Solo cuando cambian los grupos, no en cada render.
  }, [key]);
  return active;
}
