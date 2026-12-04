import { useId } from "react";

export type MascotMood = "normal" | "happy" | "waving" | "done" | "waiting" | "working";
export type MascotBadge = "done" | "waiting" | "working" | null;
export type MascotColor = "blue" | "coral" | "amber" | "purple" | "emerald";

const PALETTE: Record<MascotColor, [string, string]> = {
  blue: ["#4f9cf9", "#2563eb"],
  coral: ["#fb7185", "#ef4444"],
  amber: ["#fbbf24", "#f59e0b"],
  purple: ["#8b5cf6", "#6d28d9"],
  emerald: ["#34d399", "#059669"],
};

const ORDER: MascotColor[] = ["blue", "coral", "amber", "purple", "emerald"];

/** Picks a stable vibrant mascot color from an identifier or index. */
export function mascotColor(seed: string, index?: number): MascotColor {
  if (typeof index === "number" && index >= 0) return ORDER[index % ORDER.length]!;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return ORDER[Math.abs(hash) % ORDER.length]!;
}

interface MascotProps {
  size?: number;
  mood?: MascotMood;
  badge?: MascotBadge;
  glow?: boolean;
  className?: string;
}

/** Main white marshmallow companion mascot with expressive eyes and status badge. */
export function Mascot({ size = 56, mood = "normal", badge, glow = false, className }: MascotProps) {
  const uid = useId().replace(/:/g, "");
  const isDone = mood === "done";
  const isWorking = mood === "working";
  const isWaiting = mood === "waiting";
  const effectiveBadge = badge !== undefined ? badge : isDone ? "done" : isWorking ? "working" : isWaiting ? "waiting" : null;

  const topColor = "#ffffff";
  const bottomColor = isDone ? "#c8f7e5" : isWorking ? "#dbeafe" : isWaiting ? "#fef3c7" : "#e5e9f0";

  return (
    <span
      className={["mascot", mood !== "normal" && `mood-${mood}`, glow && "with-glow", className].filter(Boolean).join(" ")}
      style={{ width: size, height: Math.round(size * 0.84) }}
      aria-hidden="true"
    >
      {glow && <span className="mascot-halo" />}
      <svg viewBox="0 0 76 64" fill="none" className="mascot-svg">
        <defs>
          <linearGradient id={`body-${uid}`} x1="38" y1="8" x2="38" y2="56" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={topColor} />
            <stop offset="68%" stopColor="#f5f7fa" />
            <stop offset="100%" stopColor={bottomColor} />
          </linearGradient>
        </defs>

        {mood === "waving" && (
          <>
            <circle cx="9" cy="49" r="5" fill="#f8fafc" className="mascot-hand-left" />
            <rect x="61" y="29" width="12" height="6.5" rx="3.25" transform="rotate(-32 61 29)" fill="#ffffff" className="mascot-hand-right" />
          </>
        )}

        <rect x="11" y="9" width="54" height="45" rx="19" fill={`url(#body-${uid})`} />

        {mood === "happy" ? (
          <g stroke="#111318" strokeWidth="3.2" strokeLinecap="round" fill="none">
            <path d="M25 33.5c1.6-3.2 4.8-3.2 6.4 0" />
            <path d="M44.6 33.5c1.6-3.2 4.8-3.2 6.4 0" />
          </g>
        ) : (
          <g fill="#111318" className="mascot-eyes">
            <rect x="27" y="26.5" width="4.4" height="8.5" rx="2.2" />
            <rect x="44.6" y="26.5" width="4.4" height="8.5" rx="2.2" />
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

/** Colorful squircle mini-mascot used as project/group identity tiles. */
export function MiniMascot({ color, size = 24, className }: MiniMascotProps) {
  const uid = useId().replace(/:/g, "");
  const [from, to] = PALETTE[color];
  return (
    <span
      className={["mini-mascot", className].filter(Boolean).join(" ")}
      style={{ width: size, height: Math.round(size * 0.8) }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 32 26" fill="none">
        <defs>
          <linearGradient id={`mini-${uid}`} x1="16" y1="0" x2="16" y2="26" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={from} />
            <stop offset="100%" stopColor={to} />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="30" height="24" rx="9" fill={`url(#mini-${uid})`} />
        <rect x="10.2" y="9.8" width="2.8" height="5.2" rx="1.4" fill="#090a0f" />
        <rect x="19" y="9.8" width="2.8" height="5.2" rx="1.4" fill="#090a0f" />
      </svg>
    </span>
  );
}
