import { useEffect, useId, useState } from "react";
import { claudeHooks, connectClaude, type HooksStatus } from "./claude";
import { IconAlert, IconCheck, IconSparkles } from "./icons";
import { Modal } from "./ui";

/** Conecta CodeHub con Claude Code: instala (o quita) los hooks que le avisan cuándo trabaja, espera o termina. */
export default function ClaudeConnect({ onClose, onChange }: { onClose: () => void; onChange: (s: HooksStatus) => void }) {
  const id = useId();
  const [status, setStatus] = useState<HooksStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    claudeHooks().then(setStatus, (e) => setError(String(e)));
  }, []);

  const toggle = async () => {
    if (!status) return;
    setBusy(true);
    setError(null);
    try {
      const next = await connectClaude(!status.installed);
      setStatus(next);
      onChange(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy={`${id}-t`} onClose={onClose}>
      {(close) => (
        <div className="dialog-form">
          <div className="connect-head">
            <span className="kind-tile kind-claude connect-tile">
              <IconSparkles size={20} />
            </span>
            <div>
              <h2 id={`${id}-t`}>Avisos de Claude Code</h2>
              <p className="muted small connect-lead">
                Ves en CodeHub cuándo Claude está trabajando, cuándo necesita tu permiso y cuándo terminó, en cada grupo.
              </p>
            </div>
          </div>

          <ul className="connect-states">
            <li><span className="claude-mark working" aria-hidden="true" />Trabajando en tu pedido</li>
            <li><span className="claude-mark waiting" aria-hidden="true">!</span>Necesita tu permiso o una respuesta</li>
            <li>
              <span className="claude-mark done" aria-hidden="true"><IconCheck size={9} strokeWidth={3.5} /></span>
              Terminó: queda marcado hasta que lo veas
            </li>
          </ul>

          <p className="muted small connect-how">
            Para esto, CodeHub agrega unos <em>hooks</em> a tu configuración de Claude Code (
            <span className="mono">{status?.path ?? "…/.claude/settings.json"}</span>). Sirven para la extensión de VS Code
            y para la terminal, y no tocan el resto de tu configuración. Las sesiones que ya estaban abiertas empiezan a
            avisar cuando las reinicies.
          </p>

          {status && !status.listening && (
            <div className="notice" role="alert">
              <IconAlert size={16} />
              <span className="notice-text">
                CodeHub no pudo abrir el puerto local 47821 (¿hay otra copia abierta?). Los avisos no van a llegar hasta que
                lo reinicies.
              </span>
            </div>
          )}
          {error && (
            <div className="notice" role="alert">
              <IconAlert size={16} />
              <span className="notice-text">{error}</span>
            </div>
          )}

          <div className="actions">
            {status?.installed && (
              <span className="connect-ok">
                <span className="dot dot-ok" aria-hidden="true" />
                Conectado
              </span>
            )}
            <button type="button" className="btn-ghost" onClick={() => close()}>
              {status?.installed ? "Listo" : "Ahora no"}
            </button>
            <button type="button" className={status?.installed ? "btn-ghost danger" : "btn-primary"} disabled={!status || busy} onClick={toggle}>
              {status?.installed ? "Desconectar" : "Conectar"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
