import type { GitInfo, Group, Summary } from "./types";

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
