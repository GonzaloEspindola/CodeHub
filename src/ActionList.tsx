import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { IconPlay, IconPlus, IconTrash } from "./icons";
import { KindTile, Modal, Switch } from "./ui";
import { ACTION_LABEL, newAction, terminalTitle, type ActionCfg, type ActionKind, type Folder, type Group } from "./types";

interface Props {
  group: Group;
  actions: ActionCfg[];
  onChange: (next: ActionCfg[]) => void;
  onRun: (action: ActionCfg) => void;
  label: string;
  /** Tipos que se pueden agregar, en orden. */
  addable: ActionKind[];
  /** Carpeta de las acciones nuevas. */
  defaultFolderId: string;
  /** Si se pasa, cada acción permite elegir en cuál de estas carpetas corre. */
  folders?: Folder[];
  /** Tarjetas extra al principio de la grilla (por ejemplo, el chat de Claude Code). */
  leading?: ReactNode;
}

const COMMAND_LABEL: Record<ActionKind, string> = {
  editor: "Comando",
  terminal: "Comando al iniciar",
  command: "Comando",
  url: "Dirección",
};

const COMMAND_PLACEHOLDER: Record<ActionKind, string> = {
  editor: "code .",
  terminal: "npm run dev",
  command: "docker compose up -d",
  url: "http://localhost:{port}",
};

const COMMAND_HINT: Record<ActionKind, string> = {
  editor: "Se ejecuta en la carpeta del proyecto. También sirve cursor ., webstorm {path}, etc. {path} se reemplaza por la ruta.",
  terminal: "Vacío abre una terminal sin comando. {path} se reemplaza por la ruta de la carpeta.",
  command: "Se ejecuta sin ventana, en la carpeta elegida. {path} se reemplaza por la ruta.",
  url: "{port} se reemplaza por el puerto que se detecta cuando el proyecto de esa carpeta levanta.",
};

const KIND_DESC: Record<ActionKind, string> = {
  editor: "Abre la carpeta en tu editor",
  terminal: "Abre una terminal y corre un comando",
  url: "Abre una dirección en el navegador",
  command: "Corre un comando sin ventana",
};

/** Nombre de cada acción: el escrito, o el tipo (numerado si se repite). */
function actionLabels(actions: ActionCfg[]): Record<string, string> {
  const seen: Partial<Record<ActionKind, number>> = {};
  const out: Record<string, string> = {};
  for (const a of actions) {
    const n = (seen[a.kind] ?? 0) + 1;
    seen[a.kind] = n;
    out[a.id] = a.name.trim() || (n > 1 ? `${ACTION_LABEL[a.kind]} ${n}` : ACTION_LABEL[a.kind]);
  }
  return out;
}

/** Acciones como tarjetas; cada una abre su detalle en una ventana. */
export default function ActionList(p: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const action = p.actions.find((a) => a.id === selected);
  const labels = actionLabels(p.actions);
  const offset = p.leading ? 1 : 0;

  const patch = (aid: string, change: Partial<ActionCfg>) =>
    p.onChange(p.actions.map((a) => (a.id === aid ? { ...a, ...change } : a)));
  const add = (kind: ActionKind) => {
    const created = newAction(kind, p.defaultFolderId);
    p.onChange([...p.actions, created]);
    setSelected(created.id);
  };

  return (
    <>
      <ul className="action-grid" aria-label={p.label}>
        {p.leading}
        {p.actions.map((a, i) => {
          const folder = p.folders?.find((f) => f.id === a.folderId);
          return (
            <ActionCard
              key={a.id}
              index={i + offset}
              kind={a.kind}
              name={labels[a.id]!}
              sub={a.command.trim() || (a.kind === "terminal" ? "Sin comando" : COMMAND_PLACEHOLDER[a.kind])}
              mono={a.command.trim() !== ""}
              meta={[folder?.name, a.kind === "terminal" ? (a.host === "wt" ? "Windows Terminal" : "VS Code") : null]
                .filter(Boolean)
                .join(" · ")}
              enabled={a.enabled}
              onToggle={(enabled) => patch(a.id, { enabled })}
              onOpen={() => setSelected(a.id)}
            />
          );
        })}
        <AddCard kinds={p.addable} onAdd={add} index={p.actions.length + offset} />
      </ul>

      {action && (
        <ActionSheet
          key={action.id}
          group={p.group}
          action={action}
          title={labels[action.id]!}
          folders={p.folders}
          onPatch={(change) => patch(action.id, change)}
          onRun={() => p.onRun(action)}
          onRemove={() => {
            setSelected(null);
            p.onChange(p.actions.filter((a) => a.id !== action.id));
          }}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

interface CardProps {
  kind: ActionKind | "claude";
  name: string;
  sub: string;
  mono?: boolean;
  meta?: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  toggleDisabled?: boolean;
  onOpen: () => void;
  index: number;
}

/** Tarjeta chica de una acción: ícono, nombre, comando e interruptor. Toda la tarjeta abre el detalle. */
export function ActionCard(p: CardProps) {
  return (
    <li className={p.enabled ? "action-card" : "action-card off"} style={{ "--i": p.index } as CSSProperties}>
      <div className="action-card-top">
        <KindTile kind={p.kind} />
        <Switch
          checked={p.enabled}
          onChange={p.onToggle}
          disabled={p.toggleDisabled}
          label={`${p.name}: ejecutar al abrir`}
        />
      </div>
      <button type="button" className="action-open" onClick={p.onOpen}>
        <span className="action-name">{p.name}</span>
        <span className={p.mono ? "action-sub mono" : "action-sub"} title={p.sub}>{p.sub}</span>
        {p.meta && <span className="action-meta">{p.meta}</span>}
      </button>
    </li>
  );
}

/** Tarjeta para agregar una acción: despliega un menú con los tipos. */
function AddCard({ kinds, onAdd, index }: { kinds: ActionKind[]; onAdd: (kind: ActionKind) => void; index: number }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLLIElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    root.current?.querySelector<HTMLElement>(".menu-item")?.focus();
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <li ref={root} className="add-card-wrap" style={{ "--i": index } as CSSProperties}>
      <button
        type="button"
        className={open ? "add-card open" : "add-card"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="add-card-icon"><IconPlus size={16} /></span>
        Agregar acción
      </button>
      {open && (
        <div className="menu" id={menuId} role="menu" aria-label="Tipo de acción">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setOpen(false);
                onAdd(k);
              }}
            >
              <KindTile kind={k} />
              <span className="menu-text">
                <span className="menu-title">{ACTION_LABEL[k]}</span>
                <span className="menu-desc">{KIND_DESC[k]}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

interface SheetProps {
  group: Group;
  action: ActionCfg;
  title: string;
  folders?: Folder[];
  onPatch: (change: Partial<ActionCfg>) => void;
  onRun: () => void;
  onRemove: () => void;
  onClose: () => void;
}

/** Detalle de una acción. Los cambios se guardan al escribir; «Listo» solo cierra. */
function ActionSheet({ group, action: a, title, folders, onPatch, onRun, onRemove, onClose }: SheetProps) {
  const id = useId();
  const named = a.kind === "terminal" || a.kind === "command";
  return (
    <Modal labelledBy={`${id}-t`} onClose={onClose} className="sheet">
      {(close) => (
        <>
          <div className="sheet-head">
            <KindTile kind={a.kind} size="lg" />
            <div className="sheet-title">
              <h2 id={`${id}-t`}>{title}</h2>
              <span className="muted small">{ACTION_LABEL[a.kind]}</span>
            </div>
          </div>

          <div className="setting">
            <div className="setting-text">
              <span className="setting-title">Ejecutar al abrir</span>
              <span className="muted small">Si está apagada, solo corre cuando la probás.</span>
            </div>
            <Switch checked={a.enabled} onChange={(enabled) => onPatch({ enabled })} label="Ejecutar al abrir" />
          </div>

          {(named || folders || a.kind === "terminal") && (
            <div className="field-row">
              {named && (
                <div className="field">
                  <label className="field-label" htmlFor={`${id}-name`}>Nombre</label>
                  <input
                    id={`${id}-name`}
                    type="text"
                    placeholder={a.kind === "terminal" ? terminalTitle(group, { ...a, name: "" }) : ACTION_LABEL[a.kind]}
                    value={a.name}
                    onChange={(e) => onPatch({ name: e.target.value })}
                  />
                </div>
              )}
              {folders && (
                <div className="field">
                  <label className="field-label" htmlFor={`${id}-dir`}>Carpeta</label>
                  <select id={`${id}-dir`} value={a.folderId} onChange={(e) => onPatch({ folderId: e.target.value })}>
                    {!folders.some((f) => f.id === a.folderId) && <option value={a.folderId}>Elegí una carpeta</option>}
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                </div>
              )}
              {a.kind === "terminal" && (
                <div className="field">
                  <label className="field-label" htmlFor={`${id}-host`}>Dónde abrirla</label>
                  <select id={`${id}-host`} value={a.host} onChange={(e) => onPatch({ host: e.target.value as ActionCfg["host"] })}>
                    <option value="vscode">En VS Code</option>
                    <option value="wt">Windows Terminal</option>
                  </select>
                </div>
              )}
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor={`${id}-cmd`}>{COMMAND_LABEL[a.kind]}</label>
            {/* Es una sola línea de comando: el área grande es para poder leerla entera, sin saltos. */}
            <textarea
              id={`${id}-cmd`}
              rows={3}
              spellCheck={false}
              placeholder={COMMAND_PLACEHOLDER[a.kind]}
              value={a.command}
              onChange={(e) => onPatch({ command: e.target.value.replace(/\r?\n/g, " ") })}
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            />
            <span className="muted small hint">{COMMAND_HINT[a.kind]}</span>
          </div>

          <div className="sheet-foot">
            <button type="button" className="btn-ghost danger" onClick={() => close(onRemove)}>
              <IconTrash size={15} />
              Quitar
            </button>
            <div className="sheet-foot-main">
              <button type="button" className="btn-secondary" onClick={onRun}>
                <IconPlay size={14} />
                Probar
              </button>
              <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
