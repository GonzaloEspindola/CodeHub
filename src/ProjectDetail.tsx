import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { openExternal, repoDetails } from "./api";
import { IconArrowLeft, IconPlay } from "./icons";
import { vtName } from "./motion";
import ProjectConfig from "./ProjectConfig";
import Tabs from "./Tabs";
import Notes from "./Notes";
import TaskBoard from "./TaskBoard";
import { CloseButton, ProjectIcon, Status } from "./ui";
import type { ActionCfg, Automation, Folder, GitInfo, Group, RepoDetails, Summary, Task } from "./types";

interface Props {
  group: Group;
  folder: Folder;
  info?: GitInfo;
  icon?: string | null;
  summary: Summary;
  automation: Automation;
  onAutomation: (next: Automation) => void;
  onTasks: (next: Task[]) => void;
  /** Cambia las notas o las credenciales del proyecto. */
  onFolder: (patch: Pick<Folder, "notes" | "credentials">) => void;
  onRunAction: (action: ActionCfg) => void;
  onOpen: () => void;
  /** Si ya está abierto: en vez de abrirlo, se trae al frente o se cierra. */
  running: boolean;
  onFront: () => void;
  onClose: () => void;
  onBack: () => void;
  onRemove: () => void;
  onError: (message: string) => void;
  initialTab?: Tab;
  /** Tarea para abrir al entrar a «Tareas». */
  initialTask?: string;
}

export type Tab = "info" | "tasks" | "notes" | "config";

const rtf = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

function timeAgo(iso: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  for (const [unit, secs] of UNITS) if (Math.abs(diff) >= secs) return rtf.format(Math.round(diff / secs), unit);
  return "recién";
}

const fullDate = (iso: string) =>
  new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });

/** Dirección web del remoto (convierte git@host:usuario/repo.git), o null si no se puede abrir. */
function webUrl(remote: string): string | null {
  let url = remote.trim();
  const ssh = url.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/);
  if (ssh) url = `https://${ssh[1]}/${ssh[2]}`;
  if (!/^https?:\/\//.test(url)) return null;
  return url.replace(/\.git$/, "").replace(/\/\/[^@/]+@/, "//");
}

export default function ProjectDetail(p: Props) {
  const { group, folder } = p;
  const id = useId();
  const [tab, setTabNow] = useState<Tab>(p.initialTab ?? "info");
  /** Hacia dónde entra el contenido: del lado de la pestaña elegida. */
  const [dir, setDir] = useState(0);
  const setTab = (next: Tab) => {
    const order: Tab[] = ["info", "tasks", "notes", "config"];
    setDir(Math.sign(order.indexOf(next) - order.indexOf(tab)));
    setTabNow(next);
  };
  const [details, setDetails] = useState<RepoDetails | null>(null);

  // Se vuelve a leer cuando cambia el estado de git (por ejemplo, al volver a la ventana).
  useEffect(() => {
    let alive = true;
    repoDetails(folder.path).then((d) => alive && setDetails(d));
    return () => {
      alive = false;
    };
  }, [folder.path, p.info]);

  const tasks = folder.tasks ?? [];
  const open = tasks.filter((t) => t.status !== "done").length;
  const notes = folder.notes?.length ?? 0;
  const tabs: { id: Tab; label: ReactNode }[] = [
    { id: "info", label: "Información general" },
    {
      id: "tasks",
      label: (
        <>
          Tareas
          {open > 0 && <span className="tab-count">{open}</span>}
        </>
      ),
    },
    {
      id: "notes",
      label: (
        <>
          Notas
          {notes > 0 && <span className="tab-count">{notes}</span>}
        </>
      ),
    },
    { id: "config", label: "Configuración" },
  ];

  return (
    <>
      <div className="head">
        <div className="detail-title">
          <nav className="crumbs" aria-label="Ubicación">
            <button className="back" onClick={p.onBack}>
              <IconArrowLeft size={14} />
              Grupos
            </button>
            <span aria-hidden="true">/</span>
            <span>{group.name}</span>
          </nav>
          <div className="detail-name">
            <ProjectIcon folder={folder} icon={p.icon} morph large />
            <div className="detail-text">
              <h1 style={{ viewTransitionName: vtName(folder.id, "name") } as CSSProperties}>{folder.name}</h1>
              <div className="mono muted small" title={folder.path}>{folder.path}</div>
            </div>
            <Status summary={p.summary} />
          </div>
        </div>
        {p.running ? (
          <div className="open-actions">
            <button className="btn-primary" onClick={p.onFront}>Traer al frente</button>
            <CloseButton name={group.name} onClose={p.onClose} />
          </div>
        ) : (
          <button className="btn-primary" onClick={p.onOpen}>
            <IconPlay size={14} />
            Abrir
          </button>
        )}
      </div>

      <Tabs items={tabs} value={tab} onChange={setTab} label={`Detalle de ${folder.name}`} idPrefix={id} />

      <div key={tab} className="tab-panel" style={{ "--dir": dir } as CSSProperties} role="tabpanel" aria-labelledby={`${id}-${tab}`}>
        {tab === "config" ? (
          <ProjectConfig
            group={group}
            folder={folder}
            automation={p.automation}
            onAutomation={p.onAutomation}
            onRunAction={p.onRunAction}
            onRemove={p.onRemove}
          />
        ) : tab === "tasks" ? (
          <TaskBoard tasks={tasks} onChange={p.onTasks} initialTask={p.initialTask} />
        ) : tab === "notes" ? (
          <Notes
            notes={folder.notes ?? []}
            credentials={folder.credentials ?? []}
            onNotes={(next) => p.onFolder({ notes: next })}
            onCredentials={(next) => p.onFolder({ credentials: next })}
            onError={p.onError}
          />
        ) : (
          <ProjectInfo info={p.info} details={details} onError={p.onError} />
        )}
      </div>
    </>
  );
}

function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? "fact wide" : "fact"}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Chips({ items, mono }: { items: string[]; mono?: boolean }) {
  return (
    <span className="chips">
      {items.map((i) => (
        <span key={i} className={mono ? "chip mono" : "chip"}>{i}</span>
      ))}
    </span>
  );
}

function Skeleton() {
  return (
    <div className="info-card" aria-busy="true" aria-label="Leyendo el repositorio">
      <div className="facts">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="fact">
            <span className="skeleton" style={{ width: 70 }} />
            <span className="skeleton" style={{ width: 120 + ((i * 37) % 60) }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ProjectInfo({ info, details: d, onError }: { info?: GitInfo; details: RepoDetails | null; onError: (m: string) => void }) {
  if (!d) return <Skeleton />;

  const web = d.remote ? webUrl(d.remote) : null;
  const ahead = info?.ahead ?? 0;
  const sync = !d.upstream
    ? "Sin rama remota"
    : ahead === 0 && d.behind === 0
      ? "Al día"
      : [ahead > 0 && `${ahead} para subir`, d.behind > 0 && `${d.behind} para bajar`].filter(Boolean).join(" · ");

  return (
    <div className="info">
      <section className="info-card" aria-label="Repositorio">
        <dl className="facts">
          {d.isRepo ? (
            <>
              <Fact label="Rama">
                <span className="mono">{info?.branch ?? "…"}</span>
                {d.upstream && <span className="muted mono"> → {d.upstream}</span>}
              </Fact>
              <Fact label="Sincronización">
                {sync}
                {d.upstream && <span className="muted small"> (según el último fetch)</span>}
              </Fact>
              <Fact label="Remoto">
                {!d.remote ? (
                  <span className="muted">Sin remoto</span>
                ) : web ? (
                  <button className="link inline" onClick={() => openExternal(web).catch((e) => onError(String(e)))}>
                    {web.replace(/^https?:\/\//, "")}
                  </button>
                ) : (
                  <span className="mono">{d.remote}</span>
                )}
              </Fact>
              <Fact label="Commits">{d.commitCount.toLocaleString("es")}</Fact>
              {d.firstCommit && (
                <Fact label="Primer commit">
                  {fullDate(d.firstCommit)} <span className="muted">({timeAgo(d.firstCommit)})</span>
                </Fact>
              )}
              <Fact label="Contribuidores">{d.contributors}</Fact>
              <Fact label="Ramas locales">
                <span title={d.branches.join(", ")}>{d.branches.length}</span>
              </Fact>
              {d.lastTag && (
                <Fact label="Última etiqueta">
                  <span className="mono">{d.lastTag}</span>
                </Fact>
              )}
            </>
          ) : (
            <Fact label="Git">
              <span className="muted">No es un repositorio git</span>
            </Fact>
          )}
          {d.version && (
            <Fact label="Versión">
              <span className="mono">{d.version}</span>
            </Fact>
          )}
          {d.packageManager && <Fact label="Gestor de paquetes">{d.packageManager}</Fact>}
          {d.stack.length > 0 && (
            <Fact label="Tecnologías" wide>
              <Chips items={d.stack} />
            </Fact>
          )}
          {d.description && (
            <Fact label="Descripción" wide>
              {d.description}
            </Fact>
          )}
          {d.scripts.length > 0 && (
            <Fact label="Scripts" wide>
              <Chips items={d.scripts} mono />
            </Fact>
          )}
        </dl>
      </section>

      {d.recent.length > 0 && (
        <section className="info-card" aria-label="Últimos commits">
          <div className="section-label">Últimos commits</div>
          <ul className="commits">
            {d.recent.map((c, i) => (
              <li key={c.hash} className="commit" style={{ "--i": i } as CSSProperties}>
                <span className="mono muted">{c.hash}</span>
                <span className="commit-subject" title={c.subject}>{c.subject}</span>
                <span className="muted small" title={fullDate(c.date)}>
                  {c.author} · {timeAgo(c.date)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
