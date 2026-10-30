import type { Folder, GitInfo, Group, Summary } from "./types";

export function folderSummary(info?: GitInfo): Summary {
  if (!info) return { label: "…", tone: "none" };
  if (!info.isRepo) return { label: "sin git", tone: "none" };
  if (info.changes > 0) return { label: `${info.changes} ${info.changes === 1 ? "cambio" : "cambios"}`, tone: "warn" };
  if (info.ahead > 0) return { label: `${info.ahead} sin push`, tone: "info" };
  return { label: "limpio", tone: "ok" };
}

export function groupSummary(group: Group, infos: Record<string, GitInfo>): Summary {
  let changes = 0;
  let ahead = 0;
  for (const f of group.folders) {
    const i = infos[f.path];
    if (i?.isRepo) {
      changes += i.changes;
      ahead += i.ahead;
    }
  }
  if (changes > 0) return { label: `${changes} ${changes === 1 ? "cambio" : "cambios"}`, tone: "warn" };
  if (ahead > 0) return { label: `${ahead} sin push`, tone: "info" };
  if (group.folders.length === 0) return { label: "vacío", tone: "none" };
  return { label: "limpio", tone: "ok" };
}

export interface TaskCount {
  todo: number;
  doing: number;
}

/** Tareas abiertas (pendientes y en curso) de unos proyectos. */
export function taskCount(folders: Folder[]): TaskCount {
  const tasks = folders.flatMap((f) => f.tasks ?? []);
  return { todo: tasks.filter((t) => t.status === "todo").length, doing: tasks.filter((t) => t.status === "doing").length };
}

/** «1 en curso · 3 pendientes», o null si no hay nada abierto. */
export function taskLabel({ todo, doing }: TaskCount): string | null {
  const parts = [doing > 0 && `${doing} en curso`, todo > 0 && `${todo} ${todo === 1 ? "pendiente" : "pendientes"}`];
  const text = parts.filter(Boolean).join(" · ");
  return text || null;
}

/** El punto de tareas: azul si hay algo en curso, ámbar si solo hay pendientes. */
export function taskTone({ todo, doing }: TaskCount): "doing" | "todo" | null {
  return doing > 0 ? "doing" : todo > 0 ? "todo" : null;
}
