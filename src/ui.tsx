import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconCode, IconGlobe, IconSparkles, IconTerminal, IconZap } from "./icons";
import { MiniMascot, mascotColor } from "./Mascot";
import { reducedMotion, vtName } from "./motion";
import type { ActionKind, Folder, Group, Summary } from "./types";

export const initials = (name: string) =>
  name
    .split(/[\s_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export function Status({ summary }: { summary: Summary }) {
  return (
    <span className={`row-status tone-${summary.tone}`}>
      <span className="dot" aria-hidden="true" />
      {summary.label}
    </span>
  );
}

/** Ícono de un proyecto; con `morph`, se transforma en el del detalle al navegar. */
export function ProjectIcon(p: { folder: Folder; icon?: string | null; large?: boolean; morph?: boolean; index?: number }) {
  const { folder, icon, large } = p;
  const style = p.morph ? ({ viewTransitionName: vtName(folder.id, "icon") } as CSSProperties) : undefined;
  return (
    <span className={large ? "tile" : "fav"} style={style} aria-hidden="true">
      {icon ? <img src={icon} alt="" /> : <MiniMascot color={mascotColor(folder.id, p.index)} size={large ? 26 : 22} />}
    </span>
  );
}

/** Avatar de un grupo: favicon si existe, o mini-mascota de color. */
export function GroupAvatar({
  group,
  icon,
  index,
  size = 24,
  className,
}: {
  group: Pick<Group, "id" | "name">;
  icon?: string | null;
  index?: number;
  size?: number;
  className?: string;
}) {
  if (icon) {
    return (
      <span className={["group-avatar-img", className].filter(Boolean).join(" ")} style={{ width: size, height: size }} aria-hidden="true">
        <img src={icon} alt="" draggable={false} />
      </span>
    );
  }
  return <MiniMascot color={mascotColor(group.id, index)} size={size} className={className} />;
}

/** Botón cuadrado con solo un ícono; `label` es su nombre accesible y el tooltip, salvo que `tip` diga otro (o `false`). */
export function IconButton(p: {
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  className?: string;
  tip?: string | false;
}) {
  return (
    <button
      type="button"
      className={["icon-btn", p.className].filter(Boolean).join(" ")}
      aria-label={p.label}
      data-tip={p.tip === false ? undefined : p.tip ?? p.label}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

/** Cierra las ventanas de un grupo. Pide un segundo clic: se cierran también sus terminales. */
export function CloseButton(p: { onClose: () => void; className?: string; label?: string; name: string }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = window.setTimeout(() => setAsking(false), 3000);
    return () => window.clearTimeout(t);
  }, [asking]);
  return (
    <button
      type="button"
      className={["close-btn", p.className, asking && "confirm"].filter(Boolean).join(" ")}
      aria-label={asking ? `Confirmar: cerrar las ventanas de ${p.name}` : `Cerrar las ventanas de ${p.name}`}
      title="Cerrar las ventanas del grupo"
      onClick={(e) => {
        e.stopPropagation();
        setAsking(!asking);
        if (asking) p.onClose();
      }}
    >
      {asking ? "¿Cerrar?" : (p.label ?? "Cerrar")}
    </button>
  );
}

/** Interruptor de encendido/apagado. */
export function Switch(p: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={p.checked}
      aria-label={p.label}
      disabled={p.disabled}
      onClick={(e) => {
        e.stopPropagation();
        p.onChange(!p.checked);
      }}
    >
      <span className="switch-knob" />
    </button>
  );
}

const KIND_ICON = { editor: IconCode, terminal: IconTerminal, url: IconGlobe, command: IconZap, claude: IconSparkles };

/** Ícono de color según el tipo de acción. */
export function KindTile({ kind, size = "md" }: { kind: ActionKind | "claude"; size?: "md" | "lg" }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className={`kind-tile kind-${kind} ${size}`} aria-hidden="true">
      <Icon size={size === "lg" ? 20 : 16} />
    </span>
  );
}

/**
 * Ventana modal con animación de entrada y salida. `children` recibe `close`, que cierra con la animación y después
 * corre `then` (por defecto, `onClose`).
 */
export function Modal(p: {
  labelledBy: string;
  onClose: () => void;
  className?: string;
  children: (close: (then?: () => void) => void) => ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  const close = (then: () => void = p.onClose) => {
    if (leaving) return;
    if (reducedMotion()) return then();
    setLeaving(true);
    setTimeout(then, 150);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // El foco entra al diálogo (si nada adentro lo tomó) y vuelve a donde estaba al cerrar.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus();
    return () => before?.focus?.();
  }, []);

  // Va directo al body: dentro de un contenedor animado con transform, `position: fixed` queda atrapado en él.
  return createPortal(
    <div className={leaving ? "overlay leaving" : "overlay"} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialog}
        className={["dialog", p.className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={p.labelledBy}
        tabIndex={-1}
      >
        {p.children(close)}
      </div>
    </div>,
    document.body,
  );
}
