'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const session = require('../bin/lib/commands/session.cjs');
const { createDefaultState, writeState, readState } = require('../bin/lib/state.cjs');
const lock = require('../bin/lib/lock.cjs');
const cp = require('../bin/lib/checkpoint.cjs');

function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-session-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'sess-test'; s.project.initialized = true;
  writeState(devcortexDir, s);
  return devcortexDir;
}

test('session --close clears lock, auto, checkpoint and demotes a running phase', async () => {
  const dir = seed();
  const s = readState(dir);
  s.phase = { current: 2, total: 4, status: 'executing', phases: [
    { number: 1, name: 'A', status: 'complete' },
    { number: 2, name: 'B', status: 'executing' }
  ] };
  s.auto = { active: true };
  writeState(dir, s);
  lock.acquireLock(dir, { agent: 'executor' });
  cp.writeRequest(dir, { id: 'X', question: 'q?', options: [], created_at: new Date().toISOString() });

  const res = await session.run(['--close'], { devcortexDir: dir });

  assert.equal(res.action, 'session-closed');
  assert.equal(res.cleared.lock, true);
  assert.equal(res.cleared.auto, true);
  assert.equal(res.cleared.checkpoint, true);
  assert.equal(lock.isLocked(dir), false, 'lock cleared');
  const after = readState(dir);
  assert.equal(after.auto.active, false, 'auto stopped');
  assert.equal(after.phase.status, 'planned', 'phase demoted');
  assert.equal(after.phase.phases.find(p => p.number === 2).status, 'planned', 'roadmap entry demoted');
  assert.equal(cp.readRequest(dir), null, 'checkpoint cleared');
});

test('session --close is a no-op-safe idle close (nothing running)', async () => {
  const dir = seed(); // default state: no lock, auto inactive, phase pending/none
  const res = await session.run(['--close'], { devcortexDir: dir });
  assert.equal(res.action, 'session-closed');
  assert.equal(res.cleared.lock, false);
  assert.equal(res.cleared.checkpoint, false);
});

test('session with no flag returns a usage error', async () => {
  const dir = seed();
  const res = await session.run([], { devcortexDir: dir });
  assert.equal(res.action, 'error');
});
