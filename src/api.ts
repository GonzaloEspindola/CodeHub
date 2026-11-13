import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type { WindowTrack, Zones } from "./layout";
import type { ActionKind, GitInfo, RepoDetails, Store, TerminalHost } from "./types";

export async function loadStore(): Promise<Store> {
  const raw = await invoke<string>("load_store");
  try {
    const parsed = JSON.parse(raw) as Store;
    return { groups: parsed.groups ?? [], layout: parsed.layout };
  } catch {
    return { groups: [] };
  }
}

/** Avisa a las demás ventanas (la app y el dock) que lo guardado cambió; el valor es la ventana que guardó. */
export const STORE_CHANGED = "codehub-store-changed";

export async function saveStore(store: Store): Promise<void> {
  await invoke("save_store", { data: JSON.stringify(store, null, 2) });
  await emit(STORE_CHANGED, getCurrentWindow().label).catch(() => {});
}

export function gitInfo(path: string): Promise<GitInfo> {
  return invoke<GitInfo>("git_info", { path });
}

export function repoDetails(path: string): Promise<RepoDetails> {
  return invoke<RepoDetails>("repo_details", { path });
}

/** Abre una dirección http(s) en el navegador predeterminado. */
export function openExternal(url: string): Promise<void> {
  return invoke("open_external", { url });
}

/** Abre la carpeta en el Explorador. */
export function openFolder(path: string): Promise<void> {
  return invoke("open_folder", { path });
}

/** Favicon o logo del proyecto como data URL, si se encuentra. */
export function findIcon(path: string): Promise<string | null> {
  return invoke<string | null>("find_icon", { path });
}

export interface ActionSpec {
  /** Qué hace: abrir editor, terminal, comando en segundo plano o URL. */
  kind: ActionKind;
  name: string;
  cwd: string;
  command: string;
  host: TerminalHost;
}

/** Ejecuta las acciones; devuelve avisos (por ejemplo, una terminal que tuvo que abrirse en Windows Terminal). */
export function runActions(
  actions: ActionSpec[],
  workspace: { id: string; name: string; join: boolean; claudeChat: string | null; track: WindowTrack; zones: Zones | null },
): Promise<string[]> {
  return invoke<string[]>("run_actions", {
    spec: {
      actions,
      join: workspace.join,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      claudeChat: workspace.claudeChat,
      track: workspace.track,
      zones: workspace.zones,
    },
  });
}

/** Abre el selector nativo; se pueden marcar varias carpetas a la vez. */
export async function pickFolders(): Promise<string[]> {
  const picked = await open({ directory: true, multiple: true, title: "Elegir carpetas de proyectos" });
  if (Array.isArray(picked)) return picked;
  return typeof picked === "string" ? [picked] : [];
}

/** Cifra una clave para guardarla (solo este usuario de Windows en esta PC la puede leer). */
export function sealSecret(text: string): Promise<string> {
  return invoke<string>("seal_secret", { text });
}

export function openSecret(sealed: string): Promise<string> {
  return invoke<string>("open_secret", { sealed });
}

export interface DataLocation {
  dir: string;
  /** Si es la carpeta de siempre (y no una elegida). */
  default: boolean;
  backups: number;
  /** AAAA-MM-DD de la última copia diaria. */
  lastBackup: string | null;
}

export function dataLocation(): Promise<DataLocation> {
  return invoke<DataLocation>("data_location");
}

/** null = volver a la carpeta de siempre. */
export function setDataLocation(dir: string | null): Promise<DataLocation> {
  return invoke<DataLocation>("set_data_location", { dir });
}

export function openDataDir(): Promise<void> {
  return invoke("open_data_dir");
}

export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}
