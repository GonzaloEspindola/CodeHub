import { useId, useState } from "react";
import {
  ACTION_LABEL,
  newAction,
  terminalTitle,
  type ActionCfg,
  type ActionKind,
  type Automation,
  type GitInfo,
  type Group,
} from "./types";

export interface Summary {
  label: string;
  tone: "ok" | "warn" | "info" | "none";
}

interface Props {
  group: Group;
  automation: Automation;
  infos: Record<string, GitInfo>;
  icons: Record<string, string | null>;
  summarize: (info?: GitInfo) => Summary;
  onAutomation: (next: Automation) => void;
  onRunAction: (action: ActionCfg) => void;
  onOpenFolder: (folderId: string) => void;
  onRemoveFolder: (folderId: string) => void;
  onAddFolder: () => void;
  onRemoveGroup: () => void;
}

const COMMAND_PLACEHOLDER: Record<ActionKind, string> = {
  editor: "code .   (también: cursor ., webstorm {path} …)",
  terminal: "sin comando = terminal vacía; o por ejemplo npm run dev",
  command: "por ejemplo docker compose up -d",
  url: "http://localhost:{port}  (el puerto se detecta al levantar el proyecto)",
};

const ADDABLE: ActionKind[] = ["editor", "terminal", "command", "url"];

export default function GroupPanel(p: Props) {
  const { group, automation } = p;
  const id = useId();
  const [tab, setTab] = useState("general");
  const active = tab === "general" || group.folders.some((f) => f.id === tab) ? tab : "general";
  const folder = group.folders.find((f) => f.id === active);

  const patch = (aid: string, change: Partial<ActionCfg>) =>
    p.onAutomation({ ...automation, actions: automation.actions.map((a) => (a.id === aid ? { ...a, ...change } : a)) });
  const remove = (aid: string) => p.onAutomation({ ...automation, actions: automation.actions.filter((a) => a.id !== aid) });
  const add = (kind: ActionKind, folderId: string) =>
    p.onAutomation({ ...automation, actions: [...automation.actions, newAction(kind, folderId)] });

  return (
    <div className="panel">
      <div className="tabs sub" role="tablist" aria-label={`Acciones de ${group.name}`}>
        <button role="tab" id={`${id}-general`} aria-selected={active === "general"} className={active === "general" ? "tab active" : "tab"} onClick={() => setTab("general")}>
          General
        </button>
        {group.folders.map((f) => (
          <button key={f.id} role="tab" id={`${id}-${f.id}`} aria-selected={active === f.id} className={active === f.id ? "tab active" : "tab"} onClick={() => setTab(f.id)}>
            {f.name}
          </button>
        ))}
      </div>

      {active === "general" && (
        <div className="panel-body" role="tabpanel" aria-labelledby={`${id}-general`}>
          <label className="radio">
            <input
              type="checkbox"
              checked={automation.joinFolders !== false}
              onChange={(e) => p.onAutomation({ ...automation, joinFolders: e.target.checked })}
            />
            Abrir las carpetas juntas en una sola ventana de VS Code
            <span className="muted small">crea un workspace con todas las carpetas del grupo</span>
          </label>
          <p className="panel-note">
            <strong>Abrir</strong> ejecuta, en cada carpeta del grupo, las acciones que tengan la casilla marcada. Las
            acciones se definen en la pestaña de cada carpeta, con su comando editable.
          </p>
          <p className="panel-note muted">
            Las terminales integradas en VS Code se crean con un <span className="mono">.vscode/tasks.json</span> que
            CodeHub genera (y oculta de git). La primera vez, VS Code pregunta si permitís tareas automáticas: elegí
            «Permitir».
          </p>
          <div className="panel-actions">
            <button className="link" onClick={p.onAddFolder}>Agregar carpeta</button>
            <button className="link danger" onClick={p.onRemoveGroup}>Quitar grupo</button>
          </div>
        </div>
      )}

      {folder && (
        <div className="panel-body" role="tabpanel" aria-labelledby={`${id}-${folder.id}`}>
          <FolderHeader {...p} folderId={folder.id} />

          <div className="field-group">
            <div className="section-label">Acciones al abrir</div>
            {automation.actions.filter((a) => a.folderId === folder.id).length === 0 && (
              <div className="muted small">Esta carpeta no tiene acciones.</div>
            )}
            {automation.actions
              .filter((a) => a.folderId === folder.id)
              .map((a) => (
                <div key={a.id} className={a.enabled ? "action-row" : "action-row off"}>
                  <input
                    type="checkbox"
                    aria-label={`Ejecutar «${ACTION_LABEL[a.kind]}» al abrir`}
                    checked={a.enabled}
                    onChange={(e) => patch(a.id, { enabled: e.target.checked })}
                  />
                  <div className="action-kind">{ACTION_LABEL[a.kind]}</div>
                  {a.kind === "terminal" || a.kind === "command" ? (
                    <input
                      type="text"
                      aria-label={`Nombre de la acción ${ACTION_LABEL[a.kind]}`}
                      placeholder={a.kind === "terminal" ? terminalTitle(group, { ...a, name: "" }) : "Nombre"}
                      value={a.name}
                      onChange={(e) => patch(a.id, { name: e.target.value })}
                    />
                  ) : (
                    <span />
                  )}
                  <input
                    type="text"
                    className="mono"
                    aria-label={`Comando de ${ACTION_LABEL[a.kind]}`}
                    placeholder={COMMAND_PLACEHOLDER[a.kind]}
                    value={a.command}
                    onChange={(e) => patch(a.id, { command: e.target.value })}
                  />
                  {a.kind === "terminal" ? (
                    <select
                      aria-label="Dónde abrir la terminal"
                      value={a.host}
                      onChange={(e) => patch(a.id, { host: e.target.value as ActionCfg["host"] })}
                    >
                      <option value="vscode">En VS Code</option>
                      <option value="wt">Windows Terminal</option>
                    </select>
                  ) : (
                    <span />
                  )}
                  <button className="icon-btn" title="Probar esta acción" aria-label={`Probar ${ACTION_LABEL[a.kind]}`} onClick={() => p.onRunAction(a)}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
                  </button>
                  <button className="icon-btn danger" title="Quitar esta acción" aria-label={`Quitar ${ACTION_LABEL[a.kind]}`} onClick={() => remove(a.id)}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
                  </button>
                </div>
              ))}
            <div className="add-actions">
              <span className="muted small">Agregar</span>
              {ADDABLE.map((k) => (
                <button key={k} className="link" onClick={() => add(k, folder.id)}>{ACTION_LABEL[k]}</button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FolderHeader(p: Props & { folderId: string }) {
  const folder = p.group.folders.find((f) => f.id === p.folderId)!;
  const info = p.infos[folder.path];
  const s = p.summarize(info);
  const icon = p.icons[folder.path];
  return (
    <div className="folder-head">
      <span className="fav" aria-hidden="true">
        {icon ? <img src={icon} alt="" /> : folder.name.slice(0, 2).toUpperCase()}
      </span>
      <div className="folder-main">
        <div className="mono folder-name">{folder.name}</div>
        <div className="mono muted small" title={folder.path}>{folder.path}</div>
      </div>
      <span className="mono small branch">{info?.isRepo ? info.branch : ""}</span>
      <span className={`row-status tone-${s.tone}`}>
        <span className="dot" aria-hidden="true" />
        {s.label}
      </span>
      <button className="btn-secondary" onClick={() => p.onOpenFolder(folder.id)}>Abrir solo esta</button>
      <button className="link danger" onClick={() => p.onRemoveFolder(folder.id)}>Quitar</button>
    </div>
  );
}
