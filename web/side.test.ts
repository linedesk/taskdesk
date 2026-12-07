import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSide, readVariant, sideSections, toggleSide } from './side.ts';

test('the same key hides, another key switches', () => {
  assert.equal(toggleSide(null, 'todos'), 'todos');
  assert.equal(toggleSide('todos', 'todos'), null);
  assert.equal(toggleSide('todos', 'workflows'), 'workflows');
});

test('saved values read back, anything else is off', () => {
  assert.equal(readSide('todos'), 'todos');
  assert.equal(readSide('workflows'), 'workflows');
  assert.equal(readSide(null), null);
  assert.equal(readSide('board'), null);
});

test('the URL wins over the saved version; unknown falls back to tabs', () => {
  assert.equal(readVariant('?side=split', 'column'), 'split');
  assert.equal(readVariant('', 'column'), 'column');
  assert.equal(readVariant('?side=nope', null), 'tab');
});

test('sections: mine by due date, then agents, then inbox; done and others left out', () => {
  const base = { priority: 0, at: 1 };
  const s = sideSections(
    [
      { ...base, id: 'a', text: 'late', status: 'todo', assignee: 'me', due: '2026-12-09' },
      { ...base, id: 'b', text: 'soon', status: 'todo', assignee: 'me', due: '2026-12-08' },
      { ...base, id: 'c', text: 'nodate', status: 'progress', assignee: 'me' },
      { ...base, id: 'd', text: 'agent', status: 'progress', assignee: 'agent' },
      { ...base, id: 'e', text: 'inbox', status: 'backlog', assignee: null },
      { ...base, id: 'f', text: 'done', status: 'done', assignee: 'me' },
      { ...base, id: 'g', text: 'janik', status: 'todo', assignee: 'janik' },
    ],
    'me',
  );
  assert.deepEqual(s.mine.map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(s.agents.map((x) => x.id), ['d']);
  assert.deepEqual(s.inbox.map((x) => x.id), ['e']);
});
