import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { IconLayout } from "./icons";
import { ROLES, TEMPLATES, layoutArea, moveSplit, rectsOf, setTrack, splitsOf, tracksOf, type Area, type Rect, type Track } from "./layout";
import { KindTile, Modal, Switch } from "./ui";
import type { ActionKind, LayoutTemplate, WindowLayout, WindowRole } from "./types";

const ROLE_KIND: Record<WindowRole, ActionKind> = { editor: "editor", browser: "url", terminal: "terminal" };

const place = (z: Rect): CSSProperties => ({ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` });

/** Miniatura de la pantalla con sus zonas. */
function Screen({ rects, className, children }: { rects: Rect[]; className?: string; children?: (i: number) => React.ReactNode }) {
  return (
    <span className={["screen", className].filter(Boolean).join(" ")}>
      {rects.map((z, i) => (
        <span key={i} className="screen-zone" style={place(z)}>
          {children?.(i)}
        </span>
      ))}
    </span>
  );
}

/** La vista grande: zonas con lo que va en cada una y divisores que se arrastran para cambiar el tamaño. */
function SizedScreen({ value, area, onChange }: { value: WindowLayout; area: Area | null; onChange: (next: WindowLayout) => void }) {
  const screen = useRef<HTMLDivElement>(null);
  const splits = splitsOf(value, area);

  const drag = (i: number, axis: "x" | "y") => (e: React.PointerEvent<HTMLElement>) => {
    const el = screen.current;
    if (!el) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const at = axis === "x" ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
      onChange(moveSplit(value, i, at, area));
    };
    const target = e.currentTarget;
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  // Con el teclado: flechas de a 2 %, con Mayús de a 10 %.
  const nudge = (i: number, axis: "x" | "y") => (e: React.KeyboardEvent) => {
    const keys = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const dir = keys.indexOf(e.key);
    if (dir < 0) return;
    e.preventDefault();
    const step = (e.shiftKey ? 0.1 : 0.02) * (dir === 0 ? -1 : 1);
    onChange(moveSplit(value, i, splits[i] + step, area));
  };

  return (
    <div ref={screen} className="screen lg" style={area ? { aspectRatio: `${area.w} / ${area.h}` } : undefined}>
      {rectsOf(value, area).map((z, i) => {
        const here = ROLES.filter((r) => value.zones[r.id] === i);
        return (
          <span key={i} className="screen-zone" style={place(z)}>
            <span className="zone-size">{area ? `${Math.round(z.w * area.w)} × ${Math.round(z.h * area.h)} px` : `${Math.round(z.w * 100)} × ${Math.round(z.h * 100)} %`}</span>
            {here.length === 0 ? (
              <span className="zone-empty">Libre</span>
            ) : (
              here.map((r) => (
                <span key={r.id} className="zone-role">
                  <KindTile kind={ROLE_KIND[r.id]} />
                  {r.label}
                </span>
              ))
            )}
          </span>
        );
      })}
      {TEMPLATES[value.template].dividers(splits).map((d) => {
        const style: CSSProperties =
          d.axis === "x"
            ? { left: `${splits[d.i] * 100}%`, top: `${d.from * 100}%`, height: `${(d.to - d.from) * 100}%` }
            : { top: `${splits[d.i] * 100}%`, left: `${d.from * 100}%`, width: `${(d.to - d.from) * 100}%` };
        return (
          <span
            key={d.i}
            className={`screen-divider ${d.axis}`}
            style={style}
            role="separator"
            aria-orientation={d.axis === "x" ? "vertical" : "horizontal"}
            aria-valuenow={Math.round(splits[d.i] * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Cambiar el tamaño de las zonas"
            tabIndex={0}
            onPointerDown={drag(d.i, d.axis)}
            onKeyDown={nudge(d.i, d.axis)}
          />
        );
      })}
    </div>
  );
}

const trackName = (t: Track, count: number) =>
  t.axis === "x"
    ? count === 2 ? ["Izquierda", "Derecha"][t.index] : ["Izquierda", "Centro", "Derecha"][t.index]
    : ["Arriba", "Abajo"][t.index];

/** El tamaño de una columna o fila en píxeles. Escribir un número lo fija; vaciarlo lo suelta. */
function TrackField({ track, name, onSize }: { track: Track; name: string; onSize: (px: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft === null) return;
    const px = Number.parseInt(draft, 10);
    setDraft(null);
    if (draft.trim() === "") onSize(null);
    else if (px > 0 && px !== track.size) onSize(px);
  };
  return (
    <div className={track.fixed ? "track fixed" : "track"}>
      <label>
        <span className="track-name">{name}</span>
        <input
          type="text"
          inputMode="numeric"
          value={draft ?? String(track.size)}
          aria-label={`${name}: ${track.axis === "x" ? "ancho" : "alto"} en píxeles`}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
        />
        <span className="muted small">px</span>
      </label>
      <button
        type="button"
        className="track-pin"
        aria-pressed={track.fixed}
        title={track.fixed ? "Tamaño fijo: tocá para que se adapte" : "Se adapta: tocá para fijar este tamaño"}
        onClick={() => onSize(track.fixed ? null : track.size)}
      >
        {track.fixed ? "Fijo" : "Auto"}
      </button>
    </div>
  );
}

/** Plantilla, tamaño de las zonas y dónde va cada tipo de ventana. */
export default function LayoutEditor({ value, onChange }: { value: WindowLayout; onChange: (next: WindowLayout) => void }) {
  const id = useId();
  const [area, setArea] = useState<Area | null>(null);
  useEffect(() => {
    let alive = true;
    layoutArea().then((a) => alive && setArea(a));
    return () => {
      alive = false;
    };
  }, []);
  const rects = rectsOf(value, area);
  const tracks = area ? tracksOf(value, area) : [];
  const body = useRef<HTMLDivElement>(null);

  // Apagada, se ve atenuada y no recibe foco.
  useEffect(() => {
    if (body.current) body.current.inert = !value.enabled;
  }, [value.enabled]);

  const pickTemplate = (template: LayoutTemplate) => {
    // Las asignaciones a zonas que la plantilla nueva no tiene se pierden; los tamaños vuelven a los de la plantilla.
    const max = TEMPLATES[template].zones(TEMPLATES[template].defaults).length;
    const zones = Object.fromEntries(Object.entries(value.zones).filter(([, i]) => i !== undefined && i < max));
    onChange({ ...value, template, zones, splits: undefined, px: undefined });
  };

  const assign = (role: WindowRole, zone: number | undefined) => onChange({ ...value, zones: { ...value.zones, [role]: zone } });

  return (
    <div className="layout-editor">
      <div className="setting card">
        <span className="setting-icon"><IconLayout size={18} /></span>
        <div className="setting-text">
          <span className="setting-title">Acomodar las ventanas al abrir</span>
          <span className="muted small">
            Al abrir, cada ventana va a su zona en la pantalla donde está CodeHub. «Traer al frente» las vuelve a ordenar.
          </span>
        </div>
        <Switch checked={value.enabled} onChange={(enabled) => onChange({ ...value, enabled })} label="Acomodar las ventanas al abrir" />
      </div>

      <div ref={body} className={value.enabled ? "layout-body" : "layout-body off"}>
        <div className="layout-templates" role="radiogroup" aria-label="Plantilla">
          {(Object.keys(TEMPLATES) as LayoutTemplate[]).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={value.template === t} className="layout-template" onClick={() => pickTemplate(t)}>
              <Screen rects={TEMPLATES[t].zones(TEMPLATES[t].defaults)} />
              <span>{TEMPLATES[t].label}</span>
            </button>
          ))}
        </div>

        <div className="layout-main">
          <div className="layout-preview">
            <SizedScreen value={value} area={area} onChange={onChange} />
            {area && (
              <div className="tracks" role="group" aria-label="Tamaños en píxeles">
                {tracks.map((t) => (
                  <TrackField
                    key={`${value.template}-${t.axis}-${t.index}`}
                    track={t}
                    name={trackName(t, tracks.filter((x) => x.axis === t.axis).length)}
                    onSize={(px) => onChange(setTrack(value, t, px, area))}
                  />
                ))}
              </div>
            )}
            {value.splits && (
              <button type="button" className="btn-ghost layout-reset" onClick={() => onChange({ ...value, splits: undefined, px: undefined })}>
                Volver a los tamaños de la plantilla
              </button>
            )}
          </div>

          <ul className="layout-roles" aria-label="Dónde va cada ventana">
            {ROLES.map((r) => {
              const at = value.zones[r.id];
              return (
                <li key={r.id} className="layout-role">
                  <KindTile kind={ROLE_KIND[r.id]} />
                  <span className="setting-text">
                    <span className="setting-title" id={`${id}-${r.id}`}>{r.label}</span>
                    <span className="muted small">{at === undefined ? "No se mueve" : `Zona ${at + 1} de ${rects.length}`}</span>
                  </span>
                  <span className="screen zone-picker" role="group" aria-labelledby={`${id}-${r.id}`}>
                    {rects.map((z, i) => (
                      <button
                        key={i}
                        type="button"
                        className="screen-zone"
                        style={place(z)}
                        aria-pressed={at === i}
                        aria-label={`Zona ${i + 1}`}
                        onClick={() => assign(r.id, at === i ? undefined : i)}
                      />
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="muted small layout-note">
          Arrastrá las líneas entre zonas para cambiar su tamaño, o escribilo en píxeles{area && ` (tenés ${area.w} × ${area.h} libres)`}:
          lo fijo mide siempre eso y lo automático ocupa el resto. Tocá una zona para ubicar cada ventana; tocala de nuevo
          para que no se mueva. Con <kbd>Ctrl</kbd> mientras movés cualquier ventana, aparecen estas zonas para encastrarla
          y sumarla al grupo que estás usando.
        </p>
      </div>
    </div>
  );
}

/** Disposición general: la que usan los grupos que no tienen una propia. */
export function LayoutDialog({ value, onChange, onClose }: { value: WindowLayout; onChange: (next: WindowLayout) => void; onClose: () => void }) {
  const id = useId();
  return (
    <Modal labelledBy={`${id}-t`} onClose={onClose} className="layout-dialog">
      {(close) => (
        <div className="dialog-form">
          <div>
            <h2 id={`${id}-t`}>Disposición de ventanas</h2>
            <p className="muted small connect-lead">
              Se usa en todos los grupos, salvo los que tengan una propia (en la configuración de cada grupo).
            </p>
          </div>
          <LayoutEditor value={value} onChange={onChange} />
          <div className="actions">
            <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
