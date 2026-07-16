'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  readMemory, recordDecision, recordEntity, recordPattern, buildMemoryContext
} = require('../bin/lib/session-memory.cjs');
const { memoryEnabled } = require('../bin/lib/memory-config.cjs');
const { SCHEMA, CATEGORIES } = require('../bin/lib/config.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function seedProject(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-mem-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'mem-test'; s.project.initialized = true;
  if (config) Object.assign(s, config);
  writeState(devcortexDir, s);
  return { root, devcortexDir };
}

test('record + read round-trips a decision', () => {
  const { devcortexDir } = seedProject();
  recordDecision(devcortexDir, { context: 'auth', decision: 'use JWT', rationale: 'stateless' });
  const mem = readMemory(devcortexDir);
  assert.strictEqual(mem.decisions.length, 1);
  assert.strictEqual(mem.decisions[0].decision, 'use JWT');
  assert.match(mem.decisions[0].id, /^DEC-\d+$/);
});

test('buildMemoryContext surfaces recorded decisions/entities/patterns', () => {
  const { devcortexDir } = seedProject();
  recordDecision(devcortexDir, { context: 'db', decision: 'use Postgres', rationale: 'JSONB' });
  recordEntity(devcortexDir, { name: 'OrderService', type: 'service', description: 'handles orders' });
  recordPattern(devcortexDir, { pattern: 'repositories return DTOs, not models' });
  const ctx = buildMemoryContext(devcortexDir);
  assert.match(ctx, /## Session Memory/);
  assert.match(ctx, /use Postgres/);
  assert.match(ctx, /OrderService/);
  assert.match(ctx, /repositories return DTOs/);
});

test('buildMemoryContext is empty when nothing recorded', () => {
  const { devcortexDir } = seedProject();
  assert.strictEqual(buildMemoryContext(devcortexDir), '');
});

test('recordEntity upserts on name+type instead of duplicating', () => {
  const { devcortexDir } = seedProject();
  recordEntity(devcortexDir, { name: 'Cache', type: 'service', description: 'v1' });
  recordEntity(devcortexDir, { name: 'Cache', type: 'service', description: 'v2' });
  const mem = readMemory(devcortexDir);
  assert.strictEqual(mem.entities.length, 1);
  assert.strictEqual(mem.entities[0].description, 'v2');
});

test('memoryEnabled defaults ON and only an explicit false disables it', () => {
  const a = seedProject();
  assert.strictEqual(memoryEnabled(a.devcortexDir), true);
  const b = seedProject({ memory: { enabled: false } });
  assert.strictEqual(memoryEnabled(b.devcortexDir), false);
  const c = seedProject({ memory: { enabled: true } });
  assert.strictEqual(memoryEnabled(c.devcortexDir), true);
});

test('config schema declares memory/skills/ledger flags with safe defaults', () => {
  assert.strictEqual(SCHEMA['memory.enabled'].default, true);
  assert.strictEqual(SCHEMA['skills.auto_mine'].default, false);
  assert.strictEqual(SCHEMA['ledger.fts'].default, true);
  for (const cat of ['Memory', 'Skills', 'Ledger']) {
    assert.ok(CATEGORIES.includes(cat), `${cat} missing from CATEGORIES`);
  }
});

test('memory CLI records a decision and show reflects it', () => {
  const { root, devcortexDir } = seedProject();
  execFileSync('node', [CLI, 'memory', 'record-decision',
    '--context', 'queue', '--decision', 'use Redis', '--rationale', 'speed'],
    { cwd: root, encoding: 'utf8' });
  const mem = readMemory(devcortexDir);
  assert.strictEqual(mem.decisions[0].decision, 'use Redis');

  const out = execFileSync('node', [CLI, 'memory', 'show'], { cwd: root, encoding: 'utf8' });
  assert.match(out, /use Redis/);
});

test('memory CLI record-decision fails without required args', () => {
  const { root } = seedProject();
  assert.throws(() => {
    execFileSync('node', [CLI, 'memory', 'record-decision', '--context', 'x'],
      { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  });
});
