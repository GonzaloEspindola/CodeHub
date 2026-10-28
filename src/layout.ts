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

export const TEMPLATES: Record<LayoutTemplate, { label: string; zones: Rect[] }> = {
  "cols-2": {
    label: "Mitad y mitad",
    zones: [
      { x: 0, y: 0, w: 0.5, h: 1 },
      { x: 0.5, y: 0, w: 0.5, h: 1 },
    ],
  },
  "wide-left": {
    label: "Principal ancha",
    zones: [
      { x: 0, y: 0, w: 0.62, h: 1 },
      { x: 0.62, y: 0, w: 0.38, h: 1 },
    ],
  },
  "main-stack": {
    label: "Principal y dos apiladas",
    zones: [
      { x: 0, y: 0, w: 0.62, h: 1 },
      { x: 0.62, y: 0, w: 0.38, h: 0.5 },
      { x: 0.62, y: 0.5, w: 0.38, h: 0.5 },
    ],
  },
  "cols-3": {
    label: "Tres columnas",
    zones: [
      { x: 0, y: 0, w: 1 / 3, h: 1 },
      { x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
    ],
  },
  "grid-4": {
    label: "Cuadrícula",
    zones: [
      { x: 0, y: 0, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      { x: 0, y: 0.5, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ],
  },
};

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
  const rects = TEMPLATES[layout.template].zones;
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
