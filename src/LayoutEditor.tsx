import { useEffect, useId, useRef } from "react";
import { IconLayout } from "./icons";
import { ROLES, TEMPLATES } from "./layout";
import { KindTile, Modal, Switch } from "./ui";
import type { ActionKind, LayoutTemplate, WindowLayout, WindowRole } from "./types";

const ROLE_KIND: Record<WindowRole, ActionKind> = { editor: "editor", browser: "url", terminal: "terminal" };

/** Miniatura de la pantalla con las zonas de una plantilla. */
function Screen({ template, className, children }: { template: LayoutTemplate; className?: string; children?: (i: number) => React.ReactNode }) {
  return (
    <span className={["screen", className].filter(Boolean).join(" ")}>
      {TEMPLATES[template].zones.map((z, i) => (
        <span
          key={i}
          className="screen-zone"
          style={{ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` }}
        >
          {children?.(i)}
        </span>
      ))}
    </span>
  );
}

/** Plantilla y zona de cada tipo de ventana. */
export default function LayoutEditor({ value, onChange }: { value: WindowLayout; onChange: (next: WindowLayout) => void }) {
  const id = useId();
  const count = TEMPLATES[value.template].zones.length;
  const body = useRef<HTMLDivElement>(null);

  // Apagada, se ve atenuada y no recibe foco.
  useEffect(() => {
    if (body.current) body.current.inert = !value.enabled;
  }, [value.enabled]);

  const pickTemplate = (template: LayoutTemplate) => {
    // Las asignaciones a zonas que la plantilla nueva no tiene se pierden.
    const max = TEMPLATES[template].zones.length;
    const zones = Object.fromEntries(Object.entries(value.zones).filter(([, i]) => i !== undefined && i < max));
    onChange({ ...value, template, zones });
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
              <Screen template={t} />
              <span>{TEMPLATES[t].label}</span>
            </button>
          ))}
        </div>

        <div className="layout-main">
          <Screen template={value.template} className="lg">
            {(i) => {
              const here = ROLES.filter((r) => value.zones[r.id] === i);
              return here.length === 0 ? (
                <span className="zone-empty">Libre</span>
              ) : (
                here.map((r) => (
                  <span key={r.id} className="zone-role">
                    <KindTile kind={ROLE_KIND[r.id]} />
                    {r.label}
                  </span>
                ))
              );
            }}
          </Screen>

          <ul className="layout-roles" aria-label="Dónde va cada ventana">
            {ROLES.map((r) => {
              const at = value.zones[r.id];
              return (
                <li key={r.id} className="layout-role">
                  <KindTile kind={ROLE_KIND[r.id]} />
                  <span className="setting-text">
                    <span className="setting-title" id={`${id}-${r.id}`}>{r.label}</span>
                    <span className="muted small">{at === undefined ? "No se mueve" : `Zona ${at + 1} de ${count}`}</span>
                  </span>
                  <span className="screen zone-picker" role="group" aria-labelledby={`${id}-${r.id}`}>
                    {TEMPLATES[value.template].zones.map((z, i) => (
                      <button
                        key={i}
                        type="button"
                        className="screen-zone"
                        style={{ left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` }}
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
          Tocá una zona para ubicar cada ventana; tocala de nuevo para que no se mueva. El navegador predeterminado se abre
          siempre en una ventana nueva, así no se mueven las pestañas que ya tenías.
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
