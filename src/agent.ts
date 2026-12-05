import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Cómo pide permisos: plan (no toca nada), acceptEdits (edita archivos sin preguntar) o bypassPermissions (todo). */
export type ChatMode = "plan" | "acceptEdits" | "bypassPermissions";

export const CHAT_MODES: { id: ChatMode; label: string; hint: string }[] = [
  { id: "plan", label: "Planear", hint: "Solo lee y propone: no cambia archivos ni corre comandos" },
  { id: "acceptEdits", label: "Editar", hint: "Edita archivos sin preguntar; los comandos que pidan permiso se saltean" },
  { id: "bypassPermissions", label: "Auto", hint: "Edita y corre comandos sin preguntar" },
];

export type ChatItem =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "text"; text: string; draft?: boolean }
  | { id: string; kind: "tool"; name: string; detail: string; failed?: boolean }
  | { id: string; kind: "done"; seconds: number }
  | { id: string; kind: "error"; text: string };

export interface ChatState {
  items: ChatItem[];
  busy: boolean;
  session: string | null;
}

interface ChatEvent {
  chat: string;
  event?: Record<string, any>;
  exit?: number;
  error?: string;
}

const EMPTY: ChatState = { items: [], busy: false, session: null };
const KEEP = 120;
const MODE_KEY = "codehub.chat.mode";
const key = (chat: string) => `codehub.chat.${chat}`;

function load(chat: string): ChatState {
  try {
    const raw = localStorage.getItem(key(chat));
    if (!raw) return EMPTY;
    const saved = JSON.parse(raw) as Partial<ChatState>;
    return { items: (saved.items ?? []).filter((i) => !(i.kind === "text" && i.draft)), busy: false, session: saved.session ?? null };
  } catch {
    return EMPTY;
  }
}

function save(chat: string, s: ChatState) {
  try {
    localStorage.setItem(key(chat), JSON.stringify({ items: s.items.slice(-KEEP), session: s.session }));
  } catch {
    // Sin almacenamiento, el historial dura lo que dure la ventana.
  }
}

const uid = () => crypto.randomUUID();

/** Una línea corta de qué hizo una herramienta: el archivo, el comando, lo que buscó. */
function toolDetail(input: Record<string, any> | undefined): string {
  if (!input) return "";
  const v = input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt;
  if (typeof v !== "string") return "";
  const short = v.replace(/\s+/g, " ").trim();
  return /[\\/]/.test(short) && !input.command ? short.split(/[\\/]/).slice(-2).join("/") : short;
}

/** Lo que respondió Claude desde el último mensaje tuyo. */
function sinceLastUser(items: ChatItem[]): ChatItem[] {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === "user") return items.slice(i + 1);
  return items;
}

/** Aplica una línea de `stream-json` al chat. */
function reduce(s: ChatState, ev: Record<string, any>): ChatState {
  const items = [...s.items];
  const last = items[items.length - 1];
  switch (ev.type) {
    case "system":
      return ev.subtype === "init" && ev.session_id ? { ...s, session: ev.session_id } : s;
    case "stream_event": {
      const e = ev.event;
      if (e?.type !== "content_block_delta" || e.delta?.type !== "text_delta") return s;
      if (last?.kind === "text" && last.draft) items[items.length - 1] = { ...last, text: last.text + e.delta.text };
      else items.push({ id: uid(), kind: "text", text: e.delta.text, draft: true });
      return { ...s, items };
    }
    case "assistant": {
      for (const block of ev.message?.content ?? []) {
        if (block.type === "text" && block.text) {
          const prev = items[items.length - 1];
          if (prev?.kind === "text" && prev.draft) items[items.length - 1] = { id: prev.id, kind: "text", text: block.text };
          else if (!sinceLastUser(items).some((i) => i.kind === "text" && i.text === block.text)) {
            items.push({ id: uid(), kind: "text", text: block.text });
          }
        } else if (block.type === "tool_use" && !items.some((i) => i.kind === "tool" && i.id === block.id)) {
          items.push({ id: block.id ?? uid(), kind: "tool", name: block.name, detail: toolDetail(block.input) });
        }
      }
      return { ...s, items };
    }
    case "user": {
      const failed = new Set<string>(
        (ev.message?.content ?? []).filter((b: any) => b.type === "tool_result" && b.is_error).map((b: any) => b.tool_use_id),
      );
      if (failed.size === 0) return s;
      return { ...s, items: items.map((i) => (i.kind === "tool" && failed.has(i.id) ? { ...i, failed: true } : i)) };
    }
    case "result": {
      const done = items.map((i) => (i.kind === "text" && i.draft ? { id: i.id, kind: "text" as const, text: i.text } : i));
      if (ev.is_error && ev.result) done.push({ id: uid(), kind: "error", text: String(ev.result) });
      done.push({ id: uid(), kind: "done", seconds: Math.round((ev.duration_ms ?? 0) / 1000) });
      return { ...s, items: done, session: ev.session_id ?? s.session };
    }
    default:
      return s;
  }
}

export function savedChatMode(): ChatMode {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return CHAT_MODES.some((x) => x.id === m) ? (m as ChatMode) : "acceptEdits";
  } catch {
    return "acceptEdits";
  }
}

export function saveChatMode(m: ChatMode) {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    // Vuelve al modo de siempre en el próximo inicio.
  }
}

/** Dónde está Claude Code en esta máquina, o null si no está instalado. */
export function claudeBinary(): Promise<string | null> {
  return invoke<{ path: string | null }>("claude_agent_info").then((i) => i.path);
}

/** Los chats de Claude Code por proyecto (la clave es el id de la carpeta). */
export function useClaudeChats() {
  const [chats, setChats] = useState<Record<string, ChatState>>({});

  const update = useCallback((chat: string, fn: (s: ChatState) => ChatState) => {
    setChats((prev) => {
      const next = fn(prev[chat] ?? load(chat));
      // Mientras llega texto a medias no se guarda en cada letra: se guarda cuando el bloque se completa.
      const tail = next.items[next.items.length - 1];
      if (!(tail?.kind === "text" && tail.draft)) save(chat, next);
      return { ...prev, [chat]: next };
    });
  }, []);

  const seen = useRef<Set<string>>(new Set());
  useEffect(() => {
    const un = listen<ChatEvent>("claude-chat", ({ payload: p }) => {
      if (p.event) {
        const id = typeof p.event.uuid === "string" ? `${p.chat}:${p.event.uuid}` : null;
        if (id) {
          if (seen.current.has(id)) return;
          seen.current.add(id);
          if (seen.current.size > 5000) seen.current = new Set([...seen.current].slice(-2500));
        }
        return update(p.chat, (s) => reduce(s, p.event!));
      }
      update(p.chat, (s) => {
        const items = s.items.map((i) => (i.kind === "text" && i.draft ? { id: i.id, kind: "text" as const, text: i.text } : i));
        const ended = items[items.length - 1]?.kind === "done";
        if (!ended && p.exit !== 0) {
          items.push({ id: uid(), kind: "error", text: p.error || (p.exit === -1 ? "Se cortó la respuesta." : `Claude Code salió con código ${p.exit}.`) });
        }
        return { ...s, items, busy: false };
      });
    });
    return () => {
      un.then((off) => off());
    };
  }, [update]);

  // Lo guardado se lee una sola vez por proyecto, no en cada render.
  const loaded = useRef<Record<string, ChatState>>({});
  const get = (chat: string): ChatState => chats[chat] ?? (loaded.current[chat] ??= load(chat));

  const sending = useRef<Set<string>>(new Set());
  const send = async (chat: string, cwd: string, prompt: string, mode: ChatMode) => {
    if (sending.current.has(chat) || get(chat).busy) return;
    sending.current.add(chat);
    const session = get(chat).session;
    update(chat, (s) => ({ ...s, busy: true, items: [...s.items, { id: uid(), kind: "user", text: prompt }] }));
    try {
      await invoke("claude_chat_send", { chat, cwd, prompt, session, mode });
    } catch (e) {
      update(chat, (s) => ({ ...s, busy: false, items: [...s.items, { id: uid(), kind: "error", text: String(e) }] }));
    } finally {
      sending.current.delete(chat);
    }
  };

  const stop = (chat: string) => invoke("claude_chat_stop", { chat }).catch(() => {});

  /** Empieza una conversación nueva (la anterior sigue en el historial de Claude Code). */
  const reset = (chat: string) => update(chat, () => EMPTY);

  return { get, send, stop, reset };
}
