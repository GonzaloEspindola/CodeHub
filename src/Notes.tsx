import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { openExternal, openSecret, sealSecret } from "./api";
import { IconCheck, IconCopy, IconEye, IconEyeOff, IconGlobe, IconKey, IconNotes, IconPencil, IconPlus, IconTrash } from "./icons";
import { IconButton, Modal } from "./ui";
import { newNote, type Credential, type Note } from "./types";

interface Props {
  notes: Note[];
  credentials: Credential[];
  onNotes: (next: Note[]) => void;
  onCredentials: (next: Credential[]) => void;
  onError: (message: string) => void;
}

const fullDate = (iso: string) =>
  new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Ctrl+Enter guarda, Escape cancela. */
const submitKeys = (save: () => void, cancel?: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    save();
  } else if (e.key === "Escape" && cancel) {
    e.stopPropagation();
    cancel();
  }
};

/** Notas del proyecto con fecha y, aparte, sus credenciales (cifradas). */
export default function Notes(p: Props) {
  return (
    <div className="notes">
      <NoteList notes={p.notes} onChange={p.onNotes} />
      <CredentialList credentials={p.credentials} onChange={p.onCredentials} onError={p.onError} />
    </div>
  );
}

function NoteList({ notes, onChange }: { notes: Note[]; onChange: (next: Note[]) => void }) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<string | null>(null);

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    onChange([newNote(text), ...notes]);
    setDraft("");
  };
  const save = (id: string, text: string) => {
    setEditing(null);
    const n = notes.find((x) => x.id === id);
    if (!n || n.text === text.trim()) return;
    if (!text.trim()) return;
    onChange(notes.map((x) => (x.id !== id ? x : { ...x, text: text.trim(), editedAt: new Date().toISOString() })));
  };
  const remove = async (n: Note) => {
    const ok = await ask("Se va a eliminar la nota.", { title: "Eliminar nota", kind: "warning", okLabel: "Eliminar", cancelLabel: "Cancelar" });
    if (ok) onChange(notes.filter((x) => x.id !== n.id));
  };

  return (
    <section className="notes-col" aria-labelledby="notes-title">
      <div className="notes-head">
        <h2 id="notes-title" className="section-label">Notas</h2>
        {notes.length > 0 && <span className="col-count">{notes.length}</span>}
      </div>

      <div className="task-new note-new">
        <textarea
          rows={3}
          placeholder="Escribí una nota…"
          aria-label="Nota nueva"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={submitKeys(add, () => setDraft(""))}
        />
        <div className="task-new-foot">
          <span className="muted small">Ctrl+Enter para guardar</span>
          <button type="button" className="btn-primary sm" disabled={!draft.trim()} onClick={add}>
            Agregar
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <p className="muted small notes-empty">
          <IconNotes size={14} /> Todavía no hay notas.
        </p>
      ) : (
        <ul className="note-list">
          {notes.map((n, i) => (
            <li key={n.id} className="note" style={{ "--i": Math.min(i, 8) } as CSSProperties}>
              {editing === n.id ? (
                <NoteEditor note={n} onSave={(text) => save(n.id, text)} onCancel={() => setEditing(null)} />
              ) : (
                <>
                  <div className="note-meta">
                    <time dateTime={n.createdAt}>{fullDate(n.createdAt)}</time>
                    {n.editedAt && <span title={`Editada el ${fullDate(n.editedAt)}`}>· editada</span>}
                    <span className="note-actions">
                      <IconButton label="Editar nota" onClick={() => setEditing(n.id)}>
                        <IconPencil size={14} />
                      </IconButton>
                      <IconButton label="Eliminar nota" onClick={() => remove(n)}>
                        <IconTrash size={14} />
                      </IconButton>
                    </span>
                  </div>
                  <p className="note-text" onDoubleClick={() => setEditing(n.id)}>{n.text}</p>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NoteEditor({ note, onSave, onCancel }: { note: Note; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(note.text);
  return (
    <div className="task-new note-edit">
      <textarea
        autoFocus
        rows={Math.min(12, Math.max(3, text.split("\n").length + 1))}
        aria-label="Editar nota"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={submitKeys(() => onSave(text), onCancel)}
      />
      <div className="task-new-foot">
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancelar</button>
        <button type="button" className="btn-primary sm" disabled={!text.trim()} onClick={() => onSave(text)}>
          Guardar
        </button>
      </div>
    </div>
  );
}

function CredentialList(p: { credentials: Credential[]; onChange: (next: Credential[]) => void; onError: (m: string) => void }) {
  /** La credencial que se edita; "new" para una nueva. */
  const [editing, setEditing] = useState<string | null>(null);
  const current = p.credentials.find((c) => c.id === editing);

  const save = (c: Credential) => {
    const exists = p.credentials.some((x) => x.id === c.id);
    p.onChange(exists ? p.credentials.map((x) => (x.id === c.id ? c : x)) : [...p.credentials, c]);
  };
  const remove = async (c: Credential) => {
    const ok = await ask(`Se va a eliminar «${c.name || "la credencial"}».`, {
      title: "Eliminar credencial",
      kind: "warning",
      okLabel: "Eliminar",
      cancelLabel: "Cancelar",
    });
    if (ok) p.onChange(p.credentials.filter((x) => x.id !== c.id));
  };

  return (
    <section className="notes-col" aria-labelledby="creds-title">
      <div className="notes-head">
        <h2 id="creds-title" className="section-label">Credenciales</h2>
        {p.credentials.length > 0 && <span className="col-count">{p.credentials.length}</span>}
        <button type="button" className="btn-ghost notes-head-add" onClick={() => setEditing("new")}>
          <IconPlus size={14} />
          Nueva
        </button>
      </div>

      {p.credentials.length === 0 ? (
        <button type="button" className="cred-empty" onClick={() => setEditing("new")}>
          <IconKey size={16} />
          Guardá usuarios, claves y tokens del proyecto
        </button>
      ) : (
        <ul className="cred-list">
          {p.credentials.map((c, i) => (
            <CredentialCard key={c.id} cred={c} index={i} onEdit={() => setEditing(c.id)} onRemove={() => remove(c)} onError={p.onError} />
          ))}
        </ul>
      )}

      <p className="muted small cred-hint">
        Las claves se guardan cifradas con tu usuario de Windows: solo se pueden leer en esta PC.
      </p>

      {editing && (
        <CredentialSheet cred={current} onSave={save} onClose={() => setEditing(null)} onError={p.onError} />
      )}
    </section>
  );
}

/** Copia al portapapeles y muestra un tilde un momento. */
function useCopy(onError: (m: string) => void) {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (what: string, text: string | (() => Promise<string>)) => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
      setCopied(what);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), 1400);
    } catch (e) {
      onError(String(e));
    }
  };
  return { copied, copy };
}

function CredentialCard(p: { cred: Credential; index: number; onEdit: () => void; onRemove: () => void; onError: (m: string) => void }) {
  const c = p.cred;
  const [shown, setShown] = useState<string | null>(null);
  const { copied, copy } = useCopy(p.onError);

  // Si cambia la clave guardada, se vuelve a ocultar.
  useEffect(() => setShown(null), [c.secret]);

  const toggle = async () => {
    if (shown !== null) return setShown(null);
    try {
      setShown(await openSecret(c.secret));
    } catch (e) {
      p.onError(String(e));
    }
  };

  return (
    <li className="cred" style={{ "--i": Math.min(p.index, 8) } as CSSProperties}>
      <div className="cred-head">
        <span className="cred-icon" aria-hidden="true"><IconKey size={15} /></span>
        <div className="cred-title">
          <span className="cred-name">{c.name || "Sin nombre"}</span>
          {c.url && (
            <button className="link inline cred-url" onClick={() => openExternal(withScheme(c.url)).catch((e) => p.onError(String(e)))}>
              <IconGlobe size={12} />
              {c.url.replace(/^https?:\/\//, "")}
            </button>
          )}
        </div>
        <span className="note-actions">
          <IconButton label="Editar credencial" onClick={p.onEdit}>
            <IconPencil size={14} />
          </IconButton>
          <IconButton label="Eliminar credencial" onClick={p.onRemove}>
            <IconTrash size={14} />
          </IconButton>
        </span>
      </div>
      <dl className="cred-fields">
        {c.user && (
          <div className="cred-field">
            <dt>Usuario</dt>
            <dd className="mono" title={c.user}>{c.user}</dd>
            <IconButton label={copied === "user" ? "Copiado" : "Copiar usuario"} onClick={() => copy("user", c.user)}>
              {copied === "user" ? <IconCheck size={14} /> : <IconCopy size={14} />}
            </IconButton>
          </div>
        )}
        {c.secret && (
          <div className="cred-field">
            <dt>Clave</dt>
            <dd className={shown === null ? "mono cred-mask" : "mono"}>{shown ?? "••••••••••"}</dd>
            <IconButton label={shown === null ? "Mostrar clave" : "Ocultar clave"} onClick={toggle}>
              {shown === null ? <IconEye size={14} /> : <IconEyeOff size={14} />}
            </IconButton>
            <IconButton label={copied === "secret" ? "Copiado" : "Copiar clave"} onClick={() => copy("secret", () => openSecret(c.secret))}>
              {copied === "secret" ? <IconCheck size={14} /> : <IconCopy size={14} />}
            </IconButton>
          </div>
        )}
      </dl>
    </li>
  );
}

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

function CredentialSheet(p: { cred?: Credential; onSave: (c: Credential) => void; onClose: () => void; onError: (m: string) => void }) {
  const id = useId();
  const [name, setName] = useState(p.cred?.name ?? "");
  const [user, setUser] = useState(p.cred?.user ?? "");
  const [url, setUrl] = useState(p.cred?.url ?? "");
  /** Vacío al editar = se deja la clave que había. */
  const [secret, setSecret] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const editing = !!p.cred;

  const submit = async (e: FormEvent, close: (then?: () => void) => void) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const sealed = secret ? await sealSecret(secret) : (p.cred?.secret ?? "");
      const next: Credential = {
        id: p.cred?.id ?? crypto.randomUUID(),
        createdAt: p.cred?.createdAt ?? new Date().toISOString(),
        name: name.trim(),
        user: user.trim(),
        url: url.trim(),
        secret: sealed,
      };
      close(() => {
        p.onSave(next);
        p.onClose();
      });
    } catch (err) {
      setBusy(false);
      p.onError(String(err));
    }
  };

  return (
    <Modal labelledBy={`${id}-t`} onClose={p.onClose} className="sheet">
      {(close) => (
        <form className="cred-form" onSubmit={(e) => submit(e, close)}>
          <div className="sheet-head">
            <span className="setting-icon"><IconKey size={18} /></span>
            <div className="sheet-title">
              <h2 id={`${id}-t`}>{editing ? "Editar credencial" : "Nueva credencial"}</h2>
              <span className="muted small">
                {editing ? `Creada el ${fullDate(p.cred!.createdAt)}` : "La clave se guarda cifrada."}
              </span>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>Nombre</label>
            <input id={`${id}-name`} type="text" autoFocus placeholder="Base de datos de staging" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor={`${id}-user`}>Usuario</label>
              <input id={`${id}-user`} type="text" autoComplete="off" spellCheck={false} value={user} onChange={(e) => setUser(e.target.value)} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor={`${id}-secret`}>Clave o token</label>
              <div className="secret-input">
                <input
                  id={`${id}-secret`}
                  type={visible ? "text" : "password"}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={editing && p.cred!.secret ? "Sin cambios" : ""}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
                <IconButton label={visible ? "Ocultar" : "Mostrar"} tip={false} onClick={() => setVisible((v) => !v)}>
                  {visible ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                </IconButton>
              </div>
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-url`}>Dirección (opcional)</label>
            <input id={`${id}-url`} type="text" spellCheck={false} placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>

          <div className="sheet-foot">
            <button type="button" className="btn-ghost" onClick={() => close()}>Cancelar</button>
            <button type="submit" className="btn-primary" disabled={!name.trim() || busy}>
              {editing ? "Guardar" : "Agregar"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
