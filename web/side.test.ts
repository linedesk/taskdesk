import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampShare, openTodoCount, readSide, toggleSide } from './side.ts';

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

test('the width stays between 30 and 70 percent; junk is half', () => {
  assert.equal(clampShare(0.1), 0.3);
  assert.equal(clampShare(0.9), 0.7);
  assert.equal(clampShare(0.42), 0.42);
  assert.equal(clampShare(Number.NaN), 0.5);
  assert.equal(clampShare(0), 0.5);
});

test('the count: mine, the agent\'s and the inbox; not done, not someone else\'s', () => {
  const n = openTodoCount(
    [
      { status: 'todo', assignee: 'me' },
      { status: 'progress', assignee: 'agent' },
      { status: 'backlog', assignee: null },
      { status: 'done', assignee: 'me' },
      { status: 'canceled', assignee: null },
      { status: 'todo', assignee: 'janik' },
    ],
    'me',
  );
  assert.equal(n, 3);
});
