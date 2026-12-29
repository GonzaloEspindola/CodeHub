/** Un proyecto: una carpeta del disco dentro de un grupo. */
export interface Folder {
  id: string;
  name: string;
  path: string;
  /** Tablero de tareas del proyecto; el orden del arreglo es el orden dentro de cada columna. */
  tasks?: Task[];
  /** Notas sueltas, la más nueva primero. */
  notes?: Note[];
  /** Usuarios, claves y tokens del proyecto. */
  credentials?: Credential[];
}

export interface Note {
  id: string;
  text: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601; solo si se editó. */
  editedAt?: string;
}

export function newNote(text: string): Note {
  return { id: crypto.randomUUID(), text, createdAt: new Date().toISOString() };
}

export interface Credential {
  id: string;
  /** Para qué es: «Base de datos», «Panel de AWS»… */
  name: string;
  user: string;
  /** Clave o token cifrado con DPAPI (base64); nunca en texto plano. */
  secret: string;
  url: string;
  /** ISO 8601. */
  createdAt: string;
}

export type TaskStatus = "todo" | "doing" | "done";

export interface Task {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  /** ISO 8601. */
  createdAt: string;
  /** Cada cambio de estado, con su fecha (ISO 8601), empezando por el estado con que se creó. */
  history?: { status: TaskStatus; at: string }[];
}

export function newTask(title: string, status: TaskStatus = "todo"): Task {
  const createdAt = new Date().toISOString();
  return { id: crypto.randomUUID(), title, notes: "", status, createdAt, history: [{ status, at: createdAt }] };
}

/** Historial de estados; las tareas de antes del historial arrancan con el estado actual a la fecha de creación. */
export function taskHistory(t: Task): { status: TaskStatus; at: string }[] {
  return t.history?.length ? t.history : [{ status: t.status, at: t.createdAt }];
}

/** La tarea en otro estado, anotando el cambio en el historial. */
export function withStatus(t: Task, status: TaskStatus): Task {
  if (t.status === status) return t;
  return { ...t, status, history: [...taskHistory(t), { status, at: new Date().toISOString() }] };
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

export interface ClaudeChat {
  enabled: boolean;
  /** Mensaje inicial del chat; vacío = sin mensaje. */
  prompt: string;
}

export interface Automation {
  /** Acciones de cada proyecto (se ejecutan al abrir el proyecto o el grupo). */
  actions: ActionCfg[];
  /** Abrir las carpetas de VS Code juntas en una sola ventana. Por defecto sí. */
  joinFolders?: boolean;
  /** Abrir un chat de Claude Code en la ventana del grupo. Solo al abrir el grupo. */
  claudeChat?: ClaudeChat;
  /** Acciones del grupo, que no son de ningún proyecto: `folderId` indica en qué carpeta corren. Solo al abrir el grupo. */
  groupActions?: ActionCfg[];
}

export interface Summary {
  label: string;
  tone: "ok" | "warn" | "info" | "none";
}

export type Category = "work" | "personal";

export const CATEGORY_LABEL: Record<Category, string> = {
  work: "Trabajo",
  personal: "Personal",
};

/** Un grupo de proyectos que se abren juntos. */
export interface Group {
  id: string;
  name: string;
  folders: Folder[];
  automation?: Automation;
  /** Sin categoría solo aparece en «Todos». */
  category?: Category;
  /** Disposición de ventanas propia; sin esto se usa la general. */
  layout?: WindowLayout;
}

/** Tipos de ventana que CodeHub sabe acomodar. */
export type WindowRole = "editor" | "browser" | "terminal";

export type LayoutTemplate = "cols-2" | "wide-left" | "main-stack" | "cols-3" | "grid-4";

/** Cómo se reparte la pantalla al abrir un grupo: una plantilla y en qué zona va cada tipo de ventana. */
export interface WindowLayout {
  enabled: boolean;
  template: LayoutTemplate;
  /** Índice de la zona de cada tipo de ventana; sin zona, no se mueve. */
  zones: Partial<Record<WindowRole, number>>;
  /** Dónde quedaron los divisores de la plantilla (fracciones); sin esto, los de siempre. */
  splits?: number[];
  /**
   * Columnas (x) y filas (y) con tamaño fijo, en píxeles del monitor; null = se reparte lo que sobra. Siempre queda al
   * menos una sin fijar por eje.
   */
  px?: { x?: (number | null)[]; y?: (number | null)[] };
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
  /** Disposición de ventanas general, para los grupos que no tienen una propia. */
  layout?: WindowLayout;
}

export interface GitInfo {
  isRepo: boolean;
  branch: string;
  changes: number;
  ahead: number;
}

export interface Commit {
  hash: string;
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
}

/** Lo que se lee del repositorio local y de los manifiestos del proyecto, sin red. */
export interface RepoDetails {
  isRepo: boolean;
  remote: string | null;
  upstream: string | null;
  /** Commits del remoto que faltan bajar, según el último fetch. */
  behind: number;
  commitCount: number;
  firstCommit: string | null;
  lastTag: string | null;
  branches: string[];
  contributors: number;
  recent: Commit[];
  stack: string[];
  packageManager: string | null;
  version: string | null;
  description: string | null;
  scripts: string[];
}
