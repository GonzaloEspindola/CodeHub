import { useEffect, useId, useState } from "react";
import { claudeHooks, connectClaude, type HooksStatus } from "./claude";
import { IconAlert, IconCheck, IconSparkles } from "./icons";
import { loadStore } from "./api";
import { readNotify, saveNotify, testAlert, type NotifySettings } from "./notify";
import { Modal, Switch } from "./ui";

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

          <NotifyPrefs />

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

/** Avisos en pantalla cuando Claude termina o pide permiso: dónde aparecen y si suenan. */
function NotifyPrefs() {
  const [prefs, setPrefs] = useState<NotifySettings>(readNotify);
  const set = (patch: Partial<NotifySettings>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveNotify(next);
  };
  const test = async (state: "waiting" | "done") => {
    const store = await loadStore();
    await testAlert(state, store.groups[0]?.folders[0]?.path ?? "C:/proyecto");
  };

  return (
    <section className="notify-prefs" aria-label="Avisos en pantalla">
      <div className="notify-row">
        <span>
          <strong>Avisos en pantalla</strong>
          <span className="muted small"> · cuando termina o pide permiso</span>
        </span>
        <Switch checked={prefs.enabled} onChange={(enabled) => set({ enabled })} label="Avisos en pantalla" />
      </div>
      {prefs.enabled && (
        <>
          <div className="notify-row">
            <span>Dónde</span>
            <div className="segmented" role="group" aria-label="Dónde aparecen">
              <button type="button" aria-pressed={prefs.position === "top"} onClick={() => set({ position: "top" })}>Arriba</button>
              <button type="button" aria-pressed={prefs.position === "bottom"} onClick={() => set({ position: "bottom" })}>Abajo</button>
            </div>
          </div>
          <div className="notify-row">
            <span>Con sonido</span>
            <Switch checked={prefs.sound} onChange={(sound) => set({ sound })} label="Con sonido" />
          </div>
          <div className="notify-row">
            <span>No avisar si ya estoy en ese proyecto</span>
            <Switch checked={prefs.skipFront} onChange={(skipFront) => set({ skipFront })} label="No avisar si ya estoy en ese proyecto" />
          </div>
          <div className="notify-row">
            <span className="muted small">Probar cómo se ve y suena</span>
            <div className="notify-test">
              <button type="button" className="btn-ghost" onClick={() => test("done")}>Terminó</button>
              <button type="button" className="btn-ghost" onClick={() => test("waiting")}>Pide permiso</button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
