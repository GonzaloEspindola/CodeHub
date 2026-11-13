import { useId, useState } from "react";
import { IconDock } from "./icons";
import { DOCK_EDGES, savedDockEdge, savedDockStyle, setDockPrefs, type DockEdge, type DockStyle } from "./launch";
import { Modal } from "./ui";

const STYLES: { id: DockStyle; label: string; hint: string }[] = [
  { id: "auto", label: "Se oculta sola", hint: "Queda una pestaña en el borde; se despliega al acercar el mouse." },
  { id: "bar", label: "Fija", hint: "Siempre visible y reserva su lugar, como la barra de tareas." },
];

/** Dónde va la barra del modo trabajo y cómo se comporta. Se aplica al momento si el modo trabajo está activo. */
export default function DockDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const [edge, setEdge] = useState<DockEdge>(savedDockEdge);
  const [style, setStyle] = useState<DockStyle>(savedDockStyle);
  const [error, setError] = useState<string | null>(null);

  const apply = (next: { edge?: DockEdge; style?: DockStyle }) => {
    if (next.edge) setEdge(next.edge);
    if (next.style) setStyle(next.style);
    setError(null);
    setDockPrefs(next).catch((e) => setError(String(e)));
  };

  return (
    <Modal labelledBy={`${id}-t`} onClose={onClose}>
      {(close) => (
        <div className="dialog-form">
          <div className="connect-head">
            <span className="kind-tile connect-tile">
              <IconDock size={20} />
            </span>
            <div>
              <h2 id={`${id}-t`}>Barra de trabajo</h2>
              <p className="muted small connect-lead">La barra del modo trabajo, con tus grupos a un clic.</p>
            </div>
          </div>

          <section className="dockcfg" aria-labelledby={`${id}-edge`}>
            <h3 id={`${id}-edge`}>Posición</h3>
            <div className="dockcfg-pick">
              <div className={`dockcfg-screen edge-${edge}${style === "bar" ? " fixed" : ""}`} role="radiogroup" aria-label="Borde de la pantalla">
                {DOCK_EDGES.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    role="radio"
                    aria-checked={edge === e.id}
                    aria-label={e.label}
                    title={e.label}
                    className={`dockcfg-edge at-${e.id}`}
                    onClick={() => apply({ edge: e.id })}
                  >
                    <span className="dockcfg-bar" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  </button>
                ))}
              </div>
              <div className="dockcfg-names" role="radiogroup" aria-label="Posición">
                {DOCK_EDGES.map((e) => (
                  <button key={e.id} type="button" role="radio" aria-checked={edge === e.id} className="dockcfg-chip" onClick={() => apply({ edge: e.id })}>
                    {e.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="dockcfg" aria-labelledby={`${id}-style`}>
            <h3 id={`${id}-style`}>Comportamiento</h3>
            <div className="dockcfg-styles" role="radiogroup" aria-labelledby={`${id}-style`}>
              {STYLES.map((s) => (
                <button key={s.id} type="button" role="radio" aria-checked={style === s.id} className="dockcfg-style" onClick={() => apply({ style: s.id })}>
                  <span className="dockcfg-radio" aria-hidden="true" />
                  <span>
                    <span className="dockcfg-style-name">{s.label}</span>
                    <span className="muted small">{s.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <p className="muted small dockcfg-tips">
            Arrastrá los íconos de la barra para ordenarlos (el orden es el mismo que en la app). Ctrl+Alt+1…9 abre el grupo
            de ese lugar o lo trae al frente si ya está abierto, y Ctrl+Alt+0 vuelve al anterior. Doble clic en un ícono
            abierto también lo trae al frente.
          </p>

          {error && <p className="update-error">{error}</p>}

          <div className="actions">
            <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
