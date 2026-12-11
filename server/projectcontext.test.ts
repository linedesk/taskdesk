import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sidebarOf, updateProject } from '../web/sidesort.ts';
import { projectChatList, projectChatText, projectInstructions, projectSiblings } from './projectcontext.ts';

test('project settings survive a round trip and a chat uses its current project instructions', () => {
  const before = sidebarOf({ folders: ['Launch'], taskFolders: { task: 'Launch' } });
  const id = before.projects[0].id;
  const settings = sidebarOf(updateProject(before, id, ' ~/Source/launch ', ' Run the targeted tests. '));
  assert.deepEqual(settings.projects[0], { id, name: 'Launch', cwd: '~/Source/launch', instructions: 'Run the targeted tests.' });
  assert.deepEqual(settings.taskProjects, before.taskProjects);

  const task = { id: 'task', owner: 'alice' };
  assert.match(projectInstructions(task, settings), /Project instructions\nRun the targeted tests\./);
  assert.equal(projectInstructions({ ...task, incognito: true }, settings), '');
  assert.equal(projectInstructions(task, sidebarOf(null)), '');
});

test('sibling chats follow current membership and exclude other owners and private chat types', () => {
  const folders = ['Launch', 'Other'];
  const taskFolders = { source: 'Launch', sibling: 'Launch', foreign: 'Launch', secret: 'Launch', linked: 'Launch', unrelated: 'Other' };
  const sidebar = sidebarOf({ folders, taskFolders });
  const source = { id: 'source', owner: 'alice' };
  const sibling = { id: 'sibling', owner: 'alice', status: 'archived' as const, title: 'Release notes', brief: 'A release decision' };
  const tasks = [
    sibling,
    { ...sibling, id: 'foreign', owner: 'bob' },
    { ...sibling, id: 'secret', incognito: true },
    { ...sibling, id: 'linked', channel: 'whatsapp' as const },
    { ...sibling, id: 'unrelated' },
    { ...sibling, ...source },
  ];
  assert.deepEqual(projectSiblings(sidebar, source, tasks), [sibling]);
  assert.deepEqual(projectSiblings(sidebar, { ...source, incognito: true }, tasks), []);
  assert.match(projectChatList([sibling]), /archived · Release notes · A release decision/);
  assert.deepEqual(projectSiblings(sidebarOf({ folders, taskFolders: { ...taskFolders, source: 'Other' } }), source, tasks).map((t) => t.id), ['unrelated']);
});

test('project history puts the summary first and searches only visible conversation', () => {
  const task = { title: 'Release notes', brief: 'A short recap' };
  const events: Parameters<typeof projectChatText>[1] = [
    { id: '1', at: 1, kind: 'user', mode: 'wait', by: 'person', text: 'Release checklist approved' },
    { id: '2', at: 2, kind: 'user', mode: 'wait', by: 'system', text: 'Release checklist internal' },
    { id: '3', at: 3, kind: 'user', mode: 'wait', by: 'person', text: 'Release checklist hidden', hidden: 'rewound' },
    { id: '4', at: 4, kind: 'user', mode: 'wait', by: 'person', text: 'Other detail' },
  ];
  assert.match(projectChatText(task, events), /^Release notes\nSummary: A short recap\n\nPerson:/);
  assert.equal(projectChatText(task, events, 'CHECKLIST release'), 'Release notes\n\nPerson: Release checklist approved');
});

test('the agent tools and project page endpoint enforce membership', async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'td-project-context-'));
  process.env.TASKDESK_DATA = dir;
  process.env.TASKDESK_PRIVATE = '0';
  mkdirSync(join(dir, 'events'));
  const { createTask, updateTask } = await import('./store.ts');
  const { saveSettings } = await import('./settings.ts');
  const { LOCAL_CTX } = await import('./ctx.ts');
  const { taskdeskTools, callApi, agentCtx } = await import('./tools.ts');
  const source = createTask({ cwd: dir, model: 'opus', prompt: 'Source' });
  const sibling = createTask({ cwd: dir, model: 'opus', prompt: 'Ship the release checklist' });
  const outside = createTask({ cwd: dir, model: 'opus', prompt: 'A separate chat' });
  const secret = createTask({ cwd: dir, model: 'opus', prompt: 'Private plan', incognito: true });
  updateTask(sibling.id, { status: 'archived' });
  const sidebar = sidebarOf({ folders: ['Release', 'Other'], taskFolders: {
    [source.id]: 'Release', [sibling.id]: 'Release', [outside.id]: 'Other', [secret.id]: 'Release',
  } });
  saveSettings({ sidebar }, null);
  const tools = Object.fromEntries(taskdeskTools(source.id, () => ({ ask: null, done: null })).map((tool) => [tool.name, tool.handler]));
  const roster = JSON.stringify((await tools.project_chats({})).content);
  assert.ok(roster.includes(sibling.id));
  assert.ok(!roster.includes(outside.id) && !roster.includes(secret.id));
  assert.match(JSON.stringify((await tools.read_chat({ taskId: sibling.id, query: 'checklist' })).content), /Ship the release checklist/);
  for (const taskId of [source.id, secret.id, outside.id]) {
    assert.equal((await tools.read_chat({ taskId })).isError, true);
  }
  const url = `/api/tasks?project=${sidebar.projects[0].id}`;
  const page = await callApi(LOCAL_CTX, 'GET', url);
  assert.equal(page.status, 200);
  assert.deepEqual(new Set((page.body as { id: string }[]).map((t) => t.id)), new Set([source.id, sibling.id]));
  const agent = { ...agentCtx(source), via: source.id };
  assert.equal((await callApi(agent, 'GET', url)).status, 403);
  assert.equal((await callApi(agent, 'POST', '/api/settings', { sidebar })).status, 403);

  const filesURL = `/api/projects/${sidebar.projects[0].id}/files`;
  const uploaded = await callApi(LOCAL_CTX, 'POST', filesURL, { name: 'notes.md', text: 'Release owner is Alice.' });
  assert.equal(uploaded.status, 200);
  const [file] = uploaded.body as { id: string; name: string }[];
  assert.equal(file.name, 'notes.md');
  assert.match(JSON.stringify((await tools.read_project_file({ fileId: file.id })).content), /Release owner is Alice/);
  for (const chat of [outside, secret]) {
    const read = taskdeskTools(chat.id, () => ({ ask: null, done: null })).find((t) => t.name === 'read_project_file')!;
    assert.equal((await read.handler({ fileId: file.id })).isError, true);
  }
  assert.equal((await callApi(agent, 'GET', filesURL)).status, 403);
  assert.deepEqual((await callApi(LOCAL_CTX, 'POST', filesURL, { remove: file.id })).body, []);
  assert.equal((await tools.read_project_file({ fileId: file.id })).isError, true);
});
