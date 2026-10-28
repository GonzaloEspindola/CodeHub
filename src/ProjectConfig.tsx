import ActionList from "./ActionList";
import { IconTrash } from "./icons";
import type { ActionCfg, ActionKind, Automation, Folder, Group } from "./types";

interface Props {
  group: Group;
  folder: Folder;
  automation: Automation;
  onAutomation: (next: Automation) => void;
  onRunAction: (action: ActionCfg) => void;
  onRemove: () => void;
}

// «Comando en segundo plano» va último: es el menos usado.
const ADDABLE: ActionKind[] = ["editor", "terminal", "url", "command"];

export default function ProjectConfig(p: Props) {
  const { group, folder, automation } = p;
  const mine = automation.actions.filter((a) => a.folderId === folder.id);

  // Reemplaza las acciones de este proyecto y deja las de los demás como están.
  const setMine = (next: ActionCfg[]) =>
    p.onAutomation({ ...automation, actions: [...automation.actions.filter((a) => a.folderId !== folder.id), ...next] });

  return (
    <div className="panel">
      <section className="config-section first">
        <h2 className="section-label">Acciones al abrir</h2>
        <p className="muted small hint">
          Se ejecutan al abrir el proyecto y también al abrir su grupo. Lo que es de la ventana del grupo (abrir los
          proyectos juntos, el chat de Claude Code, comandos compartidos) se configura en el grupo.
        </p>
        <ActionList
          group={group}
          actions={mine}
          onChange={setMine}
          onRun={p.onRunAction}
          label={`Acciones de ${folder.name}`}
          addable={ADDABLE}
          defaultFolderId={folder.id}
        />
        <p className="muted small hint">
          Las terminales integradas en VS Code se crean como tareas automáticas: la primera vez, VS Code pregunta si las
          permitís; elegí «Permitir».
        </p>
      </section>

      <div className="panel-actions">
        <button className="btn-ghost danger" onClick={p.onRemove}>
          <IconTrash size={15} />
          Quitar del grupo
        </button>
      </div>
    </div>
  );
}
