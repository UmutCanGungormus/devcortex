'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SOURCES, MODES, normalizeItem, writeSource, readSource, readIntegrations, sourceFile
} = require('../bin/lib/integrations.cjs');
const { collectState } = require('../bin/lib/dashboard-collector.cjs');

function tmpDevcortex() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcx-intg-'));
  const dir = path.join(root, '.devcortex');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('SOURCES and MODES are the documented sets', () => {
  assert.deepStrictEqual(SOURCES, ['jira', 'figma']);
  assert.deepStrictEqual(MODES, ['off', 'show', 'suggest', 'auto']);
});

test('normalizeItem maps a Jira issue and clips long titles', () => {
  const it = normalizeItem('jira', { key: 'DCV-1', summary: 'x'.repeat(500), status: 'In Progress', statusCategory: 'Indeterminate', url: 'u' });
  assert.strictEqual(it.key, 'DCV-1');
  assert.strictEqual(it.title.length, 300);
  assert.strictEqual(it.statusCategory, 'indeterminate'); // lowercased
});

test('normalizeItem drops items without a stable id/key', () => {
  assert.strictEqual(normalizeItem('jira', { summary: 'no key' }), null);
  assert.strictEqual(normalizeItem('figma', { name: 'no id' }), null);
  assert.strictEqual(normalizeItem('jira', null), null);
});

test('normalizeItem maps a Figma frame via name/node_id', () => {
  const it = normalizeItem('figma', { node_id: '12:3', name: 'Login screen', author: 'umut' });
  assert.strictEqual(it.key, '12:3');
  assert.strictEqual(it.title, 'Login screen');
  assert.strictEqual(it.assignee, 'umut');
});

test('writeSource normalizes, drops bad items, caps at 200, and round-trips', () => {
  const dir = tmpDevcortex();
  const many = Array.from({ length: 250 }, (_, i) => ({ key: `K-${i}`, summary: `t${i}` }));
  many.push({ summary: 'dropped — no key' });
  const rec = writeSource(dir, 'jira', { items: many, query: 'jql', mode: 'suggest' });
  assert.strictEqual(rec.count, 200);
  assert.strictEqual(rec.mode, 'suggest');
  assert.strictEqual(rec.query, 'jql');
  const back = readSource(dir, 'jira');
  assert.strictEqual(back.items.length, 200);
  assert.strictEqual(back.items[0].key, 'K-0');
});

test('writeSource rejects an unknown source', () => {
  const dir = tmpDevcortex();
  assert.throws(() => writeSource(dir, 'trello', { items: [] }), /unknown source/);
});

test('readIntegrations always returns an entry per source; anyConfigured reflects sync state', () => {
  const dir = tmpDevcortex();
  let snap = readIntegrations(dir);
  assert.strictEqual(snap.sources.length, 2);
  assert.strictEqual(snap.anyConfigured, false);

  writeSource(dir, 'figma', { items: [{ id: '1:1', name: 'Frame' }], mode: 'show' });
  snap = readIntegrations(dir);
  assert.strictEqual(snap.anyConfigured, true);
  const figma = snap.sources.find(s => s.source === 'figma');
  assert.strictEqual(figma.count, 1);
  assert.strictEqual(figma.mode, 'show');
});

test('collectState surfaces integrations in the dashboard snapshot', () => {
  const dir = tmpDevcortex();
  writeSource(dir, 'jira', { items: [{ key: 'DCV-9', summary: 'Bug' }], mode: 'auto' });
  const state = collectState(dir);
  assert.ok(state.integrations);
  const jira = state.integrations.sources.find(s => s.source === 'jira');
  assert.strictEqual(jira.count, 1);
  assert.strictEqual(jira.mode, 'auto');
  assert.strictEqual(jira.items[0].key, 'DCV-9');
});

test('readIntegrations tolerates a corrupt snapshot file', () => {
  const dir = tmpDevcortex();
  fs.mkdirSync(path.dirname(sourceFile(dir, 'jira')), { recursive: true });
  fs.writeFileSync(sourceFile(dir, 'jira'), '{ not json');
  const snap = readIntegrations(dir);
  const jira = snap.sources.find(s => s.source === 'jira');
  assert.strictEqual(jira.count, 0); // unreadable → treated as never-synced
});
