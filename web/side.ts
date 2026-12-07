// To-dos and Workflows beside a task (docs/todos.md "Beside a task"): the person keeps a task's chat open and sees
// their open to-dos or their workflows on the right. ⇧J shows the to-dos there, ⇧V the workflows; the same key again
// hides them. The choice stays when another task opens and after a reload (this device, local storage `side`).
// Pure rules, tested in side.test.ts.

export type SideView = 'todos' | 'workflows';

/** How it shows, while Tim picks one of the three versions (`sideVariant` in local storage, or ?side= in the URL):
 *  tab: tabs in the details panel; column: a column of its own next to the chat; split: the whole page next to the chat. */
export type SideVariant = 'tab' | 'column' | 'split';
export const SIDE_VARIANTS: SideVariant[] = ['tab', 'column', 'split'];

/** What a key press does: the same view again hides it, another view switches to it. */
export function toggleSide(current: SideView | null, want: SideView): SideView | null {
  return current === want ? null : want;
}

export function readSide(v: string | null): SideView | null {
  return v === 'todos' || v === 'workflows' ? v : null;
}

export function readVariant(search: string, saved: string | null): SideVariant {
  const q = new URLSearchParams(search).get('side');
  const v = q ?? saved;
  return SIDE_VARIANTS.includes(v as SideVariant) ? (v as SideVariant) : 'tab';
}

/** The to-dos that show beside a task: the open ones, those I do first (by due date), then those an agent does, then
 *  the inbox (nobody yet). Done and "won't do" stay on the To-dos page. */
export type SideTodo = { id: string; text: string; status: string; assignee: string | null; due?: string; priority: number; order?: number; at: number };
export type SideSection = 'mine' | 'agents' | 'inbox';
export function sideSections<T extends SideTodo>(items: T[], me: string): Record<SideSection, T[]> {
  const out: Record<SideSection, T[]> = { mine: [], agents: [], inbox: [] };
  for (const i of items) {
    if (i.status === 'done' || i.status === 'canceled') continue;
    if (i.assignee === 'agent') out.agents.push(i);
    else if (!i.assignee) out.inbox.push(i);
    else if (i.assignee === me) out.mine.push(i);
  }
  const prio = (x: T) => (x.priority === 0 ? 5 : x.priority);
  const manual = (a: T, b: T) => prio(a) - prio(b) || (a.order ?? 0) - (b.order ?? 0) || b.at - a.at;
  out.mine.sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : manual(a, b)));
  out.agents.sort(manual);
  out.inbox.sort(manual);
  return out;
}
