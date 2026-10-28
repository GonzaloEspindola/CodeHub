import { flushSync } from "react-dom";

export type Direction = "forward" | "back";

type WithTransitions = Document & { startViewTransition?: (update: () => void) => unknown };

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Cambia de pantalla con una transición nativa (View Transitions de WebView2).
 * `update` debe hacer el cambio de estado; `after` corre con el DOM ya actualizado (por ejemplo, para el scroll).
 */
export function navigate(update: () => void, direction: Direction, after?: () => void) {
  const doc = document as WithTransitions;
  const apply = () => {
    flushSync(update);
    after?.();
  };
  if (!doc.startViewTransition || reducedMotion()) {
    apply();
    return;
  }
  document.documentElement.dataset.nav = direction;
  doc.startViewTransition(apply);
}

/** Nombre de transición compartida para un elemento de un proyecto (ícono, título). */
export const vtName = (id: string, part: string) => `p-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}-${part}`;
