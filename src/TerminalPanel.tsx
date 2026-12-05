import { useEffect, useMemo, useRef, useState } from "react";
import { openExternal, repoDetails } from "./api";
import { IconArrowUpRight, IconBranch, IconPlay, IconPlus, IconX } from "./icons";
import { gitSwitch, type Term, type useTerminals } from "./terminal";
import type { Folder, RepoDetails } from "./types";

type Terminals = ReturnType<typeof useTerminals>;

/** Los scripts que más se usan para levantar un proyecto van primero. */
const FIRST = ["dev", "start", "serve", "watch", "build", "test", "lint", "preview"];

function useDetails(path: string, version: number) {
  const [details, setDetails] = useState<RepoDetails | null>(null);
  useEffect(() => {
    let alive = true;
    repoDetails(path).then((d) => alive && setDetails(d), () => alive && setDetails(null));
    return () => {
      alive = false;
    };
  }, [path, version]);
  return details;
}

/** La terminal del proyecto: pestañas (varias a la vez), scripts a un clic, la salida y la línea de comandos. */
export function TerminalPanel({
  folder,
  terminals,
  activeId,
  onActive,
}: {
  folder: Folder;
  terminals: Terminals;
  activeId: string | null;
  onActive: (id: string) => void;
}) {
  const mine = terminals.terms.filter((t) => t.folderId === folder.id);
  const active = mine.find((t) => t.id === activeId) ?? mine[0] ?? null;
  const details = useDetails(folder.path, 0);
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [hIndex, setHIndex] = useState(-1);
  const out = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Siempre hay al menos una terminal en el proyecto (una sola vez por proyecto, aunque el efecto corra dos veces).
  const created = useRef<string | null>(null);
  useEffect(() => {
    if (mine.length === 0) {
      if (created.current === folder.id) return;
      created.current = folder.id;
      onActive(terminals.create(folder.id, folder.path));
      return;
    }
    created.current = null;
    if (active && active.id !== activeId) {
      onActive(active.id);
    }
  }, [folder.id, mine.length, activeId]);

  const lineCount = active?.lines.length ?? 0;
  const tailLen = active?.lines[lineCount - 1]?.text.length ?? 0;
  useEffect(() => {
    const el = out.current;
    // Sigue el final salvo que hayas subido a leer algo.
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [lineCount, tailLen]);
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
    input.current?.focus();
  }, [active?.id]);

  const scripts = useMemo(() => {
    const list = [...(details?.scripts ?? [])];
    const rank = (s: string) => (FIRST.indexOf(s) + 1 || 99);
    return list.sort((a, b) => rank(a) - rank(b)).slice(0, 8);
  }, [details]);
  const pm = details?.packageManager ?? "npm";

  /** Corre en la terminal activa; si está ocupada, abre otra (así podés tener el front y el back a la vez). */
  const runHere = (cmd: string) => {
    if (active && !active.running) terminals.run(active.id, cmd);
    else onActive(terminals.create(folder.id, folder.path, cmd));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = draft.trim();
    if (!cmd || !active) return;
    setDraft("");
    setHIndex(-1);
    if (!active.running) setHistory((h) => [cmd, ...h.filter((x) => x !== cmd)].slice(0, 50));
    terminals.run(active.id, cmd);
  };

  return (
    <div className="term">
      <div className="term-tabs" role="tablist" aria-label="Terminales">
        {mine.map((t) => (
          <div key={t.id} className={t.id === active?.id ? "term-tab active" : "term-tab"} role="tab" aria-selected={t.id === active?.id}>
            <button type="button" className="term-tab-main" onClick={() => onActive(t.id)} title={t.running ?? t.cwd}>
              <span className={t.running ? "term-led on" : t.lastExit !== null && t.lastExit !== 0 ? "term-led fail" : "term-led"} aria-hidden="true" />
              {t.title}
            </button>
            <button type="button" className="term-tab-x" aria-label={`Cerrar ${t.title}`} onClick={() => terminals.close(t.id)}>
              <IconX size={10} />
            </button>
          </div>
        ))}
        <button type="button" className="term-tab-add" aria-label="Nueva terminal" title="Nueva terminal" onClick={() => onActive(terminals.create(folder.id, folder.path))}>
          <IconPlus size={12} />
        </button>
        {active?.url && (
          <button type="button" className="term-url" title="Abrir en el navegador" onClick={() => openExternal(active.url!).catch(() => {})}>
            {active.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
            <IconArrowUpRight size={10} />
          </button>
        )}
      </div>

      {scripts.length > 0 && (
        <div className="term-scripts" aria-label="Scripts del proyecto">
          {scripts.map((s) => (
            <button
              key={s}
              type="button"
              className="term-script"
              title={`${pm} run ${s}${active?.running ? " (en una terminal nueva)" : ""}`}
              onClick={() => runHere(`${pm} run ${s}`)}
            >
              <IconPlay size={9} />
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="term-out" ref={out} onClick={() => window.getSelection()?.isCollapsed && input.current?.focus()}>
        {active?.lines.length === 0 && (
          <div className="term-hint">
            {scripts.length > 0
              ? `Tocá un script de arriba (por ejemplo «${scripts[0]}») o escribí un comando. Corre en PowerShell, en ${folder.name}.`
              : `Escribí un comando. Corre en PowerShell, en ${folder.name}.`}
          </div>
        )}
        {active?.lines.map((l, i) => (
          <div key={i} className={`term-line ${l.kind}`}>
            {l.kind === "cmd" ? <><span className="term-prompt">›</span> {l.text}</> : l.text || " "}
          </div>
        ))}
      </div>

      <form className="term-input" onSubmit={submit}>
        <span className="term-cwd" title={active?.cwd}>
          {active?.running ? "↳ entrada" : (active?.cwd.split(/[\\/]/).filter(Boolean).pop() ?? folder.name) + " ›"}
        </span>
        <input
          ref={input}
          type="text"
          spellCheck={false}
          autoComplete="off"
          placeholder={active?.running ? `Corriendo «${active.running}» · escribí para responderle` : "npm run dev, git pull, …"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && history.length > 0) {
              e.preventDefault();
              const i = Math.min(hIndex + 1, history.length - 1);
              setHIndex(i);
              setDraft(history[i]!);
            } else if (e.key === "ArrowDown" && hIndex >= 0) {
              e.preventDefault();
              const i = hIndex - 1;
              setHIndex(i);
              setDraft(i < 0 ? "" : history[i]!);
            } else if (e.key === "c" && e.ctrlKey && active?.running && window.getSelection()?.isCollapsed) {
              e.preventDefault();
              terminals.stop(active.id);
            }
          }}
        />
        {active?.running ? (
          <button type="button" className="term-stop" onClick={() => terminals.stop(active.id)} title="Detener (Ctrl+C)">
            <span className="chat-stop-square" /> Detener
          </button>
        ) : (
          <button type="button" className="term-clear" onClick={() => active && terminals.clear(active.id)} title="Limpiar">
            Limpiar
          </button>
        )}
      </form>
    </div>
  );
}

/** La rama actual; al tocarla, la lista para cambiar (con buscador). */
export function BranchPicker({
  path,
  branch,
  isRepo,
  onSwitched,
  onError,
}: {
  path: string;
  branch: string | null;
  isRepo: boolean;
  onSwitched: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setBranches(null);
    setFilter("");
    repoDetails(path).then((d) => setBranches(d.branches), () => setBranches([]));
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open, path]);

  if (!isRepo) return <span className="muted">sin git</span>;

  const shown = (branches ?? []).filter((b) => b.toLowerCase().includes(filter.trim().toLowerCase()));
  const pick = async (b: string) => {
    if (b === branch) return setOpen(false);
    setBusy(true);
    try {
      await gitSwitch(path, b);
      onSwitched(`Cambiaste a la rama ${b}.`);
      setOpen(false);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="branch" ref={box}>
      <button type="button" className="branch-btn" aria-expanded={open} title="Cambiar de rama" onClick={() => setOpen((o) => !o)}>
        <IconBranch size={12} />
        {branch ?? "…"}
      </button>
      {open && (
        <div className="branch-menu" role="listbox" aria-label="Ramas">
          <input
            autoFocus
            className="branch-filter"
            placeholder="Buscar rama…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) pick(shown[0]);
              if (e.key === "Escape") setOpen(false);
            }}
          />
          <div className="branch-list">
            {branches === null && <div className="branch-empty">Cargando…</div>}
            {branches !== null && shown.length === 0 && <div className="branch-empty">No hay ramas que coincidan.</div>}
            {shown.map((b) => (
              <button key={b} type="button" role="option" aria-selected={b === branch} className={b === branch ? "branch-item current" : "branch-item"} disabled={busy} onClick={() => pick(b)}>
                {b}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export type { Term };
