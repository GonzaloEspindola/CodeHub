import { useId, useState, type ReactNode } from "react";
import ActionList, { ActionCard } from "./ActionList";
import { DEFAULT_LAYOUT, TEMPLATES } from "./layout";
import LayoutEditor from "./LayoutEditor";
import { IconArrowLeft, IconBriefcase, IconCheck, IconFolderPlus, IconHome, IconLayers, IconLayout, IconPlay, IconTrash, IconWindow } from "./icons";
import { CloseButton, KindTile, Modal, Status, Switch } from "./ui";
import { CATEGORY_LABEL, type ActionCfg, type ActionKind, type Automation, type Category, type ClaudeChat, type Group, type Summary, type WindowLayout } from "./types";

interface Props {
  group: Group;
  automation: Automation;
  summary: Summary;
  tile: ReactNode;
  onAutomation: (next: Automation) => void;
  onCategory: (category: Category) => void;
  /** Disposición general de ventanas, la que se usa si el grupo no tiene una propia. */
  general: WindowLayout | undefined;
  /** Propia del grupo, o undefined para usar la general. */
  onLayout: (layout: WindowLayout | undefined) => void;
  onEditGeneral: () => void;
  onRunAction: (action: ActionCfg) => void;
  onOpen: () => void;
  /** Si el grupo tiene ventanas abiertas: en vez de abrirlo, se trae al frente o se cierra. */
  running: boolean;
  onFront: () => void;
  onClose: () => void;
  onBack: () => void;
  onAddProject: () => void;
  onRemove: () => void;
}

// El editor es de cada proyecto; el grupo suma lo que no pertenece a ninguno.
const ADDABLE: ActionKind[] = ["terminal", "url", "command"];

const NO_CHAT: ClaudeChat = { enabled: false, prompt: "" };

function generalSummary(general: WindowLayout | undefined): string {
  if (!general?.enabled) return "Apagada: las ventanas quedan donde abren";
  return `${TEMPLATES[general.template].label}, para todos los grupos`;
}

const CATEGORIES: { id: Category; icon: typeof IconHome; desc: string }[] = [
  { id: "work", icon: IconBriefcase, desc: "Proyectos del trabajo o de clientes" },
  { id: "personal", icon: IconHome, desc: "Proyectos propios y experimentos" },
];

export default function GroupConfig(p: Props) {
  const { group, automation } = p;
  const id = useId();
  const [chatOpen, setChatOpen] = useState(false);
  const multiple = group.folders.length > 1;
  const join = automation.joinFolders !== false;
  const chat = automation.claudeChat ?? NO_CHAT;
  // Con varias ventanas de VS Code no queda claro en cuál abrir el chat.
  const chatBlocked = multiple && !join;
  const setChat = (change: Partial<ClaudeChat>) => p.onAutomation({ ...automation, claudeChat: { ...chat, ...change } });

  const claudeCard = (
    <ActionCard
      index={0}
      kind="claude"
      name="Claude Code"
      sub={chatBlocked ? "Requiere una sola ventana" : chat.prompt.trim() || "Chat en la ventana del grupo"}
      enabled={chat.enabled && !chatBlocked}
      toggleDisabled={chatBlocked}
      onToggle={(enabled) => setChat({ enabled })}
      onOpen={() => setChatOpen(true)}
    />
  );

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
            <span>Configuración</span>
          </nav>
          <div className="detail-name">
            {p.tile}
            <div className="detail-text">
              <h1>{group.name}</h1>
              <div className="muted small">
                {group.folders.length} {group.folders.length === 1 ? "proyecto" : "proyectos"}
              </div>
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
            Abrir grupo
          </button>
        )}
      </div>

      <div className="panel tab-panel">
        <p className="panel-note">
          Al abrir el grupo se ejecutan las acciones activas de cada proyecto y, además, lo que configures acá. Abrir un
          proyecto ejecuta únicamente lo de ese proyecto.
        </p>

        <section className="config-section" aria-labelledby={`${id}-cat`}>
          <h2 id={`${id}-cat`} className="section-label">Categoría</h2>
          <div className="category-picker" role="radiogroup" aria-labelledby={`${id}-cat`}>
            {CATEGORIES.map(({ id: c, icon: Icon, desc }) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={group.category === c}
                className={`category-option cat-${c}`}
                onClick={() => p.onCategory(c)}
              >
                <span className="category-icon"><Icon size={18} /></span>
                <span className="setting-text">
                  <span className="setting-title">{CATEGORY_LABEL[c]}</span>
                  <span className="muted small">{desc}</span>
                </span>
                <span className="category-check" aria-hidden="true"><IconCheck size={12} strokeWidth={3} /></span>
              </button>
            ))}
          </div>
        </section>

        <section className="config-section" aria-labelledby={`${id}-win`}>
          <h2 id={`${id}-win`} className="section-label">Ventana</h2>
          <div className={multiple ? "setting card" : "setting card disabled"}>
            <span className="setting-icon"><IconWindow size={18} /></span>
            <div className="setting-text">
              <span className="setting-title">Abrir los proyectos juntos</span>
              <span className="muted small">
                {multiple
                  ? "Crea un workspace de VS Code con todos los proyectos del grupo. Apagado, cada uno abre su propia ventana."
                  : "Con un solo proyecto siempre se abre una sola ventana."}
              </span>
            </div>
            <Switch
              checked={join}
              disabled={!multiple}
              onChange={(joinFolders) => p.onAutomation({ ...automation, joinFolders })}
              label="Abrir los proyectos juntos en una sola ventana"
            />
          </div>
        </section>

        <section className="config-section" aria-labelledby={`${id}-layout`}>
          <h2 id={`${id}-layout`} className="section-label">Disposición de ventanas</h2>
          <div className="category-picker" role="radiogroup" aria-labelledby={`${id}-layout`}>
            <button
              type="button"
              role="radio"
              aria-checked={!group.layout}
              className="category-option layout-option"
              onClick={() => p.onLayout(undefined)}
            >
              <span className="category-icon"><IconLayers size={18} /></span>
              <span className="setting-text">
                <span className="setting-title">Usar la general</span>
                <span className="muted small">{generalSummary(p.general)}</span>
              </span>
              <span className="category-check" aria-hidden="true"><IconCheck size={12} strokeWidth={3} /></span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!!group.layout}
              className="category-option layout-option"
              onClick={() => !group.layout && p.onLayout({ ...(p.general ?? DEFAULT_LAYOUT), enabled: true })}
            >
              <span className="category-icon"><IconLayout size={18} /></span>
              <span className="setting-text">
                <span className="setting-title">Propia de este grupo</span>
                <span className="muted small">Reemplaza a la general solo acá</span>
              </span>
              <span className="category-check" aria-hidden="true"><IconCheck size={12} strokeWidth={3} /></span>
            </button>
          </div>
          {group.layout ? (
            <LayoutEditor value={group.layout} onChange={p.onLayout} />
          ) : (
            <button type="button" className="btn-ghost layout-edit-general" onClick={p.onEditGeneral}>
              Editar la disposición general
            </button>
          )}
        </section>

        <section className="config-section" aria-labelledby={`${id}-actions`}>
          <h2 id={`${id}-actions`} className="section-label">Acciones del grupo</h2>
          <p className="muted small hint">
            Se ejecutan solo al abrir el grupo completo: el chat de Claude Code y lo que no es de un proyecto en particular
            (por ejemplo, levantar servicios compartidos).
          </p>
          {group.folders.length === 0 ? (
            <ul className="action-grid">{claudeCard}</ul>
          ) : (
            <ActionList
              group={group}
              actions={automation.groupActions ?? []}
              onChange={(groupActions) => p.onAutomation({ ...automation, groupActions })}
              onRun={p.onRunAction}
              label={`Acciones del grupo ${group.name}`}
              addable={ADDABLE}
              defaultFolderId={group.folders[0]!.id}
              folders={group.folders}
              leading={claudeCard}
            />
          )}
        </section>

        <div className="panel-actions">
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

      {chatOpen && (
        <ClaudeSheet
          chat={chat}
          blocked={chatBlocked}
          onChange={setChat}
          onClose={() => setChatOpen(false)}
        />
      )}
    </>
  );
}

function ClaudeSheet(p: { chat: ClaudeChat; blocked: boolean; onChange: (c: Partial<ClaudeChat>) => void; onClose: () => void }) {
  const id = useId();
  const on = p.chat.enabled && !p.blocked;
  return (
    <Modal labelledBy={`${id}-t`} onClose={p.onClose} className="sheet">
      {(close) => (
        <>
          <div className="sheet-head">
            <KindTile kind="claude" size="lg" />
            <div className="sheet-title">
              <h2 id={`${id}-t`}>Claude Code</h2>
              <span className="muted small">Chat en la ventana del grupo</span>
            </div>
          </div>

          <div className={p.blocked ? "setting disabled" : "setting"}>
            <div className="setting-text">
              <span className="setting-title">Abrir un chat al abrir el grupo</span>
              <span className="muted small">
                {p.blocked
                  ? "Disponible cuando los proyectos se abren juntos: con varias ventanas no hay una sola donde abrirlo."
                  : "Necesita la extensión Claude Code en VS Code. Se abre cuando la ventana termina de cargar."}
              </span>
            </div>
            <Switch checked={on} disabled={p.blocked} onChange={(enabled) => p.onChange({ enabled })} label="Abrir un chat de Claude Code" />
          </div>

          {on && (
            <div className="field reveal">
              <label className="field-label" htmlFor={`${id}-prompt`}>Mensaje inicial (opcional)</label>
              <textarea
                id={`${id}-prompt`}
                className="prose"
                rows={3}
                placeholder="por ejemplo: Resumime qué cambió desde ayer en estos proyectos"
                value={p.chat.prompt}
                onChange={(e) => p.onChange({ prompt: e.target.value })}
              />
              <span className="muted small hint">
                Si lo tenías encadenado al editor de un proyecto (<span className="mono">&& code --open-url …</span>), quitalo
                de ahí para no abrir dos chats.
              </span>
            </div>
          )}

          <div className="sheet-foot">
            <span />
            <button type="button" className="btn-primary" onClick={() => close()}>Listo</button>
          </div>
        </>
      )}
    </Modal>
  );
}
