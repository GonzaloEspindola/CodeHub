import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadStore } from "./api";
import { DEFAULT_LAYOUT, ROLES, layoutArea, layoutOf, rectsOf, type Rect } from "./layout";

interface Shown {
  rects: Rect[];
  /** Qué va en cada zona según la disposición («VS Code», «Navegador»…). */
  labels: string[][];
  /** Nombre del grupo al que se suma la ventana; null si no hay ninguno. */
  group: string | null;
}

/**
 * Lo que se ve mientras se arrastra una ventana con Ctrl: las zonas de la disposición del grupo que se está usando,
 * con la que está bajo el cursor resaltada. La ventana no recibe clics: el arrastre sigue siendo del otro programa.
 */
export default function Zones() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const rects = useRef<Rect[]>([]);
  const last = useRef<number | null>(null);

  useEffect(() => {
    const onShow = listen<{ group: string | null }>("zones-show", async (e) => {
      const store = await loadStore();
      const group = store.groups.find((g) => g.id === e.payload.group);
      const layout = group ? layoutOf(group, store.layout) : (store.layout ?? DEFAULT_LAYOUT);
      const list = rectsOf(layout, layout.px ? await layoutArea() : null);
      rects.current = list;
      last.current = null;
      setHover(null);
      setShown({
        rects: list,
        labels: list.map((_, i) => ROLES.filter((r) => layout.zones[r.id] === i).map((r) => r.label)),
        group: group?.name ?? null,
      });
    });
    const onCursor = listen<{ x: number; y: number }>("zones-cursor", (e) => {
      const { x, y } = e.payload;
      const i = rects.current.findIndex((z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h);
      const next = i < 0 ? null : i;
      if (next === last.current) return;
      last.current = next;
      setHover(next);
      invoke("zones_hover", { zone: next === null ? null : rects.current[next] }).catch(() => {});
    });
    return () => {
      onShow.then((off) => off());
      onCursor.then((off) => off());
    };
  }, []);

  if (!shown) return null;
  return (
    <div className="zones-root">
      {shown.rects.map((z, i) => (
        <div
          key={i}
          className={hover === i ? "zone on" : "zone"}
          style={{ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` } as CSSProperties}
        >
          <div className="zone-card">
            <span className="zone-num">{i + 1}</span>
            {shown.labels[i].length > 0 && <span className="zone-what">{shown.labels[i].join(" · ")}</span>}
          </div>
        </div>
      ))}
      <div className="zones-hint">
        {hover === null
          ? "Llevá la ventana a una zona"
          : shown.group
            ? `Soltá para encastrarla y sumarla a «${shown.group}»`
            : "Soltá para encastrarla"}
      </div>
    </div>
  );
}
