import { test } from 'node:test';
import assert from 'node:assert/strict';
import { savedProvider, saveProvider } from './setupprovider.ts';

test('the picked provider is still picked after the tour starts again', () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(savedProvider(store), 'digitalocean');
  saveProvider('hetzner', store);
  assert.equal(savedProvider(store), 'hetzner');
});

test('blocked storage falls back to the first provider', () => {
  const blocked = () => { throw new Error('blocked'); };
  const store = { getItem: blocked, setItem: blocked };
  saveProvider('hetzner', store);
  assert.equal(savedProvider(store), 'digitalocean');
});
