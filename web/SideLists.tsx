// To-dos and Workflows beside a task (web/side.ts): short lists that fit next to the chat. The to-dos: those I do
// (with the open to-dos of done cards), those an agent does (live), the inbox; a box ticks one, a click shows its notes
// and what to do with it, the field on top adds one (⇧T while the list shows). The workflows: each with its state and
// next run; a click opens its task (the list stays). The whole pages stay at G T and G F.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Issue, type IssueList, type Task, type WorkflowJob } from "./api.ts";
import { I, TaskMark } from "./icons.tsx";
import { AgentState, Due, PriorityIcon } from "./Issues.tsx";
import { NEW_TODO, TODOS_EVENT } from "./Todos.tsx";
import { sideSections, type SideView } from "./side.ts";
import { jobName } from "./TaskPages.tsx";
import { whenText } from "./when.ts";
import { needsYou, viewOf } from "./view.ts";

/** The head of the side lists: To-dos · Workflows, with the keys, and the way to the whole page. */
export function SideSwitch({ view, onView, onPage, onClose, counts }: { view: SideView; onView: (v: SideView) => void; onPage?: () => void; onClose?: () => void; counts: Record<SideView, number> }) {
  return (
    <div className="sl-head">
      <div className="seg sl-seg" role="tablist" aria-label="Beside the task">
        <button type="button" role="tab" aria-selected={view === "todos"} className={view === "todos" ? "on" : ""} onClick={() => onView("todos")} data-tip="To-dos beside the task · ⇧J">
          To-dos <span className="sl-n">{counts.todos}</span>
        </button>
        <button type="button" role="tab" aria-selected={view === "workflows"} className={view === "workflows" ? "on" : ""} onClick={() => onView("workflows")} data-tip="Workflows beside the task · ⇧V">
          Workflows <span className="sl-n">{counts.workflows}</span>
        </button>
      </div>
      <span className="sp" />
      {onPage && (
        <button type="button" className="icon-btn sm" onClick={onPage} aria-label="Open the whole page" data-tip={view === "todos" ? "Whole page · G T" : "Whole page · G F"}>
          <I.expand />
        </button>
      )}
      {onClose && (
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label="Hide" data-tip={`Hide · ${view === "todos" ? "⇧J" : "⇧V"}`}>
          <I.close />
        </button>
      )}
    </div>
  );
}

type TodoProps = {
  tasks: Task[];
  /** Tasks with open to-dos on their done card (mine). */
  cardTasks: Task[];
  onOpenTask: (t: Task) => void;
  onTick: (t: Task, i: number, done?: boolean) => Promise<unknown>;
  onPage: () => void;
  flash: (m: string) => void;
  onCount?: (n: number) => void;
};

/** The open to-dos, short enough for a column next to the chat. */
export function SideTodos({ tasks, cardTasks, onOpenTask, onTick, onPage, flash, onCount }: TodoProps) {
  const [data, setData] = useState<IssueList | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const addRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => {
    api.issues().then(setData, (e: Error) => flash(e.message));
  }, [flash]);
  useEffect(() => {
    load();
    window.addEventListener(TODOS_EVENT, load);
    const neu = () => setTimeout(() => addRef.current?.focus(), 0);
    window.addEventListener(NEW_TODO, neu);
    return () => {
      window.removeEventListener(TODOS_EVENT, load);
      window.removeEventListener(NEW_TODO, neu);
    };
  }, [load]);
  const me = data?.me ?? "me";
  const s = useMemo(() => sideSections(data?.issues ?? [], me), [data, me]);
  const cards = useMemo(() => cardTasks.flatMap((t) => (t.openTodos ?? []).map((x) => ({ task: t, i: x.i, text: x.text, due: x.due }))), [cardTasks]);
  const total = s.mine.length + s.agents.length + s.inbox.length + cards.length;
  useEffect(() => onCount?.(total), [total, onCount]);
  const taskOf = (id?: string) => (id ? tasks.find((t) => t.id === id) : undefined);

  const edit = (i: Issue, fields: Parameters<typeof api.editIssue>[1]) => {
    setData((d) => (d ? { ...d, issues: d.issues.map((x) => (x.id === i.id ? { ...x, ...(fields as Partial<Issue>) } : x)) } : d));
    api.editIssue(i.id, fields).then(load, (e: Error) => {
      flash(e.message);
      load();
    });
  };
  const add = (how: "me" | "inbox") => {
    const title = text.trim();
    if (!title) return;
    setText("");
    api.addIssue({ title, tidy: true, assignee: how === "me" ? me : null, status: how === "me" ? "todo" : "backlog" }).then(
      (i) => {
        setData((d) => (d ? { ...d, issues: [...d.issues, i] } : d));
        flash(how === "me" ? "Added to your to-dos." : "Added to the inbox.");
      },
      (e: Error) => flash(e.message),
    );
  };
  const agent = (i: Issue) => {
    const t = taskOf(i.agentTask);
    if (t && t.status !== "archived") return onOpenTask(t);
    edit(i, { assignee: "agent", status: "progress" });
    api.todoTask({ id: i.id }).then(() => flash(`An agent started on "${i.text.slice(0, 40)}"`), (e: Error) => flash(e.message));
  };

  const row = (i: Issue) => {
    const t = taskOf(i.agentTask);
    const isOpen = open === i.id;
    return (
      <div key={i.id} className={`sl-row ${isOpen ? "open" : ""}`}>
        <div className="sl-line">
          {i.assignee === "agent" ? (
            <span className="sl-agent" data-tip="An agent does it">
              <I.orchestrator />
            </span>
          ) : (
            <button type="button" className="sl-tick" aria-label="Done" data-tip="Done" onClick={() => edit(i, { status: "done" })} />
          )}
          <button type="button" className="sl-text" onClick={() => (i.assignee === "agent" && t ? onOpenTask(t) : setOpen(isOpen ? null : i.id))} data-tip={i.assignee === "agent" && t ? "Open its task" : undefined}>
            <span className="sl-title">{i.text}</span>
            <span className="sl-meta">
              {i.priority > 0 && i.priority < 3 && <PriorityIcon p={i.priority} />}
              {i.assignee === "agent" && t ? <AgentState task={t} /> : null}
              <Due due={i.due} />
            </span>
          </button>
        </div>
        {isOpen && (
          <div className="sl-more">
            {i.notes && <p className="sl-notes">{i.notes}</p>}
            <div className="sl-acts">
              {i.assignee !== "agent" && (
                <button type="button" className="btn" onClick={() => agent(i)}>
                  <I.play /> Let an agent do it
                </button>
              )}
              {!i.assignee && (
                <button type="button" className="btn" onClick={() => edit(i, { assignee: me, status: "todo" })}>
                  I do it
                </button>
              )}
              <button type="button" className="btn ghost" onClick={onPage}>
                Open on the To-dos page
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="sl">
      <form
        className="sl-add"
        onSubmit={(e) => {
          e.preventDefault();
          add("me");
        }}
      >
        <I.plus />
        <input
          ref={addRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.shiftKey) {
              e.preventDefault();
              add("inbox");
            }
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          placeholder="New to-do"
          aria-label="New to-do"
          data-tip="New to-do · ⇧T. ↵ I do it, ⇧↵ inbox"
        />
      </form>
      {!data ? (
        <p className="sl-empty">Loading…</p>
      ) : total === 0 ? (
        <p className="sl-empty">Nothing open. Add one above.</p>
      ) : (
        <>
          {(s.mine.length > 0 || cards.length > 0) && (
            <section className="sl-sec">
              <h4>
                I do it <span className="sl-n">{s.mine.length + cards.length}</span>
              </h4>
              {s.mine.map(row)}
              {cards.map((c) => (
                <div key={`${c.task.id}#${c.i}`} className="sl-row">
                  <div className="sl-line">
                    <button type="button" className="sl-tick" aria-label="Done" data-tip="Done" onClick={() => void onTick(c.task, c.i, true).catch((e: Error) => flash(e.message))} />
                    <button type="button" className="sl-text" onClick={() => onOpenTask(c.task)} data-tip="Open its task">
                      <span className="sl-title">{c.text}</span>
                      <span className="sl-meta">
                        <span className="sl-from">{c.task.title}</span>
                        <Due due={c.due} />
                      </span>
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}
          {s.agents.length > 0 && (
            <section className="sl-sec">
              <h4>
                Agent does it <span className="sl-n">{s.agents.length}</span>
              </h4>
              {s.agents.map(row)}
            </section>
          )}
          {s.inbox.length > 0 && (
            <section className="sl-sec">
              <h4>
                Inbox <span className="sl-n">{s.inbox.length}</span>
              </h4>
              {s.inbox.map(row)}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** The workflows, short: running and needs-you first, then by next run. A click opens the task. */
export function SideFlows({ tasks, now, selected, onOpen }: { tasks: Task[]; now: number; selected: string | null; onOpen: (t: Task) => void }) {
  const next = (t: Task) => (t.workflow?.jobs.length ? Math.min(...t.workflow.jobs.map((j: WorkflowJob) => j.nextRunAt)) : Infinity);
  const rank = (t: Task) => (t.busy ? 0 : needsYou(t) ? 1 : 2);
  const rows = [...tasks].sort((a, b) => rank(a) - rank(b) || next(a) - next(b));
  if (!rows.length) return <p className="sl-empty">No workflows. Ask a task to do something again and again.</p>;
  return (
    <div className="sl">
      {rows.map((t) => {
        const jobs = t.workflow?.jobs ?? [];
        const n = next(t);
        return (
          <div key={t.id} className={`sl-row ${selected === t.id ? "sel" : ""}`}>
            <button type="button" className="sl-text sl-flow" onClick={() => onOpen(t)} data-tip="Open it">
              <TaskMark busy={t.busy} pending={t.pending} status={t.status} view={viewOf(t, now)} />
              <span className="sl-body">
                <span className="sl-title">{t.title}</span>
                <span className="sl-meta">
                  {t.busy ? <span className="tp-pill live">Running</span> : needsYou(t) ? <span className="tp-pill">Needs you</span> : jobs.some((j) => j.paused) ? <span className="tp-pill bad">Paused</span> : null}
                  {jobs.length > 0 && <span className="sl-from">{jobs.map(jobName).join(" · ")}</span>}
                </span>
                {Number.isFinite(n) && <span className="sl-when">next run {whenText(n, now)}</span>}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
