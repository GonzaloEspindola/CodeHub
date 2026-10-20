export interface Folder {
  id: string;
  name: string;
  path: string;
}

export type ActionKind = "editor" | "terminal" | "command" | "url";

/** Dónde se abre una terminal: integrada en VS Code o en Windows Terminal. */
export type TerminalHost = "vscode" | "wt";

/** Una acción que se ejecuta al abrir una carpeta: tiene un tipo y un comando editable. */
export interface ActionCfg {
  id: string;
  kind: ActionKind;
  folderId: string;
  /** Terminal y comando: nombre. Vacío = el del proyecto. */
  name: string;
  command: string;
  /** Si está activa, se ejecuta al abrir. */
  enabled: boolean;
  /** Solo terminales. */
  host: TerminalHost;
}

export interface Automation {
  actions: ActionCfg[];
  /** Abrir las carpetas de VS Code juntas en una sola ventana. Por defecto sí. */
  joinFolders?: boolean;
}

export interface Group {
  id: string;
  name: string;
  folders: Folder[];
  automation?: Automation;
}

export const ACTION_LABEL: Record<ActionKind, string> = {
  editor: "Editor de código",
  terminal: "Terminal",
  command: "Comando en segundo plano",
  url: "Navegador",
};

const DEFAULT_COMMAND: Record<ActionKind, string> = {
  editor: "code .",
  terminal: "",
  command: "",
  // {port} se reemplaza por el puerto detectado cuando el proyecto levanta.
  url: "http://localhost:{port}",
};

export function newAction(kind: ActionKind, folderId: string, id: string = crypto.randomUUID()): ActionCfg {
  return { id, kind, folderId, name: "", command: DEFAULT_COMMAND[kind], enabled: true, host: "vscode" };
}

/** Lo que trae una carpeta nueva: abrir el editor, una terminal y el navegador. */
export function defaultActions(folder: Folder): ActionCfg[] {
  return [
    newAction("editor", folder.id, `${folder.id}-editor`),
    newAction("terminal", folder.id, `${folder.id}-terminal`),
    newAction("url", folder.id, `${folder.id}-url`),
  ];
}

export function defaultAutomation(group: Pick<Group, "folders">): Automation {
  return { actions: group.folders.flatMap(defaultActions) };
}

/** Automatización del grupo; convierte el formato anterior (editor + terminales) si hace falta. */
export function getAutomation(group: Group): Automation {
  const raw = group.automation as unknown as
    | { actions?: ActionCfg[]; openVscode?: boolean; terminalHost?: TerminalHost; terminals?: { id: string; name: string; folderId: string; command: string }[] }
    | undefined;
  if (!raw) return defaultAutomation(group);
  if (Array.isArray(raw.actions)) return { ...(group.automation as Automation), actions: raw.actions };

  const actions: ActionCfg[] = [];
  for (const f of group.folders) {
    actions.push({ ...newAction("editor", f.id, `${f.id}-editor`), enabled: raw.openVscode !== false });
  }
  for (const t of raw.terminals ?? []) {
    actions.push({
      ...newAction("terminal", t.folderId, `legacy-${t.id}`),
      name: t.name,
      command: t.command,
      host: raw.terminalHost ?? "vscode",
    });
  }
  return { actions };
}

/** Nombre con el que se abre una terminal: el escrito, o el del proyecto (+ carpeta si hay varias). */
export function terminalTitle(group: Group, a: Pick<ActionCfg, "name" | "folderId">): string {
  const typed = a.name.trim();
  if (typed) return typed;
  if (group.folders.length <= 1) return group.name;
  const folder = group.folders.find((f) => f.id === a.folderId);
  return folder ? `${group.name} · ${folder.name}` : group.name;
}

export interface Store {
  groups: Group[];
}

export interface GitInfo {
  isRepo: boolean;
  branch: string;
  changes: number;
  ahead: number;
}
