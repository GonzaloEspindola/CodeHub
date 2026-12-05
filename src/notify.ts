import { emitTo } from "@tauri-apps/api/event";

/** Preferencias de los avisos en pantalla. Viven en localStorage, que comparten todas las ventanas de CodeHub. */
export interface NotifySettings {
  enabled: boolean;
  position: "top" | "bottom";
  sound: boolean;
  /** No avisar si las ventanas de ese grupo son las que tenés adelante. */
  skipFront: boolean;
}

const KEY = "codehub.notify";
const DEFAULTS: NotifySettings = { enabled: true, position: "top", sound: true, skipFront: false };

export function readNotify(): NotifySettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<NotifySettings>) };
  } catch {
    return DEFAULTS;
  }
}

export function saveNotify(next: NotifySettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Sin almacenamiento local quedan las de siempre.
  }
}

/** Lo que manda Rust a la ventana de avisos cuando una sesión termina o pide algo. */
export interface ClaudeAlert {
  id: string;
  cwd: string;
  state: "waiting" | "done";
  message: string;
  /** Solo los de prueba: se muestran aunque el grupo esté adelante. */
  test?: boolean;
}

export const ALERT_EVENT = "claude-alert";

/** Muestra un aviso de ejemplo con las preferencias actuales (en el notch, donde salen ahora). */
export function testAlert(state: ClaudeAlert["state"], cwd: string): Promise<void> {
  const message = state === "waiting" ? "Claude needs your permission to use Bash" : "";
  return emitTo("main", ALERT_EVENT, { id: `test-${state}`, cwd, state, message, test: true } satisfies ClaudeAlert);
}

/** Los mensajes de Claude Code vienen en inglés; los más comunes se traducen. */
export function alertMessage(message: string): string {
  const m = message.trim();
  const tool = m.match(/needs your permission to use (.+)$/i);
  if (tool) return `Pide permiso para usar ${tool[1]}`;
  if (/waiting for your input/i.test(m)) return "Espera tu respuesta";
  return m;
}
