import { invoke } from "@tauri-apps/api/core";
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

export function saveStore(store: Store): Promise<void> {
  return invoke("save_store", { data: JSON.stringify(store, null, 2) });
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
