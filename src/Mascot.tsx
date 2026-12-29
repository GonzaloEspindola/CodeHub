import { useId } from "react";

/**
 * Hubi, la mascota de CodeHub: un robotito con cara de pantalla y una antena con una luz (el «hub») que cambia de color
 * según lo que pasa. Todas las animaciones son de transform y opacity (ver «Hubi» en styles.css).
 *
 * - normal: respira y parpadea.
 * - sleeping: descanso; ojos cerrados, zetas, la luz apagada.
 * - working: Claude trabajando; mira de lado a lado como leyendo, la luz ámbar gira y las manos «tipean».
 * - running: un proceso corriendo; la luz verde emite ondas.
 * - waiting: pide permiso; ojos grandes, salta y levanta la mano con un «!».
 * - done / happy: terminó; ojos felices, salta y salen chispas.
 * - waving: saluda.
 */
export type MascotMood = "normal" | "happy" | "waving" | "done" | "waiting" | "working" | "running" | "sleeping";
export type MascotBadge = "done" | "waiting" | "working" | null;
export type MascotColor = "blue" | "coral" | "amber" | "purple" | "emerald";

const PALETTE: Record<MascotColor, [string, string]> = {
  blue: ["#7cb4ff", "#3b82f6"],
  coral: ["#fda4af", "#f43f5e"],
  amber: ["#fcd34d", "#f59e0b"],
  purple: ["#c4b5fd", "#8b5cf6"],
  emerald: ["#6ee7b7", "#10b981"],
};

const ORDER: MascotColor[] = ["blue", "coral", "amber", "purple", "emerald"];

/** Un color estable a partir de un id o de la posición. */
export function mascotColor(seed: string, index?: number): MascotColor {
  if (typeof index === "number" && index >= 0) return ORDER[index % ORDER.length]!;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return ORDER[Math.abs(hash) % ORDER.length]!;
}

/** El color principal de una familia, en hexadecimal. */
export const mascotHex = (color: MascotColor) => PALETTE[color][1];

/** El color de la luz de la antena y de los ojos en cada estado. */
const LIGHT: Record<MascotMood, string> = {
  normal: "#93c5fd",
  waving: "#93c5fd",
  sleeping: "#52525b",
  working: "#f59e0b",
  running: "#22c55e",
  waiting: "#fbbf24",
  done: "#34d399",
  happy: "#34d399",
};

interface MascotProps {
  size?: number;
  mood?: MascotMood;
  badge?: MascotBadge;
  glow?: boolean;
  className?: string;
}

function Eyes({ mood, light }: { mood: MascotMood; light: string }) {
  switch (mood) {
    case "sleeping":
      return (
        <g stroke={light} strokeWidth="2.6" strokeLinecap="round" fill="none">
          <path d="M29 37c1.8 1.8 4.2 1.8 6 0" />
          <path d="M45 37c1.8 1.8 4.2 1.8 6 0" />
        </g>
      );
    case "done":
    case "happy":
      return (
        <g stroke={light} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M29 38l3-4 3 4" />
          <path d="M45 38l3-4 3 4" />
          <path d="M37 42.5c1.8 1.6 4.4 1.6 6.2 0" strokeWidth="2.2" />
        </g>
      );
    case "waiting":
      return (
        <g fill={light}>
          <circle cx="32" cy="36" r="4.6" />
          <circle cx="48" cy="36" r="4.6" />
          <circle cx="33.4" cy="34.6" r="1.4" fill="#14151c" />
          <circle cx="49.4" cy="34.6" r="1.4" fill="#14151c" />
        </g>
      );
    case "working":
      return (
        <g>
          <g className="hb-scan" fill={light}>
            <rect x="29.5" y="31" width="5" height="8" rx="2.5" />
            <rect x="45.5" y="31" width="5" height="8" rx="2.5" />
          </g>
          {/* Una línea de código que se escribe debajo. */}
          <rect className="hb-type" x="30" y="43" width="20" height="2" rx="1" fill={light} opacity=".55" />
        </g>
      );
    default:
      return (
        <g className="hb-blink" fill={light}>
          <rect x="29.5" y="30.5" width="5" height="9" rx="2.5" />
          <rect x="45.5" y="30.5" width="5" height="9" rx="2.5" />
        </g>
      );
  }
}

export function Mascot({ size = 56, mood = "normal", badge, glow = false, className }: MascotProps) {
  const uid = useId().replace(/:/g, "");
  const light = LIGHT[mood];
  const effectiveBadge = badge !== undefined ? badge : null;
  const armUp = mood === "waving" || mood === "waiting";

  return (
    <span
      className={["mascot", "hubi", `mood-${mood}`, glow && "with-glow", className].filter(Boolean).join(" ")}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {glow && <span className="mascot-halo" />}
      <svg viewBox="0 0 80 80" fill="none" className="mascot-svg" overflow="visible">
        <defs>
          <linearGradient id={`hb-body-${uid}`} x1="40" y1="14" x2="40" y2="66" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="70%" stopColor="#eceef4" />
            <stop offset="100%" stopColor="#cfd3df" />
          </linearGradient>
          <radialGradient id={`hb-glow-${uid}`} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0%" stopColor={light} stopOpacity=".55" />
            <stop offset="100%" stopColor={light} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Sombra en el piso: se achica cuando salta. */}
        <ellipse className="hb-shadow" cx="40" cy="75" rx="17" ry="2.6" fill="#000" opacity=".35" />

        <g className="hb-body">
          {/* Antena con la luz del hub. */}
          <g className="hb-antenna">
            <line x1="40" y1="15" x2="40" y2="7.5" stroke="#cfd3df" strokeWidth="2.4" strokeLinecap="round" />
            <circle className="hb-halo" cx="40" cy="5.5" r="8" fill={`url(#hb-glow-${uid})`} />
            <circle className="hb-led" cx="40" cy="5.5" r="3.4" fill={light} />
            {mood === "working" && <circle className="hb-orbit" cx="40" cy="5.5" r="6" stroke={light} strokeWidth="1.4" strokeDasharray="4 34" strokeLinecap="round" />}
            {mood === "running" && (
              <g stroke={light} strokeWidth="1.4" strokeLinecap="round" fill="none">
                <path className="hb-wave w1" d="M33 1.5a9 9 0 0 0 0 8" />
                <path className="hb-wave w1" d="M47 1.5a9 9 0 0 1 0 8" />
                <path className="hb-wave w2" d="M29.5 -1a13 13 0 0 0 0 13" />
                <path className="hb-wave w2" d="M50.5 -1a13 13 0 0 1 0 13" />
              </g>
            )}
          </g>

          {/* Brazos: el derecho se levanta para saludar o pedir permiso. */}
          <rect className="hb-arm-l" x="8" y="44" width="8" height="13" rx="4" fill="#dfe2ea" />
          <g className={armUp ? "hb-arm-r up" : "hb-arm-r"}>
            <rect x="64" y="44" width="8" height="13" rx="4" fill="#dfe2ea" />
          </g>

          {/* Cuerpo, orejitas y pies. */}
          <rect x="11" y="30" width="5" height="12" rx="2.5" fill="#cfd3df" />
          <rect x="64" y="30" width="5" height="12" rx="2.5" fill="#cfd3df" />
          <rect x="14" y="14" width="52" height="52" rx="17" fill={`url(#hb-body-${uid})`} />
          <rect x="25" y="64" width="10" height="6" rx="3" fill="#cfd3df" />
          <rect x="45" y="64" width="10" height="6" rx="3" fill="#cfd3df" />

          {/* La pantalla de la cara. */}
          <rect x="21" y="22" width="38" height="30" rx="10" fill="#14151c" />
          <rect x="21" y="22" width="38" height="30" rx="10" fill={light} opacity=".07" />
          <Eyes mood={mood} light={light} />
        </g>

        {mood === "sleeping" && (
          <g className="hb-zzz" fill="#a1a1aa" fontFamily="Inter, system-ui, sans-serif" fontWeight="800">
            <text x="62" y="18" fontSize="9">z</text>
            <text x="62" y="18" fontSize="11">z</text>
            <text x="62" y="18" fontSize="13">z</text>
          </g>
        )}
        {mood === "waiting" && (
          <g className="hb-bang">
            <circle cx="70" cy="34" r="7" fill="#fbbf24" />
            <rect x="69" y="29.5" width="2.2" height="6" rx="1.1" fill="#1c1405" />
            <circle cx="70.1" cy="38" r="1.3" fill="#1c1405" />
          </g>
        )}
        {(mood === "done" || mood === "happy") && (
          <g className="hb-sparks" fill={light}>
            <path d="M8 18l1.6 3.6L13 23l-3.4 1.4L8 28l-1.6-3.6L3 23l3.4-1.4z" />
            <path d="M70 12l1.2 2.6 2.6 1.2-2.6 1.2L70 19.6l-1.2-2.6-2.6-1.2 2.6-1.2z" />
            <path d="M73 30l.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9z" />
          </g>
        )}
      </svg>

      {effectiveBadge === "done" && <span className="mascot-badge done" />}
      {effectiveBadge === "waiting" && <span className="mascot-badge waiting" />}
      {effectiveBadge === "working" && (
        <span className="mascot-badge working">
          <i />
          <i />
          <i />
        </span>
      )}
    </span>
  );
}

interface MiniMascotProps {
  color: MascotColor;
  size?: number;
  className?: string;
}

/** La cabeza de Hubi en colores: la identidad de cada proyecto o grupo cuando no tiene ícono propio. */
export function MiniMascot({ color, size = 24, className }: MiniMascotProps) {
  const uid = useId().replace(/:/g, "");
  const [from, to] = PALETTE[color];
  return (
    <span className={["mini-mascot", className].filter(Boolean).join(" ")} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none">
        <defs>
          <linearGradient id={`mini-${uid}`} x1="16" y1="5" x2="16" y2="31" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={from} />
            <stop offset="100%" stopColor={to} />
          </linearGradient>
        </defs>
        <line x1="16" y1="7" x2="16" y2="3.5" stroke={to} strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="16" cy="2.8" r="1.9" fill={from} />
        <rect x="2" y="7" width="28" height="24" rx="8.5" fill={`url(#mini-${uid})`} />
        <rect x="6.5" y="11" width="19" height="14" rx="5" fill="#0d0e13" />
        <rect x="11" y="15" width="2.8" height="5" rx="1.4" fill={from} />
        <rect x="18.2" y="15" width="2.8" height="5" rx="1.4" fill={from} />
      </svg>
    </span>
  );
}
