import { useEffect, useId, useMemo, useState } from "react";
import { gitInfo } from "./api";
import type { GitInfo, Group } from "./types";

export type Target =
  | { kind: "existing"; groupId: string }
  | { kind: "new"; name: string }
  /** Cada carpeta pasa a ser su propio proyecto. */
  | { kind: "each" };

interface Props {
  paths: string[];
  groups: Group[];
  defaultGroupId?: string;
  /** Recibe solo las carpetas nuevas (las ya agregadas se descartan). */
  onConfirm: (target: Target, paths: string[]) => void;
  onCancel: () => void;
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

type Mode = "existing" | "new" | "each";

export default function AddFolderDialog({ paths, groups, defaultGroupId, onConfirm, onCancel }: Props) {
  const id = useId();

  const owner = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) for (const f of g.folders) map.set(f.path.toLowerCase(), g.name);
    return map;
  }, [groups]);
  const fresh = useMemo(() => paths.filter((p) => !owner.has(p.toLowerCase())), [paths, owner]);

  const hasGroups = groups.length > 0;
  const multiple = fresh.length > 1;
  const [mode, setMode] = useState<Mode>(() =>
    defaultGroupId ? "existing" : multiple ? "new" : hasGroups ? "existing" : "new",
  );
  const [groupId, setGroupId] = useState(defaultGroupId ?? groups[0]?.id ?? "");
  const [newName, setNewName] = useState(baseName(fresh[0] ?? paths[0] ?? ""));
  const [infos, setInfos] = useState<Record<string, GitInfo>>({});

  useEffect(() => {
    let alive = true;
    Promise.all(paths.map(async (p) => [p, await gitInfo(p)] as const)).then(
      (entries) => alive && setInfos(Object.fromEntries(entries)),
    );
    return () => {
      alive = false;
    };
  }, [paths]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const canSubmit =
    fresh.length > 0 && (mode === "existing" ? groupId !== "" : mode === "new" ? newName.trim() !== "" : true);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onConfirm(
      mode === "existing" ? { kind: "existing", groupId } : mode === "new" ? { kind: "new", name: newName.trim() } : { kind: "each" },
      fresh,
    );
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} onSubmit={submit}>
        <h2 id={`${id}-t`}>{paths.length === 1 ? "Agregar carpeta" : `Agregar ${paths.length} carpetas`}</h2>

        <ul className="path-list">
          {paths.map((p) => {
            const dup = owner.get(p.toLowerCase());
            const info = infos[p];
            return (
              <li key={p} className="path-item">
                <div className="path-main">
                  <div className="mono path-name">{baseName(p)}</div>
                  <div className="mono muted path" title={p}>{p}</div>
                </div>
                <span className="path-status">
                  {dup ? (
                    <>
                      <span className="dot dot-warn" aria-hidden="true" />
                      Ya está en «{dup}»
                    </>
                  ) : !info ? (
                    <span className="muted">Revisando…</span>
                  ) : info.isRepo ? (
                    <>
                      <span className="dot dot-ok" aria-hidden="true" />
                      <span className="mono">{info.branch}</span>
                    </>
                  ) : (
                    <>
                      <span className="dot" aria-hidden="true" />
                      <span className="muted">sin git</span>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>

        {fresh.length === 0 ? (
          <div className="notice" role="alert">Todas las carpetas elegidas ya están agregadas.</div>
        ) : (
          <fieldset className="field-group">
            <legend>Grupo</legend>

            {hasGroups && (
              <div className="choice">
                <label className="radio">
                  <input type="radio" name={`${id}-m`} checked={mode === "existing"} onChange={() => setMode("existing")} />
                  Agregar a un grupo existente
                </label>
                {mode === "existing" && (
                  <select aria-label="Grupo existente" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div className="choice">
              <label className="radio">
                <input type="radio" name={`${id}-m`} checked={mode === "new"} onChange={() => setMode("new")} />
                {multiple ? "Crear un grupo nuevo con todas" : "Crear un grupo nuevo"}
              </label>
              {mode === "new" && (
                <input
                  type="text"
                  aria-label="Nombre del grupo nuevo"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  autoFocus
                />
              )}
            </div>

            {multiple && (
              <div className="choice">
                <label className="radio">
                  <input type="radio" name={`${id}-m`} checked={mode === "each"} onChange={() => setMode("each")} />
                  Un grupo por cada carpeta
                  <span className="muted small">cada una queda como proyecto separado</span>
                </label>
              </div>
            )}
          </fieldset>
        )}

        <div className="actions">
          <button type="button" className="link" onClick={onCancel}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={!canSubmit}>
            {fresh.length > 1 ? `Agregar ${fresh.length}` : "Agregar"}
          </button>
        </div>
      </form>
    </div>
  );
}
