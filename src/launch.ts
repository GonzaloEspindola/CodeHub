import { invoke } from "@tauri-apps/api/core";
import { runActions, type ActionSpec } from "./api";
import { layoutOf, windowTrack, zonesOf } from "./layout";
import { getAutomation, terminalTitle, type ActionCfg, type Group, type WindowLayout } from "./types";

/**
 * Ejecuta acciones; devuelve el aviso para mostrar, o null si salió todo bien. Las ventanas que se abren quedan
 * asociadas al grupo y, si hay disposición (la del grupo o `general`), se acomodan en sus zonas.
 */
export async function launch(
  group: Group,
  actions: ActionCfg[],
  general: WindowLayout | undefined,
  claudeChat: string | null = null,
): Promise<string | null> {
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
  if (specs.length === 0) return `No hay acciones activas para abrir en «${group.name}».`;
  try {
    const warnings = await runActions(specs, {
      id: group.id,
      name: group.name,
      join: getAutomation(group).joinFolders !== false,
      claudeChat,
      track: windowTrack(group, actions),
      zones: await zonesOf(layoutOf(group, general)),
    });
    return warnings.length > 0 ? warnings.join(" ") : null;
  } catch (e) {
    return String(e);
  }
}

/**
 * Abre el grupo: las acciones activas de sus proyectos, las del grupo y el chat de Claude Code. Con `folderIds`, solo
 * esos proyectos (y las acciones del grupo que corren en ellos).
 */
export function launchGroup(group: Group, general: WindowLayout | undefined, folderIds?: string[]): Promise<string | null> {
  const a = getAutomation(group);
  const picked = (x: ActionCfg) => x.enabled && (!folderIds || folderIds.includes(x.folderId));
  const actions = [...a.actions, ...(a.groupActions ?? [])].filter(picked);
  return launch(group, actions, general, a.claudeChat?.enabled ? a.claudeChat.prompt : null);
}

export type Mode = "full" | "work";

/** Cómo se muestra el modo trabajo: una pestaña que se despliega al acercar el mouse, o una barra fija. */
export type DockStyle = "auto" | "bar";

/** Contra qué borde de la pantalla va el dock. */
export type DockEdge = "left" | "right" | "top" | "bottom";

export const DOCK_EDGES: { id: DockEdge; label: string }[] = [
  { id: "left", label: "Izquierda" },
  { id: "right", label: "Derecha" },
  { id: "top", label: "Arriba" },
  { id: "bottom", label: "Abajo" },
];

export const MODE_KEY = "codehub.mode";
const STYLE_KEY = "codehub.dock.style";
const EDGE_KEY = "codehub.dock.edge";

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento local, la próxima vez arranca con los valores de siempre.
  }
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Recuerda el modo para el próximo inicio (cuando lo cambió otro, por ejemplo el ícono de la bandeja). */
export function rememberMode(mode: Mode): void {
  remember(MODE_KEY, mode);
}

/**
 * Activa o apaga el modo trabajo (el dock) y lo recuerda para el próximo inicio. Al activarlo se oculta la app
 * completa, salvo con `hideApp: false`; al apagarlo se muestra.
 */
export function setMode(mode: Mode, { hideApp = true }: { hideApp?: boolean } = {}): Promise<void> {
  rememberMode(mode);
  return invoke("set_mode", { mode, bar: savedDockStyle() === "bar", edge: savedDockEdge(), hideApp });
}

/** Muestra la app completa sin apagar el modo trabajo: el dock sigue al lado. */
export function showApp(): Promise<void> {
  return invoke("show_app");
}

/** Si Windows la abrió al iniciar sesión: en ese caso la app completa no se muestra (queda en la bandeja). */
export function startedHidden(): Promise<boolean> {
  return invoke<boolean>("started_hidden");
}

export function savedMode(): Mode {
  return recall(MODE_KEY) === "work" ? "work" : "full";
}

export function savedDockStyle(): DockStyle {
  return recall(STYLE_KEY) === "bar" ? "bar" : "auto";
}

export function savedDockEdge(): DockEdge {
  const edge = recall(EDGE_KEY);
  return DOCK_EDGES.some((e) => e.id === edge) ? (edge as DockEdge) : "left";
}

/** Cambia el estilo o el borde del dock. Si el modo trabajo está activo se aplica al momento (sin esconder la app). */
export function setDockPrefs({ style, edge }: { style?: DockStyle; edge?: DockEdge }): Promise<void> {
  if (style) remember(STYLE_KEY, style);
  if (edge) remember(EDGE_KEY, edge);
  return savedMode() === "work" ? setMode("work", { hideApp: false }) : Promise.resolve();
}

/** Cambia el estilo del dock. */
export function setDockStyle(style: DockStyle): Promise<void> {
  return setDockPrefs({ style });
}
