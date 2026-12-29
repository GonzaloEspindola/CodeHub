import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Folder, Group } from "./types";

/** working: está respondiendo. waiting: necesita permiso o una respuesta. done: terminó y todavía no lo viste. */
export type ClaudeState = "working" | "waiting" | "done";

export interface ClaudeSession {
  id: string;
  cwd: string;
  state: ClaudeState;
  at: number;
  /** Lo que le pediste (trabajando) o lo que dice que necesita (esperando). */
  detail?: string;
}

export interface HooksStatus {
  installed: boolean;
  /** Si CodeHub pudo abrir el puerto local donde llegan los avisos. */
  listening: boolean;
  path: string;
}

export const CLAUDE_LABEL: Record<ClaudeState, string> = {
  working: "Claude está trabajando",
  waiting: "Claude necesita tu atención",
  done: "Claude terminó",
};

/** Lo que más necesita tu atención primero. */
const PRIORITY: ClaudeState[] = ["waiting", "done", "working"];

/** Sesiones de Claude Code que avisaron a CodeHub, al día. */
export function useClaudeSessions(): ClaudeSession[] {
  const [sessions, setSessions] = useState<ClaudeSession[]>([]);
  useEffect(() => {
    invoke<ClaudeSession[]>("claude_sessions").then(setSessions, () => {});
    const un = listen<ClaudeSession[]>("claude-sessions", (e) => setSessions(e.payload));
    return () => {
      un.then((off) => off());
    };
  }, []);
  return sessions;
}

/** Normaliza rutas de Windows y de Git Bash (/d/...) para compararlas. */
function norm(path: string): string {
  return path
    .replace(/^\/([a-z])\//i, "$1:/")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Si la sesión corre en la carpeta del proyecto o en una subcarpeta. */
export function inFolder(session: ClaudeSession, folder: Folder): boolean {
  const cwd = norm(session.cwd);
  const root = norm(folder.path);
  return cwd === root || cwd.startsWith(root + "/");
}

export function sessionsOf(group: Group, sessions: ClaudeSession[]): ClaudeSession[] {
  return sessions.filter((s) => group.folders.some((f) => inFolder(s, f)));
}

/** El estado que se muestra para un conjunto de sesiones (un grupo, o todo). */
export function topState(sessions: ClaudeSession[]): ClaudeState | null {
  return PRIORITY.find((p) => sessions.some((s) => s.state === p)) ?? null;
}

/** Da por vistas las sesiones terminadas. */
export function ackClaude(sessions: ClaudeSession[]): void {
  const ids = sessions.filter((s) => s.state === "done").map((s) => s.id);
  if (ids.length > 0) invoke("claude_ack", { ids }).catch(() => {});
}

export function claudeHooks(): Promise<HooksStatus> {
  return invoke<HooksStatus>("claude_hooks");
}

export function connectClaude(on: boolean): Promise<HooksStatus> {
  return invoke<HooksStatus>("claude_connect", { on });
}

/** «hace 3 min», para el momento del último aviso. */
export function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 45) return "recién";
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  return `hace ${h} h`;
}
