import { useEffect, useState } from "react";
import { api, type ProjectAppearance, type ProjectFile, type Sidebar, type SidebarProject, type Task } from "./api.ts";
import { I } from "./icons.tsx";
import { serverText, useT } from "./i18n.ts";
import { Page } from "./Page.tsx";
import { ProjectSettings } from "./SideSort.tsx";
import { Button, Empty, IconButton } from "./ui.tsx";

type Props = {
  project?: SidebarProject;
  membership: Sidebar["taskProjects"];
  liveTasks: Task[];
  onBack: () => void;
  onNew: () => void;
  onOpen: (task: Task) => void;
  onSave: (cwd: string, instructions: string, appearance: ProjectAppearance) => void;
};

export function ProjectPage({ project, membership, liveTasks, onBack, onNew, onOpen, onSave }: Props) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  const [loaded, setLoaded] = useState<Task[] | null>(null);
  const [error, setError] = useState(false);
  const id = project?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    void api.projectTasks(id).then(
      (tasks) => {
        if (!active) return;
        setLoaded(tasks);
        setError(false);
      },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [id, membership, liveTasks]);

  const tasks = (loaded ?? []).filter((t) => membership[t.id] === id)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <Page title={project?.name ?? tr("Project")} onBack={onBack} className="project-page">
      {project ? (
        <>
          <div className="project-page-actions">
            <Button onClick={onNew}><I.plus />{tr("New task")}</Button>
            <Button onClick={() => setEditing(true)}>{tr("Project settings")}</Button>
          </div>
          {project.cwd && <p className="project-page-folder"><I.folder />{project.cwd}</p>}
          {project.instructions && (
            <div>
              <h2>{tr("Project instructions")}</h2>
              <p className="project-page-instructions">{project.instructions}</p>
            </div>
          )}
          <ProjectFiles id={project.id} membership={membership} />
          {error && <p role="alert">{tr("Could not load project chats.")}</p>}
          {tasks.length ? (
            <ul className="project-page-chats">
              {tasks.map((t) => (
                <li key={t.id}>
                  <Button onClick={() => onOpen(t)}>{serverText(t.title)}</Button>
                  {t.status === "archived" && <span>{tr("Archived")}</span>}
                </li>
              ))}
            </ul>
          ) : loaded && <Empty>{tr("No chats in this project yet.")}</Empty>}
          {editing && <ProjectSettings project={project} onClose={() => setEditing(false)} onSave={(cwd, instructions, appearance) => { onSave(cwd, instructions, appearance); setEditing(false); }} />}
        </>
      ) : <Empty>{tr("This project is unavailable.")}</Empty>}
    </Page>
  );
}

function ProjectFiles({ id, membership }: { id: string; membership: Sidebar["taskProjects"] }) {
  const tr = useT();
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void api.projectFiles(id).then(
      (list) => { if (active) setFiles(list); },
      () => { if (active) setError(tr("Could not load project files.")); },
    );
    return () => { active = false; };
  }, [id, membership, tr]);

  async function change(update: () => Promise<ProjectFile[]>) {
    setBusy(true);
    setError("");
    try {
      setFiles(await update());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>{tr("Project files")}</h2>
      <ul className="project-page-chats">
        {files.map((file) => (
          <li key={file.id}>
            <span>{file.name}</span>
            <IconButton size="sm" label={tr("Remove project file {name}", { name: file.name })} disabled={busy}
              onClick={() => void change(() => api.changeProjectFiles(id, { remove: file.id }))}>
              <I.close />
            </IconButton>
          </li>
        ))}
      </ul>
      <label className="project-page-file-picker">
        <span>{tr("Add a text file (up to 24 KB)")}</span>
        <input type="file" accept="text/*,.md,.json,.csv,.yaml,.yml" disabled={busy} onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          if (file.size > 24_000) {
            setError(tr("Choose a non-empty text file under 24 KB."));
            return;
          }
          void change(async () => api.changeProjectFiles(id, { name: file.name, text: await file.text() }));
        }} />
      </label>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
