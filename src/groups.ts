import { baseName, type Target } from "./AddFolderDialog";
import { defaultActions, defaultAutomation, getAutomation, type Category, type Folder, type Group, type Store } from "./types";

/** Carpetas que todavía no están en ningún grupo. */
export function freshPaths(store: Store, paths: string[]): string[] {
  const known = new Set(store.groups.flatMap((g) => g.folders.map((f) => f.path.toLowerCase())));
  return paths.filter((p) => !known.has(p.toLowerCase()));
}

/**
 * Agrega carpetas como proyectos: a un grupo existente, a uno nuevo, o un grupo por carpeta. Los grupos nuevos quedan
 * en `category`. Devuelve el store nuevo y los grupos que cambiaron.
 */
export function addFolders(store: Store, target: Target, paths: string[], category?: Category): { store: Store; touched: string[] } {
  const folders: Folder[] = paths.map((path) => ({ id: crypto.randomUUID(), name: baseName(path), path }));
  const newGroup = (name: string, fs: Folder[]): Group => {
    const group: Group = { id: crypto.randomUUID(), name, folders: fs, category };
    group.automation = defaultAutomation(group);
    return group;
  };
  if (target.kind === "existing") {
    const groups = store.groups.map((g) => {
      if (g.id !== target.groupId) return g;
      const a = getAutomation(g);
      return {
        ...g,
        folders: [...g.folders, ...folders],
        automation: { ...a, actions: [...a.actions, ...folders.flatMap(defaultActions)] },
      };
    });
    return { store: { ...store, groups }, touched: [target.groupId] };
  }
  const added = target.kind === "new" ? [newGroup(target.name, folders)] : folders.map((f) => newGroup(f.name, [f]));
  return { store: { ...store, groups: [...store.groups, ...added] }, touched: added.map((g) => g.id) };
}
