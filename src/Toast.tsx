import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { findIcon, loadStore } from "./api";
import { ackClaude, inFolder, type ClaudeSession } from "./claude";
import { IconCheck, IconFront, IconSparkles, IconX } from "./icons";
import { initials } from "./ui";
import { focusGroup } from "./layout";
import { showApp } from "./launch";
import { ALERT_EVENT, alertMessage, readNotify, type ClaudeAlert } from "./notify";
import type { Folder, Group, WindowLayout } from "./types";

interface Item extends ClaudeAlert {
  group?: Group;
  folder?: Folder;
  layout?: WindowLayout;
  /** Favicon o logo del proyecto. */
  icon?: string | null;
  leaving?: boolean;
}

/** Cuántos avisos a la vez; los más viejos se van. */
const MAX = 3;
/** Lo que terminó se va solo; lo que pide permiso se queda hasta que se resuelve. */
const DONE_MS = 9000;
const EXIT_MS = 180;

const STATUS: Record<ClaudeAlert["state"], string> = { waiting: "Claude necesita tu permiso", done: "Claude terminó" };

/**
 * La ventana de avisos: tarjetas arriba o abajo al centro de la pantalla. No toma el foco; un clic lleva al proyecto
 * (trae sus ventanas al frente).
 */
export default function Toast() {
  const [items, setItems] = useState<Item[]>([]);
  const [bottom, setBottom] = useState(() => readNotify().position === "bottom");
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
      setBottom(settings.position === "bottom");
      const icon = folder ? await findIcon(folder.path).catch(() => null) : null;
      const item: Item = { ...e.payload, group, folder, layout: store.layout, icon };
      setItems((list) => [item, ...list.filter((x) => x.id !== item.id)].slice(0, MAX));
      if (settings.sound) invoke("toast_sound", { state: item.state }).catch(() => {});
    });
    // Un pedido de permiso que ya se respondió (la sesión siguió trabajando o terminó) deja de avisar.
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

  // La ventana mide lo que muestra; sin avisos, se oculta.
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

  return (
    <div ref={root} className={bottom ? "toasts bottom" : "toasts"}>
      {items.map((item) => (
        <Card key={item.id} item={item} onGo={() => go(item)} onClose={() => dismiss(item.id)} />
      ))}
    </div>
  );
}

function Card({ item, onGo, onClose }: { item: Item; onGo: () => void; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Lo que terminó se va solo, salvo con el mouse encima.
  useEffect(() => {
    if (item.state !== "done" || hover) return;
    const t = window.setTimeout(() => closeRef.current(), DONE_MS);
    return () => window.clearTimeout(t);
  }, [item.state, hover]);

  // El proyecto es lo principal; el grupo, si se llama distinto, va al lado.
  const cwdName = item.cwd.split(/[\/]/).filter(Boolean).pop() ?? item.cwd;
  const project = item.folder?.name ?? item.group?.name ?? cwdName;
  const group = item.group && item.group.name !== project ? item.group.name : null;
  const message = alertMessage(item.message);

  return (
    <div
      className={[`toast ${item.state}`, item.leaving && "leaving"].filter(Boolean).join(" ")}
      role="alert"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button className="toast-main" onClick={onGo} aria-label={`${STATUS[item.state]} en ${project}: ir al proyecto`}>
        <span className="toast-face" aria-hidden="true">
          {item.icon ? <img src={item.icon} alt="" /> : initials(project)}
          <span className="toast-badge">
            {item.state === "done" ? <IconCheck size={10} strokeWidth={3.5} /> : <IconSparkles size={10} strokeWidth={2.5} />}
          </span>
        </span>
        <span className="toast-text">
          <span className="toast-project">
            <span className="toast-name">{project}</span>
            {group && <span className="toast-group">{group}</span>}
          </span>
          <span className="toast-status">{STATUS[item.state]}</span>
          {message && <span className="toast-message" title={item.message}>{message}</span>}
        </span>
        <span className="toast-go">
          <IconFront size={13} />
          Ir
        </span>
      </button>
      <button className="toast-close" aria-label="Cerrar aviso" onClick={onClose}>
        <IconX size={12} />
      </button>
      {/* Se vuelve a montar al sacar el mouse: arranca de nuevo, igual que el plazo. */}
      {item.state === "done" && !hover && <span className="toast-timer" style={{ animationDuration: `${DONE_MS}ms` }} />}
    </div>
  );
}
