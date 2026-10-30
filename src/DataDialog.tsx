import { useEffect, useId, useState } from "react";
import { dataLocation, openDataDir, pickFolder, setDataLocation, type DataLocation } from "./api";
import { IconAlert, IconFolder } from "./icons";
import { Modal } from "./ui";

/** Dónde se guardan los datos, las copias automáticas y cómo llevarlos a la nube (una carpeta sincronizada). */
export default function DataDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const [loc, setLoc] = useState<DataLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dataLocation().then(setLoc, (e) => setError(String(e)));
  }, []);

  const change = async (dir: string | null) => {
    setBusy(true);
    setError(null);
    try {
      setLoc(await setDataLocation(dir));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const dir = await pickFolder("Elegir la carpeta de datos de CodeHub");
    if (dir) await change(dir);
  };

  const backups =
    loc && loc.backups > 0
      ? `${loc.backups} ${loc.backups === 1 ? "copia" : "copias"}${loc.lastBackup ? `, la última del ${new Date(`${loc.lastBackup}T12:00:00`).toLocaleDateString("es", { day: "numeric", month: "short" })}` : ""}`
      : "Todavía no hay copias (se hace la primera al guardar hoy)";

  return (
    <Modal labelledBy={`${id}-t`} onClose={onClose}>
      {(close) => (
        <div className="dialog-form">
          <div className="connect-head">
            <span className="kind-tile connect-tile">
              <IconFolder size={20} />
            </span>
            <div>
              <h2 id={`${id}-t`}>Tus datos</h2>
              <p className="muted small connect-lead">
                Grupos, tareas, notas y credenciales se guardan en tu PC, en un solo archivo. La versión instalada y la de
                desarrollo usan los mismos.
              </p>
            </div>
          </div>

          <div className="data-rows">
            <div className="data-row">
              <span className="data-label">Carpeta</span>
              <span className="data-value mono" title={loc?.dir}>{loc?.dir ?? "…"}</span>
              <button type="button" className="btn-ghost" onClick={() => openDataDir().catch((e) => setError(String(e)))}>
                Abrir
              </button>
            </div>
            <div className="data-row">
              <span className="data-label">Copias</span>
              <span className="data-value">{loc ? backups : "…"}</span>
            </div>
          </div>
          <p className="muted small data-hint">
            Cada día, la primera vez que algo cambia, se guarda una copia en la carpeta <span className="mono">backups</span> (se
            conservan las últimas 30). Para volver a una, cerrá CodeHub y copiala encima de <span className="mono">store.json</span>.
          </p>

          <section className="data-cloud" aria-labelledby={`${id}-cloud`}>
            <h3 id={`${id}-cloud`}>En la nube, sin cuentas</h3>
            <p className="muted small">
              Elegí una carpeta de OneDrive, Google Drive o Dropbox: los datos quedan respaldados y, si en otra PC elegís la
              misma carpeta, ves lo mismo. Si la carpeta ya tiene datos de CodeHub, se usan esos; si no, se copian los de ahora.
            </p>
            <p className="muted small">
              Las claves de las credenciales están cifradas con tu usuario de Windows: en otra PC se ven los nombres y usuarios,
              pero las claves no se pueden leer.
            </p>
            <div className="data-actions">
              <button type="button" className="btn-secondary" disabled={busy} onClick={choose}>
                Elegir carpeta…
              </button>
              {loc && !loc.default && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => change(null)}>
                  Volver a la carpeta de siempre
                </button>
              )}
            </div>
          </section>

          {error && (
            <div className="notice" role="alert">
              <IconAlert size={16} />
              <span className="notice-text">{error}</span>
            </div>
          )}

          <div className="actions">
            <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
