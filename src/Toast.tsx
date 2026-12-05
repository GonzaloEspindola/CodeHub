import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadStore } from "./api";
import { ackClaude, inFolder, type ClaudeSession } from "./claude";
import { focusGroup } from "./layout";
import { showApp } from "./launch";
import { Mascot } from "./Mascot";
import { ALERT_EVENT, alertMessage, readNotify, type ClaudeAlert } from "./notify";
import type { Folder, Group, WindowLayout } from "./types";

interface Item extends ClaudeAlert {
  group?: Group;
  folder?: Folder;
  layout?: WindowLayout;
  leaving?: boolean;
}

/** Cuántos avisos a la vez; los más viejos se van. */
const MAX = 3;
/** Lo que terminó se va solo; lo que pide permiso se queda hasta que se resuelve. */
const DONE_MS = 9000;
const EXIT_MS = 180;

const STATUS: Record<ClaudeAlert["state"], string> = {
  waiting: "Claude necesita tu permiso",
  done: "Claude Code terminó",
};

/**
 * La ventana de avisos: tarjetas arriba o abajo al centro de la pantalla (estilo isla de notificación).
 */
export default function Toast() {
  const [items, setItems] = useState<Item[]>([]);
  // Siempre arriba, donde está el notch.
  const bottom = false;
  const root = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const dismiss = (id: string) => {
    setItems((list) => list.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    window.setTimeout(() => setItems((list) => list.filter((x) => x.id !== id || !x.leaving)), EXIT_MS);
  };

  useEffect(() => {
    const onAlert = listen<ClaudeAlert>(ALERT_EVENT, async (e) => {
      const settings = readNotify();
      if (!settings.enabled && !e.payload.test) return;
      const store = await loadStore();
      const session: ClaudeSession = { ...e.payload, at: Date.now() };
      const group = store.groups.find((g) => g.folders.some((f) => inFolder(session, f)));
      const folder = group?.folders.find((f) => inFolder(session, f));
      if (settings.skipFront && group && !e.payload.test) {
        const front = await invoke<string | null>("front_group").catch(() => null);
        if (front === group.id) return;
      }

      const item: Item = { ...e.payload, group, folder, layout: store.layout };
      setItems((list) => [item, ...list.filter((x) => x.id !== item.id)].slice(0, MAX));
      if (settings.sound) invoke("toast_sound", { state: item.state }).catch(() => {});
    });
    const onSessions = listen<ClaudeSession[]>("claude-sessions", (e) => {
      const waiting = new Set(e.payload.filter((s) => s.state === "waiting").map((s) => s.id));
      itemsRef.current
        .filter((x) => x.state === "waiting" && !x.test && !waiting.has(x.id) && !x.leaving)
        .forEach((x) => dismiss(x.id));
    });
    return () => {
      onAlert.then((off) => off());
      onSessions.then((off) => off());
    };
  }, []);

  useLayoutEffect(() => {
    if (items.length === 0) {
      invoke("toast_hide").catch(() => {});
      return;
    }
    const height = root.current?.offsetHeight ?? 0;
    invoke("toast_layout", { height, bottom }).catch(() => {});
  }, [items, bottom]);

  const go = async (item: Item) => {
    dismiss(item.id);
    if (item.state === "done") ackClaude([{ id: item.id, cwd: item.cwd, state: "done", at: 0 }]);
    const brought = item.group ? await focusGroup(item.group, item.layout).catch(() => false) : false;
    if (!brought) await showApp();
  };

  const ok = (item: Item) => {
    if (item.state === "done") ackClaude([{ id: item.id, cwd: item.cwd, state: "done", at: 0 }]);
    dismiss(item.id);
  };

  return (
    <div ref={root} className={bottom ? "toasts bottom" : "toasts"}>
      {items.map((item) => (
        <Card key={item.id} item={item} onGo={() => go(item)} onOk={() => ok(item)} />
      ))}
    </div>
  );
}

function Card({ item, onGo, onOk }: { item: Item; onGo: () => void; onOk: () => void }) {
  const [hover, setHover] = useState(false);
  const okRef = useRef(onOk);
  okRef.current = onOk;

  useEffect(() => {
    if (item.state !== "done" || hover) return;
    const t = window.setTimeout(() => okRef.current(), DONE_MS);
    return () => window.clearTimeout(t);
  }, [item.state, hover]);

  const cwdName = item.cwd.split(/[\\/]/).filter(Boolean).pop() ?? item.cwd;
  const project = item.folder?.name ?? item.group?.name ?? cwdName;
  const group = item.group && item.group.name !== project ? item.group.name : null;
  const message = alertMessage(item.message) || (item.state === "done" ? "Listo para revisar" : "Esperando confirmación");

  return (
    <div
      className={[`toast ${item.state}`, item.leaving && "leaving"].filter(Boolean).join(" ")}
      role="alert"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <Mascot size={54} mood={item.state} />

      <div className="toast-body">
        {/* Una cosa por línea, así nada se corta: el estado (con su color), el proyecto y lo que pasó. */}
        <div className="toast-project">
          <span className={item.state === "waiting" ? "dot dot-warn" : "dot dot-ok"} aria-hidden="true" />
          <span className="toast-status">{STATUS[item.state]}</span>
          {group && <span className="toast-group" title={group}>{group}</span>}
        </div>
        <div className="toast-headline" title={project}>{project}</div>
        <div className="toast-msg" title={item.message || message}>{message}</div>
        <div className="toast-actions">
          <button type="button" className="toast-btn-primary" onClick={onGo}>
            Abrir proyecto
          </button>
          <button type="button" className="toast-btn-ok" onClick={onOk}>
            OK
          </button>
        </div>
      </div>

      {item.state === "done" && !hover && <span className="toast-timer" style={{ animationDuration: `${DONE_MS}ms` }} />}
    </div>
  );
}
