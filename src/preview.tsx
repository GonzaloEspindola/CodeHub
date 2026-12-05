// Vista previa de diseño (solo desarrollo): todos los avisos y estados en una página, con los mismos estilos y
// componentes de la app. Se abre en http://localhost:1420/preview.html con `npm run dev`. No entra en la app.
import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";
import "./dock.css";
import { NotchGlyph } from "./App";
import { Mascot, MiniMascot, type MascotMood } from "./Mascot";
import { IconHome, IconChat, IconPlus, IconSettings, IconMinus, IconCompact } from "./icons";

type Tone = "waiting" | "done" | "working" | "running" | "idle";

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 40 }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 15 }}>{title}</h2>
      {note && <p className="muted" style={{ margin: "0 0 14px", fontSize: 12.5 }}>{note}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>{children}</div>
    </section>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="muted" style={{ fontSize: 11, marginTop: 8, fontFamily: "var(--mono)" }}>{children}</div>;
}

/** Simula la ventana transparente del tamaño justo, sobre un «escritorio». */
function Win({ w, h, children, label }: { w: number; h: number; children: React.ReactNode; label: string }) {
  return (
    <div>
      <div style={{ width: w, height: h, position: "relative", transform: "translateZ(0)", outline: "1px dashed rgba(255,255,255,.08)" }}>{children}</div>
      <Label>{label}</Label>
    </div>
  );
}

function Pill({ tone, title, detail, running }: { tone: Tone; title: string; detail: string; running?: number }) {
  return (
    <Win w={260} h={34} label={`notch plegado · ${tone}`}>
      <div className="island-viewport notch-viewport">
        <button type="button" className={`notch-pill tone-${tone}`}>
          <NotchGlyph tone={tone} />
          <span className="notch-title">{title}</span>
          <span className="notch-detail">{detail}</span>
          {running ? <span className="notch-run">▶ {running}</span> : null}
        </button>
      </div>
    </Win>
  );
}

function NotchAlert({ state, name, msg }: { state: "waiting" | "done"; name: string; msg: string }) {
  const waiting = state === "waiting";
  return (
    <Win w={470} h={104} label={`aviso en el notch · ${state}`}>
      <div className="island-viewport notch-viewport">
        <div className={`notch-alert ${state}`} role="alert">
          <Mascot size={50} mood={state} />
          <div className="notch-alert-body">
            <div className="notch-alert-head">
              <span className="notch-alert-name">{name}</span>
              <span className="notch-alert-status">{waiting ? "Claude necesita tu permiso" : "Claude terminó"}</span>
            </div>
            <div className="notch-alert-msg">{msg}</div>
            <div className="notch-alert-actions">
              <button type="button" className="notch-alert-go">{waiting ? "Abrir proyecto" : "Ver chat"}</button>
              <button type="button" className="notch-alert-ok">OK</button>
            </div>
          </div>
          {!waiting && <span className="notch-alert-timer" style={{ animationDuration: "9000ms" }} />}
        </div>
      </div>
    </Win>
  );
}

function IslandBar() {
  return (
    <header className="island-bar">
      <div className="island-bar-group">
        <button type="button" className="island-nav-btn icon-only"><IconHome size={15} /></button>
        <button type="button" className="island-nav-btn active icon-only"><IconChat size={15} /></button>
        <button type="button" className="island-nav-btn icon-only"><IconPlus size={16} /></button>
      </div>
      <div className="island-bar-group">
        <button type="button" className="island-nav-btn icon-only"><IconCompact size={15} /></button>
        <button type="button" className="island-nav-btn icon-only"><IconSettings size={15} /></button>
        <button type="button" className="island-nav-btn icon-only"><IconMinus size={15} /></button>
      </div>
    </header>
  );
}

function Banner({ state }: { state: "waiting" | "done" }) {
  return (
    <Win w={680} h={150} label={`franja con el notch abierto · ${state}`}>
      <div className="island-viewport notch-viewport">
        <div className="island notch-open">
          <IslandBar />
          <div className={`notch-banner ${state}`} role="alert">
            <span className={state === "waiting" ? "dot dot-warn" : "dot dot-ok"} />
            <span className="notch-alert-name">PlataFacil</span>
            <span className="notch-banner-msg">{state === "waiting" ? "Pide permiso para usar Bash" : "Claude terminó"}</span>
            <button type="button" className="notch-alert-go">Ir</button>
            <button type="button" className="notch-alert-ok">OK</button>
          </div>
          <div className="island-stage glow-chat" />
        </div>
      </div>
    </Win>
  );
}

function AlertHero({ state }: { state: "waiting" | "done" }) {
  const isWait = state === "waiting";
  return (
    <Win w={600} h={244} label={`Inicio con alerta · ${state}`}>
      <div className="island-viewport notch-viewport">
        <div className="island notch-open">
          <IslandBar />
          <div className={`island-stage ${isWait ? "glow-waiting" : "glow-done"}`}>
            <div className="alert-hero">
              <Mascot size={66} mood={state} />
              <div className="alert-hero-body">
                <div className="alert-status-line">
                  <span className={isWait ? "dot dot-warn" : "dot dot-ok"} />
                  <span className="alert-project">PlataFacil</span>
                  <span className="muted">{isWait ? "Claude necesita tu permiso" : "Claude Code terminó"}</span>
                </div>
                <div className="alert-cmd">{isWait ? "Esperando confirmación" : "Ejecutó"} · plata-facil</div>
                <div className="alert-cta-row">
                  <button type="button" className="btn-primary">Abrir proyecto</button>
                  <button type="button" className="btn-secondary">OK</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Win>
  );
}

function ToastCard({ state }: { state: "waiting" | "done" }) {
  const isWait = state === "waiting";
  return (
    <Win w={456} h={142} label={`ventana de avisos (notch oculto) · ${state}`}>
      <div className="toasts">
        <div className={`toast ${state}`} role="alert">
          <Mascot size={54} mood={state} />
          <div className="toast-body">
            <div className="toast-project">
              <span className={isWait ? "dot dot-warn" : "dot dot-ok"} />
              <span className="toast-status">{isWait ? "Claude necesita tu permiso" : "Claude Code terminó"}</span>
              <span className="toast-group">Etiquecosas</span>
            </div>
            <div className="toast-headline">etiquecosas-admin</div>
            <div className="toast-msg">{isWait ? "Pide permiso para usar Bash" : "Listo para revisar"}</div>
            <div className="toast-actions">
              <button type="button" className="toast-btn-primary">Abrir proyecto</button>
              <button type="button" className="toast-btn-ok">OK</button>
            </div>
          </div>
          {!isWait && <span className="toast-timer" style={{ animationDuration: "9000ms" }} />}
        </div>
      </div>
    </Win>
  );
}

const MOODS: MascotMood[] = ["normal", "sleeping", "working", "running", "waiting", "done", "waving"];

function Preview() {
  // #avisos muestra solo la ventana de avisos (para revisar una parte sola).
  if (location.hash === "#avisos") {
    return (
      <div style={{ padding: 24, background: "#2a2f3a", display: "flex", flexDirection: "column", gap: 16 }}>
        <ToastCard state="done" />
        <ToastCard state="waiting" />
      </div>
    );
  }
  return (
    <div style={{ padding: "28px 32px", minHeight: "100vh", background: "radial-gradient(circle at 20% 0%, #2a1f45 0%, #14121c 45%, #0b0b0f 100%)" }}>
      <h1 style={{ margin: "0 0 24px", fontSize: 20 }}>Avisos y estados · vista previa</h1>

      <Section title="Avisos en el notch" note="Lo que sale arriba cuando Claude termina o pide permiso (notch plegado).">
        <NotchAlert state="waiting" name="PlataFacil" msg="Pide permiso para usar Bash" />
        <NotchAlert state="done" name="GalponPro" msg="Listo para revisar" />
      </Section>

      <Section title="Franja de aviso con el notch abierto" note="Si el notch está abierto (chat, ajustes, un diálogo), el aviso sale como franja arriba.">
        <Banner state="waiting" />
        <Banner state="done" />
      </Section>

      <Section title="Inicio con alerta" note="Al abrir el notch en Inicio con algo pendiente.">
        <AlertHero state="waiting" />
        <AlertHero state="done" />
      </Section>

      <Section title="Notch plegado" note="La pastilla con su mini animación según el estado.">
        <Pill tone="idle" title="CodeHub" detail="4 grupos" />
        <Pill tone="working" title="PlataFacil" detail="Edit App.tsx" />
        <Pill tone="running" title="GalponPro" detail="npm run dev" />
        <Pill tone="waiting" title="PlataFacil" detail="necesita tu permiso" />
        <Pill tone="done" title="GalponPro" detail="Claude terminó" running={1} />
      </Section>

      <Section title="Ventana de avisos" note="Respaldo: solo cuando el notch está oculto en la bandeja.">
        <ToastCard state="waiting" />
        <ToastCard state="done" />
      </Section>

      <Section title="Hubi" note="Todos los estados de la mascota.">
        {MOODS.map((m) => (
          <div key={m} style={{ textAlign: "center" }}>
            <div style={{ width: 96, height: 96, display: "grid", placeItems: "center", borderRadius: 18, background: "#0e0e12", border: "1px solid rgba(255,255,255,.06)" }}>
              <Mascot size={70} mood={m} />
            </div>
            <Label>{m}</Label>
          </div>
        ))}
        <div style={{ textAlign: "center" }}>
          <div style={{ width: 96, height: 96, display: "flex", gap: 6, flexWrap: "wrap", alignContent: "center", justifyContent: "center", borderRadius: 18, background: "#0e0e12", border: "1px solid rgba(255,255,255,.06)" }}>
            {(["blue", "coral", "amber", "purple", "emerald"] as const).map((c) => <MiniMascot key={c} color={c} size={26} />)}
          </div>
          <Label>proyectos</Label>
        </div>
      </Section>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Preview />);
