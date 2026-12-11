// A partial last line in events/<id>.jsonl (a write that stopped mid-line: disk full, a kill, a restart) must not
// swallow the next event. The append starts on a line of its own; otherwise the loader reads the two as one
// unparseable line, drops both, and the event is in memory but gone after the next read of the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-partialline-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const store = await import('./store.ts');

const fileOf = (taskId: string) => path.join(data, 'events', `${taskId}.jsonl`);
const add = (taskId: string, text: string) => store.addEvent(taskId, { kind: 'assistant', text });

test('an event after a partial line survives the next read of the file', () => {
  const task = store.createTask({ prompt: 'partial line', cwd: dir, model: 'opus' });
  // What an earlier run left behind when its write stopped mid-line: this process has no memory of it.
  fs.writeFileSync(fileOf(task.id), '{"id":');

  add(task.id, 'after restart');
  assert.equal(store.getEvents(task.id).length, 1, 'in memory right after the append');

  store.sweepEvents(0); // reads the file again, as a restart does
  const events = store.getEvents(task.id);
  assert.equal(events.length, 1, 'the appended event is still there after the file is read again');
  assert.equal((events[0] as { text?: string }).text, 'after restart');
  assert.ok(fs.readFileSync(fileOf(task.id), 'utf8').startsWith('{"id":\n'), 'the record starts on a line of its own');
});

test('a file that already ends at a line break gets no extra blank line', () => {
  const task = store.createTask({ prompt: 'clean tail', cwd: dir, model: 'opus' });
  add(task.id, 'first');
  add(task.id, 'second');
  const lines = fs.readFileSync(fileOf(task.id), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line), 'every line is a record of its own');
});
