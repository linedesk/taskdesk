// Project instructions and sibling context use the chat owner’s current sidebar membership.
import type { Sidebar } from '../web/api.ts';
import type { ChatEvent, Task } from './store.ts';

export function projectInstructions(
  task: ProjectChat,
  sidebar: Sidebar,
): string {
  const project = chatProject(sidebar, task);
  return project?.instructions ? `\n\n## Project instructions\n${project.instructions}\n` : '';
}

type ProjectChat = Pick<Task, 'id' | 'owner' | 'incognito' | 'channel'>;

export function chatProject(sidebar: Sidebar, task: ProjectChat) {
  if (task.incognito || task.channel) return undefined;
  return sidebar.projects.find((p) => p.id === sidebar.taskProjects[task.id]);
}

/** Membership is the person's current sidebar assignment, including migrated folders and later moves. */
export function projectChats<T extends ProjectChat>(sidebar: Sidebar, id: string, owner: string | null, tasks: T[]): T[] {
  if (!sidebar.projects.some((p) => p.id === id)) return [];
  return tasks.filter((t) => (t.owner ?? null) === owner && !t.incognito && !t.channel && sidebar.taskProjects[t.id] === id);
}

export function projectSiblings<T extends ProjectChat>(sidebar: Sidebar, source: ProjectChat, tasks: T[]): T[] {
  const project = chatProject(sidebar, source);
  return project ? projectChats(sidebar, project.id, source.owner ?? null, tasks).filter((t) => t.id !== source.id) : [];
}

export const PROJECT_LIST_LIMIT = 50;
export function projectChatList(chats: Pick<Task, 'id' | 'title' | 'status' | 'brief' | 'now'>[]): string {
  const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 120);
  const lines = chats.slice(0, PROJECT_LIST_LIMIT).map((t) => {
    const detail = t.now?.text || t.brief || '';
    return [t.id, t.status, oneLine(t.title), oneLine(detail)].filter(Boolean).join(' · ');
  });
  if (chats.length > PROJECT_LIST_LIMIT) lines.push(`(${chats.length - PROJECT_LIST_LIMIT} more project chats)`);
  return lines.join('\n');
}

export function projectChatText(task: Pick<Task, 'title' | 'brief'>, events: ChatEvent[], query = ''): string {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let chars = 0;
  for (let i = events.length - 1; i >= 0 && chars < 10_000; i--) {
    const e = events[i];
    if (e.hidden) continue;
    const message = e.kind === 'user' && e.by === 'person' ? e.text
      : e.kind === 'assistant' ? e.text : e.kind === 'done' ? e.summary : '';
    if (!message || !words.every((word) => message.toLowerCase().includes(word))) continue;
    const who = e.kind === 'user' ? 'Person' : e.kind === 'done' ? 'Summary' : 'Agent';
    const line = `${who}: ${message.slice(0, 2200)}`.slice(0, 10_000 - chars);
    chars += line.length + 2;
    lines.push(line);
  }
  const brief = !words.length && task.brief ? `\nSummary: ${task.brief.slice(0, 800)}` : '';
  return `${task.title.slice(0, 120)}${brief}\n\n${lines.reverse().join('\n\n') || 'No matching messages.'}`;
}
