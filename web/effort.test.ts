import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EFFORTS, isEffort, stepEffort, EFFORT_LABEL } from './effort.ts';

test('effort levels match Claude Code and each has a word', () => {
  assert.deepEqual([...EFFORTS], ['low', 'medium', 'high', 'xhigh', 'max']);
  for (const e of EFFORTS) assert.ok(EFFORT_LABEL[e]);
  assert.equal(EFFORT_LABEL.auto, 'Auto');
});

test('isEffort takes only the levels', () => {
  assert.equal(isEffort('high'), true);
  assert.equal(isEffort('auto'), false);
  assert.equal(isEffort('HIGH'), false);
  assert.equal(isEffort(3), false);
});

test('stepEffort moves one level and stops at the ends; Auto counts as medium', () => {
  assert.equal(stepEffort(undefined, 1), 'high');
  assert.equal(stepEffort(undefined, -1), 'low');
  assert.equal(stepEffort('max', 1), 'max');
  assert.equal(stepEffort('low', -1), 'low');
});
