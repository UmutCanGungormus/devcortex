'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

function freshLedgerDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dc-lsrch-')); }
function seedProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-lsrch-proj-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'lsrch'; s.project.initialized = true;
  writeState(devcortexDir, s);
  return root;
}

// Load ledger fresh with a given backend + dir. Because require caches, we clear
// the cache so the module re-reads env-driven backend selection cleanly.
function loadLedger(dir, backend) {
  process.env.DEVCORTEX_LEDGER_DIR = dir;
  if (backend) process.env.DEVCORTEX_LEDGER_BACKEND = backend;
  else delete process.env.DEVCORTEX_LEDGER_BACKEND;
  delete require.cache[require.resolve('../bin/lib/ledger.cjs')];
  return require('../bin/lib/ledger.cjs');
}

function seedRows(l, p) {
  l.record({ projectPath: p, task: 1, step: 'wire session memory', action: 'edit plan.cjs', status: 'ok', summary: 'injected buildMemoryContext into planner' });
  l.record({ projectPath: p, task: 1, step: 'add ledger search', action: 'edit ledger.cjs', status: 'ok', summary: 'FTS5 virtual table over activity' });
  l.record({ projectPath: p, task: 2, step: 'unrelated chore', action: 'noop', status: 'ok', summary: 'nothing relevant here' });
}

test('sqlite: search finds matches, scopes to project, excludes non-matches', () => {
  const { openLedger } = loadLedger(freshLedgerDir());
  const p = seedProject();
  const l = openLedger();
  assert.strictEqual(l.backend, 'sqlite');
  seedRows(l, p);
  const hits = l.search('memory', { projectPath: p });
  assert.deepStrictEqual(hits.map(r => r.step), ['wire session memory']);
  const none = l.search('memory', { projectPath: seedProject() });
  assert.strictEqual(none.length, 0, 'other project not matched');
  l.close();
});

test('sqlite: FTS prefix matching + multi-term AND', () => {
  const { openLedger } = loadLedger(freshLedgerDir());
  const p = seedProject();
  const l = openLedger();
  seedRows(l, p);
  // prefix: "activ" should match "activity"
  assert.ok(l.search('activ', { projectPath: p }).some(r => r.step === 'add ledger search'));
  // multi-term AND: both must appear somewhere in the row's indexed text
  assert.ok(l.search('fts5 activity', { projectPath: p }).some(r => r.step === 'add ledger search'));
  assert.strictEqual(l.search('fts5 planner', { projectPath: p }).length, 0, 'AND excludes rows missing a term');
  l.close();
});

test('sqlite: LIKE fallback (fts:false) still searches', () => {
  const { openLedger } = loadLedger(freshLedgerDir());
  const p = seedProject();
  const l = openLedger();
  seedRows(l, p);
  const hits = l.search('memory', { projectPath: p, fts: false });
  assert.deepStrictEqual(hits.map(r => r.step), ['wire session memory']);
  l.close();
});

test('sqlite: reopening the ledger is idempotent and keeps FTS in sync', () => {
  const dir = freshLedgerDir();
  let { openLedger } = loadLedger(dir);
  const p = seedProject();
  let l = openLedger();
  seedRows(l, p);
  l.close();
  // reopen (fresh module load) — _setupFts must not throw and index stays queryable
  ({ openLedger } = loadLedger(dir));
  l = openLedger();
  assert.strictEqual(l.hasFts, true);
  assert.ok(l.search('memory', { projectPath: p }).length >= 1);
  l.close();
});

test('jsonl backend: search works via substring scan', () => {
  const { openLedger } = loadLedger(freshLedgerDir(), 'jsonl');
  const p = seedProject();
  const l = openLedger();
  assert.strictEqual(l.backend, 'jsonl');
  seedRows(l, p);
  const hits = l.search('memory', { projectPath: p });
  assert.deepStrictEqual(hits.map(r => r.step), ['wire session memory']);
  assert.strictEqual(l.search('fts5 planner', { projectPath: p }).length, 0);
  l.close();
  delete process.env.DEVCORTEX_LEDGER_BACKEND;
});

test('recall CLI returns a digest of matching prior work (json)', () => {
  const dir = freshLedgerDir();
  const { openLedger } = loadLedger(dir);
  const p = seedProject();
  const l = openLedger();
  seedRows(l, p);
  l.close();

  const env = { ...process.env, DEVCORTEX_LEDGER_DIR: dir };
  delete env.DEVCORTEX_LEDGER_BACKEND;
  const out = execFileSync('node', [CLI, 'recall', 'memory', '--json'], { cwd: p, encoding: 'utf8', env });
  const parsed = JSON.parse(out);
  assert.strictEqual(parsed.action, 'recall');
  assert.strictEqual(parsed.matches, 1);
  assert.match(parsed.digest, /Recall: "memory"/);
  assert.match(parsed.digest, /wire session memory/);
});
