import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Una línea de la terminal: lo que escribió el proceso (out/err), el comando que corriste o un aviso de CodeHub. */
export interface TermLine {
  kind: "out" | "err" | "cmd" | "info";
  text: string;
}

export interface Term {
  id: string;
  /** El proyecto (id de la carpeta) al que pertenece. */
  folderId: string;
  title: string;
  cwd: string;
  lines: TermLine[];
  /** Si la última línea todavía puede seguir (el proceso no escribió el salto de línea). */
  open: boolean;
  /** Lo que está corriendo ahora, o null. */
  running: string | null;
  /** La dirección local que imprimió un servidor (http://localhost:5173/), para abrirla con un clic. */
  url: string | null;
  lastExit: number | null;
  /** Se pidió detenerlo: el fin no se informa como error. */
  stopping?: boolean;
}

const MAX_LINES = 3000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007|\u001b[()][0-9A-B]/g;
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?[^\s'"<>)]*/i;

/** Suma un pedazo de salida: completa la última línea si quedó abierta y respeta los \r de las barras de progreso. */
function append(t: Term, chunk: string, kind: "out" | "err"): Term {
  const text = chunk.replace(ANSI, "").replace(/\r\n/g, "\n");
  if (!text) return t;
  const lines = [...t.lines];
  const parts = text.split("\n");
  parts.forEach((part, i) => {
    // Lo que va después del último \r reemplaza lo anterior de esa línea (así se ven las barras de progreso).
    const piece = part.includes("\r") ? part.slice(part.lastIndexOf("\r") + 1) : part;
    const last = lines[lines.length - 1];
    if (i === 0 && t.open && last && last.kind === kind) {
      lines[lines.length - 1] = { kind, text: part.includes("\r") ? piece : last.text + piece };
    } else if (i < parts.length - 1 || piece) {
      lines.push({ kind, text: piece });
    }
  });
  const url = t.url ?? text.match(LOCAL_URL)?.[0]?.replace("0.0.0.0", "localhost") ?? null;
  return { ...t, lines: lines.slice(-MAX_LINES), open: !text.endsWith("\n"), url };
}

const short = (cmd: string) => (cmd.length > 24 ? `${cmd.slice(0, 22)}…` : cmd);

const info = (t: Term, text: string): Term => ({ ...t, lines: [...t.lines, { kind: "info" as const, text }].slice(-MAX_LINES), open: false });

export function useTerminals() {
  const [terms, setTerms] = useState<Term[]>([]);

  const patch = useCallback((id: string, fn: (t: Term) => Term) => setTerms((list) => list.map((t) => (t.id === id ? fn(t) : t))), []);

  useEffect(() => {
    const out = listen<{ term: string; text: string; err: boolean }>("term-output", ({ payload: p }) =>
      patch(p.term, (t) => append(t, p.text, p.err ? "err" : "out")),
    );
    const exit = listen<{ term: string; code: number | null }>("term-exit", ({ payload: p }) =>
      patch(p.term, (t) => {
        // Si lo detuviste vos ya dice «Detenido»; si no, cómo terminó.
        const text = !t.running || t.stopping ? "" : p.code === 0 ? `✓ «${t.running}» terminó` : `✗ «${t.running}» salió con código ${p.code ?? "?"}`;
        const next = { ...t, running: null, stopping: false, lastExit: p.code, url: null };
        return text ? info(next, text) : next;
      }),
    );
    return () => {
      out.then((off) => off());
      exit.then((off) => off());
    };
  }, [patch]);

  /** Abre una terminal nueva en la carpeta del proyecto (y, si se pasa, corre ahí `command`). Devuelve su id. */
  const create = (folderId: string, cwd: string, command?: string): string => {
    const id = crypto.randomUUID();
    const cmd = command?.trim();
    setTerms((list) => {
      const n = list.filter((t) => t.folderId === folderId).length + 1;
      const base: Term = { id, folderId, title: `Terminal ${n}`, cwd, lines: [], open: false, running: null, url: null, lastExit: null };
      return [...list, cmd ? { ...base, title: short(cmd), running: cmd, lines: [{ kind: "cmd", text: cmd }] } : base];
    });
    if (cmd) invoke("term_run", { term: id, cwd, command: cmd }).catch((e) => patch(id, (x) => info({ ...x, running: null }, String(e))));
    return id;
  };

  const run = async (id: string, command: string) => {
    const t = terms.find((x) => x.id === id);
    if (!t) return;
    const cmd = command.trim();
    if (!cmd) return;
    // Lo que se escribe mientras corre algo va al proceso (por ejemplo, responder «y»).
    if (t.running) {
      patch(id, (x) => ({ ...x, lines: [...x.lines, { kind: "cmd" as const, text: cmd }], open: false }));
      await invoke("term_input", { term: id, text: cmd }).catch((e) => patch(id, (x) => info(x, String(e))));
      return;
    }
    if (/^(clear|cls)$/i.test(cmd)) return patch(id, (x) => ({ ...x, lines: [], open: false }));
    const cd = cmd.match(/^(?:cd|set-location|sl)(?:\s+(.*))?$/i);
    if (cd) {
      const dir = await invoke<string | null>("term_resolve", { cwd: t.cwd, path: cd[1] ?? "" }).catch(() => null);
      patch(id, (x) => (dir ? { ...x, cwd: dir, lines: [...x.lines, { kind: "cmd", text: cmd }], open: false } : info({ ...x, lines: [...x.lines, { kind: "cmd", text: cmd }] }, "No existe esa carpeta.")));
      return;
    }
    patch(id, (x) => ({ ...x, running: cmd, title: short(cmd), url: null, lines: [...x.lines, { kind: "cmd" as const, text: cmd }].slice(-MAX_LINES), open: false }));
    try {
      await invoke("term_run", { term: id, cwd: t.cwd, command: cmd });
    } catch (e) {
      patch(id, (x) => info({ ...x, running: null }, String(e)));
    }
  };

  const stop = (id: string) => {
    patch(id, (x) => (x.running ? info({ ...x, stopping: true }, "■ Detenido") : x));
    invoke("term_stop", { term: id }).catch(() => {});
  };

  /** Cierra la terminal (y corta lo que tenga corriendo). */
  const close = (id: string) => {
    if (terms.find((t) => t.id === id)?.running) invoke("term_stop", { term: id }).catch(() => {});
    setTerms((list) => list.filter((t) => t.id !== id));
  };

  const clear = (id: string) => patch(id, (x) => ({ ...x, lines: [], open: false }));

  return { terms, create, run, stop, close, clear };
}

export function gitSwitch(path: string, branch: string): Promise<string> {
  return invoke<string>("git_switch", { path, branch });
}
