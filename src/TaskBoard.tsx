import { useId, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { IconCheck, IconListPlus, IconNotes, IconPlus, IconTrash } from "./icons";
import { IconButton, Modal } from "./ui";
import { newTask, taskHistory, withStatus, type Task, type TaskStatus } from "./types";

interface Props {
  tasks: Task[];
  onChange: (next: Task[]) => void;
  /** Tarea para abrir al entrar (por ejemplo, la que se eligió en el dock). */
  initialTask?: string;
}

const COLUMNS: { id: TaskStatus; label: string }[] = [
  { id: "todo", label: "Pendiente" },
  { id: "doing", label: "En curso" },
  { id: "done", label: "Hecho" },
];

/** Una tarea por línea; quita viñetas, numeración y casillas de markdown al principio. */
export function parseBulk(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^(?:[-*•·–]\s+|\d+[.)]\s+|\[[ xX]?\]\s*)+/, "").trim())
    .filter(Boolean);
}

/** Tablero de tareas del proyecto: tres columnas, arrastrar para mover. */
export default function TaskBoard({ tasks, onChange, initialTask }: Props) {
  const [editing, setEditing] = useState<string | null>(initialTask ?? null);
  const [bulk, setBulk] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ status: TaskStatus; index: number } | null>(null);
  const task = tasks.find((t) => t.id === editing);

  /** Lleva la tarea a `status`, en la posición `index` de esa columna (sin contar la tarea misma). */
  const move = (id: string, status: TaskStatus, index: number) => {
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    const rest = tasks.filter((x) => x.id !== id);
    const column = rest.filter((x) => x.status === status);
    const before = column[index];
    const last = column[column.length - 1];
    const at = before ? rest.indexOf(before) : last ? rest.indexOf(last) + 1 : rest.length;
    rest.splice(at, 0, withStatus(t, status));
    onChange(rest);
  };

  const add = (titles: string[], status: TaskStatus) => onChange([...tasks, ...titles.map((t) => newTask(t, status))]);
  const patch = (id: string, change: Partial<Task>) =>
    onChange(tasks.map((t) => (t.id !== id ? t : { ...withStatus(t, change.status ?? t.status), ...change, status: change.status ?? t.status })));
  const remove = (id: string) => onChange(tasks.filter((t) => t.id !== id));

  const toggleDone = (t: Task) =>
    t.status === "done" ? move(t.id, "todo", tasks.filter((x) => x.status === "todo").length) : move(t.id, "done", 0);

  const clearDone = async () => {
    const n = tasks.filter((t) => t.status === "done").length;
    const ok = await ask(`Se van a eliminar ${n === 1 ? "la tarea hecha" : `las ${n} tareas hechas`}.`, {
      title: "Limpiar hechas",
      kind: "warning",
      okLabel: "Eliminar",
      cancelLabel: "Cancelar",
    });
    if (ok) onChange(tasks.filter((t) => t.status !== "done"));
  };

  const onDragOver = (e: DragEvent<HTMLElement>, status: TaskStatus) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // La posición es la de la primera tarjeta cuya mitad queda debajo del puntero.
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-task]")].filter((el) => el.dataset.task !== drag);
    let index = cards.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (index === -1) index = cards.length;
    setDrop((prev) => (prev?.status === status && prev.index === index ? prev : { status, index }));
  };

  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };

  const counts = Object.fromEntries(COLUMNS.map((c) => [c.id, tasks.filter((t) => t.status === c.id).length])) as Record<TaskStatus, number>;

  return (
    <div className="board-wrap">
      <div className="board-bar">
        <span className="muted small">
          {tasks.length === 0
            ? "Sin tareas todavía. Agregalas una por una o cargá una lista entera."
            : `${counts.todo} pendientes · ${counts.doing} en curso · ${counts.done} hechas`}
        </span>
        <button className="btn-secondary" onClick={() => setBulk(true)}>
          <IconListPlus size={15} />
          Cargar en lote
        </button>
      </div>

      <div className="board">
        {COLUMNS.map((c) => {
          const items = tasks.filter((t) => t.status === c.id);
          const line = <li key="drop-line" className="drop-line" aria-hidden="true" />;
          const lineAt = drop?.status === c.id ? drop.index : -1;
          // Las tarjetas sin contar la que se arrastra, para ubicar la línea donde caería.
          let k = 0;
          const rows: ReactNode[] = [];
          for (const t of items) {
            if (t.id !== drag) {
              if (k === lineAt) rows.push(line);
              k++;
            }
            rows.push(
              <TaskCard
                key={t.id}
                task={t}
                index={rows.length}
                dragging={t.id === drag}
                onOpen={() => setEditing(t.id)}
                onToggle={() => toggleDone(t)}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", t.title);
                  // Se marca después, para que la imagen que se arrastra sea la tarjeta normal.
                  setTimeout(() => setDrag(t.id));
                }}
                onDragEnd={endDrag}
              />,
            );
          }
          if (k === lineAt) rows.push(line);

          return (
            <section
              key={c.id}
              className={lineAt >= 0 ? "task-col over" : "task-col"}
              aria-label={c.label}
              onDragOver={(e) => onDragOver(e, c.id)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.status === c.id ? null : d));
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag && drop) move(drag, drop.status, drop.index);
                endDrag();
              }}
            >
              <header className="task-col-head">
                <span className={`dot task-dot-${c.id}`} aria-hidden="true" />
                {c.label}
                <span className="task-col-count">{items.length}</span>
                {c.id === "done" && items.length > 0 && (
                  <IconButton label="Eliminar las tareas hechas" tip="Limpiar hechas" onClick={clearDone}>
                    <IconTrash size={14} />
                  </IconButton>
                )}
              </header>
              <ul className="task-list">{rows}</ul>
              <QuickAdd onAdd={(title) => add([title], c.id)} />
            </section>
          );
        })}
      </div>

      {task && (
        <TaskSheet
          key={task.id}
          task={task}
          onPatch={(change) => patch(task.id, change)}
          onRemove={() => {
            setEditing(null);
            remove(task.id);
          }}
          onClose={() => {
            setEditing(null);
            // Una tarea a la que se le borró el título no tiene sentido guardarla.
            if (!task.title.trim()) remove(task.id);
          }}
        />
      )}

      {bulk && <BulkSheet onAdd={add} onClose={() => setBulk(false)} />}
    </div>
  );
}

interface CardProps {
  task: Task;
  index: number;
  dragging: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onDragStart: (e: DragEvent<HTMLLIElement>) => void;
  onDragEnd: () => void;
}

function TaskCard({ task: t, index, dragging, onOpen, onToggle, onDragStart, onDragEnd }: CardProps) {
  const done = t.status === "done";
  return (
    <li
      data-task={t.id}
      className={["task-card", done && "done", dragging && "dragging"].filter(Boolean).join(" ")}
      style={{ "--i": index } as CSSProperties}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <button
        type="button"
        className="task-check"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? "Marcar como pendiente" : "Marcar como hecha"}
        onClick={onToggle}
      >
        {done && <IconCheck size={12} strokeWidth={3} />}
      </button>
      <button type="button" className="task-open" onClick={onOpen}>
        <span className="task-title">{t.title}</span>
        <span className="task-meta">
          <span title={`Creada el ${fullDate(t.createdAt)}`}>{shortDate(t.createdAt)}</span>
          {t.status !== "todo" && (
            <span title={`${STATUS_LABEL[t.status]} desde el ${fullDate(since(t))}`}>
              · {STATUS_LABEL[t.status].toLowerCase()} {shortDate(since(t))}
            </span>
          )}
          {t.notes.trim() && (
            <span className="task-has-notes">
              <IconNotes size={12} />
              Notas
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** Al pie de cada columna: un botón que se convierte en un campo para escribir tareas seguidas. */
function QuickAdd({ onAdd }: { onAdd: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  const submit = () => {
    const v = text.trim();
    if (v) onAdd(v);
    setText("");
  };
  const close = () => {
    setOpen(false);
    setText("");
  };

  if (!open) {
    return (
      <button type="button" className="task-add" onClick={() => setOpen(true)}>
        <IconPlus size={14} />
        Agregar tarea
      </button>
    );
  }
  return (
    <div className="task-new">
      <textarea
        autoFocus
        rows={2}
        aria-label="Nueva tarea"
        placeholder="¿Qué hay que hacer?"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            close();
          }
        }}
        onBlur={() => !text.trim() && close()}
      />
      <div className="task-new-foot">
        <span className="muted small">Enter agrega · Esc cierra</span>
        {/* mousedown no debe sacar el foco del campo antes del clic. */}
        <button type="button" className="btn-primary sm" onMouseDown={(e) => e.preventDefault()} onClick={submit}>
          Agregar
        </button>
      </div>
    </div>
  );
}

function StatusPicker({ value, onChange, label }: { value: TaskStatus; onChange: (s: TaskStatus) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {COLUMNS.map((c) => (
        <button key={c.id} type="button" aria-pressed={value === c.id} onClick={() => onChange(c.id)}>
          <span className={`dot task-dot-${c.id}`} aria-hidden="true" />
          {c.label}
        </button>
      ))}
    </div>
  );
}

const STATUS_LABEL: Record<TaskStatus, string> = { todo: "Pendiente", doing: "En curso", done: "Hecha" };

const fullDate = (iso: string) =>
  new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** «hoy», «ayer» o «12 oct» (con año si no es este). */
function shortDate(iso: string): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 86_400_000);
  if (diff === 0) return "hoy";
  if (diff === 1) return "ayer";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("es", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Desde cuándo está en el estado actual. */
const since = (t: Task) => taskHistory(t).slice(-1)[0].at;

function TaskSheet(p: { task: Task; onPatch: (c: Partial<Task>) => void; onRemove: () => void; onClose: () => void }) {
  const id = useId();
  const t = p.task;
  return (
    <Modal labelledBy={`${id}-t`} onClose={p.onClose} className="sheet">
      {(close) => (
        <>
          <div className="sheet-title">
            <h2 id={`${id}-t`}>Tarea</h2>
            <span className="muted small">Creada el {fullDate(t.createdAt)}</span>
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${id}-title`}>Título</label>
            <textarea id={`${id}-title`} className="prose" rows={3} value={t.title} onChange={(e) => p.onPatch({ title: e.target.value })} />
          </div>

          <div className="field">
            <span className="field-label">Estado</span>
            <StatusPicker label="Estado" value={t.status} onChange={(status) => p.onPatch({ status })} />
          </div>

          <div className="field">
            <span className="field-label">Historial</span>
            <ol className="task-history">
              {taskHistory(t).map((h, i) => (
                <li key={i}>
                  <span className={`dot task-dot-${h.status}`} aria-hidden="true" />
                  <span className="task-history-what">{i === 0 ? `Creada · ${STATUS_LABEL[h.status].toLowerCase()}` : STATUS_LABEL[h.status]}</span>
                  <time dateTime={h.at}>{fullDate(h.at)}</time>
                </li>
              ))}
            </ol>
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${id}-notes`}>Notas</label>
            <textarea
              id={`${id}-notes`}
              className="prose"
              rows={5}
              placeholder="Detalles, links, criterios para darla por hecha…"
              value={t.notes}
              onChange={(e) => p.onPatch({ notes: e.target.value })}
            />
          </div>

          <div className="sheet-foot">
            <button type="button" className="btn-ghost danger" onClick={() => close(p.onRemove)}>
              <IconTrash size={15} />
              Eliminar
            </button>
            <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function BulkSheet(p: { onAdd: (titles: string[], status: TaskStatus) => void; onClose: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<TaskStatus>("todo");
  const items = parseBulk(text);

  return (
    <Modal labelledBy={`${id}-t`} onClose={p.onClose} className="sheet wide">
      {(close) => (
        <>
          <div className="sheet-head">
            <span className="setting-icon"><IconListPlus size={18} /></span>
            <div className="sheet-title">
              <h2 id={`${id}-t`}>Cargar tareas en lote</h2>
              <span className="muted small">Pegá una lista: cada línea se convierte en una tarea.</span>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${id}-text`}>Lista</label>
            <textarea
              id={`${id}-text`}
              className="prose"
              rows={8}
              autoFocus
              placeholder={"Sacar el chip de la cantidad de páginas\nDejar los botones solo con ícono\nPermitir quitar varios productos asociados"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <span className="muted small hint">Las líneas vacías se ignoran. Se quitan viñetas y numeración (-, *, •, 1., [ ]).</span>
          </div>

          <div className="field">
            <span className="field-label">Agregar en</span>
            <StatusPicker label="Columna" value={status} onChange={setStatus} />
          </div>

          {items.length > 0 && (
            <div className="field reveal">
              <span className="field-label">Vista previa · {items.length} {items.length === 1 ? "tarea" : "tareas"}</span>
              <ol className="bulk-preview">
                {items.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
            </div>
          )}

          <div className="sheet-foot">
            <button type="button" className="btn-ghost" onClick={() => close()}>Cancelar</button>
            <button
              type="button"
              className="btn-primary"
              disabled={items.length === 0}
              onClick={() => close(() => {
                p.onAdd(items, status);
                p.onClose();
              })}
            >
              <IconPlus size={15} />
              {items.length > 1 ? `Agregar ${items.length} tareas` : "Agregar tarea"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
