import { useEffect, useId, useRef, type CSSProperties } from "react";
import { IconBranch, IconCheck, IconChevron, IconFolderPlus, IconFront, IconPlay, IconSettings, IconTrash } from "./icons";
import { vtName } from "./motion";
import type { Tab } from "./ProjectDetail";
import { CLAUDE_LABEL, type ClaudeState } from "./claude";
import { CloseButton, IconButton, GroupAvatar, ProjectIcon, Status } from "./ui";
import { CATEGORY_LABEL, type Folder, type GitInfo, type Group, type Summary } from "./types";

export type View = "list" | "cards";

interface Props {
  group: Group;
  index: number;
  expanded: boolean;
  view: View;
  infos: Record<string, GitInfo>;
  icons: Record<string, string | null>;
  summary: Summary;
  /** Lo que está haciendo Claude Code en los proyectos del grupo, si avisó algo. */
  claude: ClaudeState | null;
  branch: string;
  summarize: (info?: GitInfo) => Summary;
  onToggle: () => void;
  /** Abre el grupo completo, o solo un proyecto. */
  onOpen: (folderId?: string) => void;
  /** Si el grupo tiene ventanas abiertas: en vez de abrirlo, se trae al frente o se cierra. */
  running: boolean;
  onFront: () => void;
  onClose: () => void;
  /** Muestra el detalle de un proyecto, en la pestaña indicada. */
  onView: (folderId: string, tab?: Tab) => void;
  /** Abre la configuración del grupo (cómo se abre: ventana, Claude Code, acciones propias). */
  onConfigure: () => void;
  onAddProject: () => void;
  onRemove: () => void;
  /** Proyecto que comparte transición con el detalle (el que se abrió o se está abriendo). */
  morphId: string | null;
  /** En «Todos los grupos» se indica la categoría de cada uno. */
  showCategory: boolean;
}

const plural = (n: number) => `${n} ${n === 1 ? "proyecto" : "proyectos"}`;

export default function GroupSection(p: Props) {
  const { group } = p;
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const icon = group.folders.map((f) => p.icons[f.path]).find(Boolean);

  // El contenido plegado sigue en el DOM (para animar la altura), pero no recibe foco ni lectores de pantalla.
  useEffect(() => {
    if (body.current) body.current.inert = !p.expanded;
  }, [p.expanded]);

  const live = (
    <>
      <IconButton label={`Traer al frente ${group.name}`} tip="Al frente" onClick={p.onFront}>
        <IconFront />
      </IconButton>
      <CloseButton className="sm" name={group.name} onClose={p.onClose} />
    </>
  );

  const project = (f: Folder, i: number) => {
    const info = p.infos[f.path];
    const view = () => p.onView(f.id);
    const style = { "--i": i } as CSSProperties;
    const morph = f.id === p.morphId;
    const nameStyle = morph ? ({ viewTransitionName: vtName(f.id, "name") } as CSSProperties) : undefined;
    const tools = (
      <div className="row-tools" onClick={(e) => e.stopPropagation()}>
        <IconButton label={`Configurar ${f.name}`} tip="Configurar" className="spin" onClick={() => p.onView(f.id, "config")}>
          <IconSettings />
        </IconButton>
        {/* Las ventanas se siguen por grupo: si tiene varios proyectos, no se sabe cuál de ellos está abierto. */}
        {p.running && group.folders.length === 1 ? live : (
          <IconButton label={`Abrir ${f.name}`} tip="Abrir" className="go" onClick={() => p.onOpen(f.id)}>
            <IconPlay />
          </IconButton>
        )}
      </div>
    );
    // Es un botón para llegar con el teclado; el clic sube a la fila, que es la que abre el detalle.
    const name = (
      <button type="button" className="project-name" style={nameStyle}>
        {f.name}
      </button>
    );
    return p.view === "list" ? (
      <li key={f.id} className="project-row" style={style} onClick={view}>
        <ProjectIcon folder={f} icon={p.icons[f.path]} morph={morph} index={i} />
        <div className="folder-main">
          {name}
          <div className="mono muted small" title={f.path}>{f.path}</div>
        </div>
        <span className="mono small branch">
          {info?.isRepo && (
            <>
              <IconBranch size={13} />
              <span className="branch-name">{info.branch}</span>
            </>
          )}
        </span>
        <Status summary={p.summarize(info)} />
        {tools}
      </li>
    ) : (
      <li key={f.id} className="project-card" style={style} onClick={view}>
        <div className="card-head">
          <ProjectIcon folder={f} icon={p.icons[f.path]} morph={morph} large index={i} />
          <div className="folder-main">
            {name}
            <div className="mono muted small" title={f.path}>{f.path}</div>
          </div>
        </div>
        <div className="card-meta">
          <span className="mono small branch">
            {info?.isRepo ? (
              <>
                <IconBranch size={13} />
                <span className="branch-name">{info.branch}</span>
              </>
            ) : (
              "sin git"
            )}
          </span>
          <Status summary={p.summarize(info)} />
        </div>
        {tools}
      </li>
    );
  };

  return (
    <section className={p.expanded ? "group open" : "group"} style={{ "--i": p.index } as CSSProperties}>
      <div className="group-line">
        <button className="group-toggle" aria-expanded={p.expanded} aria-controls={`${id}-body`} onClick={p.onToggle}>
          <IconChevron className="chevron" />
          <span className="tile"><GroupAvatar group={group} icon={icon} index={p.index} size={26} /></span>
          <span className="row-name">
            <span className="row-title">
              {group.name}
              {p.running && <span className="open-tag">Abierto</span>}
            </span>
            <span className="muted small row-sub">
              {plural(group.folders.length)}
              {p.showCategory && group.category && (
                <span className={`cat-badge cat-${group.category}`}>{CATEGORY_LABEL[group.category]}</span>
              )}
            </span>
          </span>
          {p.claude && (
            <span className={`claude-chip ${p.claude}`}>
              <span className={`claude-mark ${p.claude}`} aria-hidden="true">
                {p.claude === "waiting" ? "!" : p.claude === "done" ? <IconCheck size={9} strokeWidth={3.5} /> : null}
              </span>
              {CLAUDE_LABEL[p.claude]}
            </span>
          )}
          <span className="row-branch mono">{p.branch}</span>
          <Status summary={p.summary} />
        </button>
        <div className="row-tools">
          <IconButton label={`Configurar el grupo ${group.name}`} tip="Configurar grupo" className="spin" onClick={p.onConfigure}>
            <IconSettings />
          </IconButton>
          {p.running ? live : (
            <IconButton label={`Abrir el grupo ${group.name}`} tip="Abrir grupo" className="go" onClick={() => p.onOpen()}>
              <IconPlay />
            </IconButton>
          )}
        </div>
      </div>

      <div className="collapse" id={`${id}-body`} data-open={p.expanded}>
        <div className="collapse-inner" ref={body}>
          <div className="group-body">
            {group.folders.length === 0 ? (
              <p className="muted small">Este grupo todavía no tiene proyectos.</p>
            ) : (
              <ul className={p.view === "list" ? "projects" : "projects grid"}>{group.folders.map(project)}</ul>
            )}
            <div className="group-foot">
              <button className="btn-ghost" onClick={p.onAddProject}>
                <IconFolderPlus size={15} />
                Agregar proyecto
              </button>
              <button className="btn-ghost danger" onClick={p.onRemove}>
                <IconTrash size={15} />
                Quitar grupo
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
