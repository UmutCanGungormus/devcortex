'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { resolveAction, ACTION_ALLOWLIST } = require('../bin/lib/dashboard-server.cjs');
const { collectState, discoverProjects, collectAllProjects, isActiveSnapshot } = require('../bin/lib/dashboard-collector.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

function seedProject(root, name) {
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = name; s.project.initialized = true;
  writeState(devcortexDir, s);
  return root;
}

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─── action allowlist (security boundary) ──────────────────────

test('resolveAction rejects unknown actions', () => {
  assert.deepEqual(resolveAction({ action: 'rm-rf' }), { error: 'action not allowed: rm-rf' });
  assert.deepEqual(resolveAction({ action: 'execute' }), { error: 'action not allowed: execute' });
  assert.ok(resolveAction({}).error, 'missing action rejected');
});

test('resolveAction builds fixed argv for no-arg actions', () => {
  assert.deepEqual(resolveAction({ action: 'progress' }), { argv: ['progress'] });
  assert.deepEqual(resolveAction({ action: 'auto-stop' }), { argv: ['auto', '--stop'] });
  assert.deepEqual(resolveAction({ action: 'recover-dismiss' }), { argv: ['recover', '--dismiss'] });
});

test('resolveAction requires positive-integer phase and ignores injection attempts', () => {
  assert.ok(resolveAction({ action: 'review' }).error, 'missing phase rejected');
  assert.ok(resolveAction({ action: 'review', phase: 0 }).error, 'zero phase rejected');
  assert.ok(resolveAction({ action: 'review', phase: -3 }).error, 'negative phase rejected');
  assert.ok(resolveAction({ action: 'review', phase: '2; rm -rf /' }).error, 'string phase rejected');
  assert.ok(resolveAction({ action: 'review', phase: 2.5 }).error, 'float phase rejected');
  assert.deepEqual(resolveAction({ action: 'review', phase: 2 }), { argv: ['review', '--phase', '2'] });
});

test('resolveAction per-plan actions require integer plan + phase', () => {
  assert.ok(resolveAction({ action: 'spot-check', phase: 2 }).error, 'missing plan rejected');
  assert.ok(resolveAction({ action: 'plan-exec', plan: 0, phase: 2 }).error, 'zero plan rejected');
  assert.deepEqual(
    resolveAction({ action: 'spot-check', plan: 1, phase: 2 }),
    { argv: ['execute', '--spot-check', '1', '--phase', '2'] }
  );
  assert.deepEqual(
    resolveAction({ action: 'plan-exec', plan: 3, phase: 2 }),
    { argv: ['execute', '--plan', '3', '--phase', '2'] }
  );
});

test('resolveAction wave-join requires integer phase AND wave', () => {
  assert.ok(resolveAction({ action: 'wave-join', phase: 2 }).error, 'missing wave rejected');
  assert.deepEqual(
    resolveAction({ action: 'wave-join', phase: 2, wave: 1 }),
    { argv: ['execute', '--wave-join', '1', '--phase', '2'] }
  );
});

test('every allowlisted builder returns a string argv (no interpolated objects)', () => {
  for (const key of Object.keys(ACTION_ALLOWLIST)) {
    const argv = ACTION_ALLOWLIST[key]({ phase: 1, wave: 1, text: 'do something useful' });
    assert.ok(Array.isArray(argv) && argv.every(a => typeof a === 'string'), `${key} -> string[]`);
  }
});

test('resolveAction validates and sanitizes composer text', () => {
  assert.ok(resolveAction({ action: 'quick' }).error, 'missing text rejected');
  assert.ok(resolveAction({ action: 'quick', text: 'ab' }).error, 'too-short text rejected');
  assert.ok(resolveAction({ action: 'quick', text: 'x'.repeat(600) }).error, 'too-long text rejected');
  const ok = resolveAction({ action: 'new-task', text: '  add  rate   limiting  ' });
  assert.deepEqual(ok.argv, ['new-task', 'add rate limiting'], 'whitespace collapsed');
});

// ─── collector extensions (T2 data) ────────────────────────────

// ─── global multi-project discovery (tabbed dashboard) ─────────

test('discoverProjects finds projects under a configured root and dedupes', () => {
  const rootDir = tmp('bd-disco-');
  seedProject(path.join(rootDir, 'alpha'), 'Alpha');
  seedProject(path.join(rootDir, 'beta'), 'Beta');
  fs.mkdirSync(path.join(rootDir, 'not-a-project'), { recursive: true }); // no .devcortex

  const prev = process.env.DEVCORTEX_DASHBOARD_ROOTS;
  process.env.DEVCORTEX_DASHBOARD_ROOTS = rootDir;
  try {
    const found = discoverProjects();
    const names = found.map(p => path.basename(p)).sort();
    assert.ok(names.includes('alpha'), 'alpha discovered');
    assert.ok(names.includes('beta'), 'beta discovered');
    assert.ok(!names.includes('not-a-project'), 'non-project excluded');
    // No duplicates
    assert.equal(new Set(found.map(p => p.toLowerCase())).size, found.length);
  } finally {
    if (prev === undefined) delete process.env.DEVCORTEX_DASHBOARD_ROOTS;
    else process.env.DEVCORTEX_DASHBOARD_ROOTS = prev;
  }
});

test('collectAllProjects returns tab summaries + per-project snapshots', () => {
  const rootDir = tmp('bd-multi-');
  seedProject(path.join(rootDir, 'one'), 'One');
  seedProject(path.join(rootDir, 'two'), 'Two');

  const prev = process.env.DEVCORTEX_DASHBOARD_ROOTS;
  process.env.DEVCORTEX_DASHBOARD_ROOTS = rootDir;
  try {
    const m = collectAllProjects();
    const names = m.projects.map(p => p.name).sort();
    assert.ok(names.includes('One') && names.includes('Two'));
    for (const p of m.projects) {
      assert.equal(typeof p.path, 'string');
      assert.ok(m.snapshots[p.path], 'each project has a snapshot');
      assert.equal(typeof p.active, 'boolean');
    }
  } finally {
    if (prev === undefined) delete process.env.DEVCORTEX_DASHBOARD_ROOTS;
    else process.env.DEVCORTEX_DASHBOARD_ROOTS = prev;
  }
});

test('collectState exposes T2 panels and never throws on a minimal project', () => {
  const root = tmp('bd-dash-');
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'dash-test'; s.project.initialized = true;
  writeState(devcortexDir, s);

  const snap = collectState(devcortexDir);
  assert.ok(snap.waves && Array.isArray(snap.waves.waves), 'waves present');
  assert.ok(Array.isArray(snap.worktrees), 'worktrees present');
  assert.ok(snap.tasks && Array.isArray(snap.tasks.active), 'tasks present');
  assert.ok(Array.isArray(snap.ledger), 'ledger present');
  assert.ok(Array.isArray(snap.costBreakdown), 'costBreakdown present');
});

// ─── isActiveSnapshot: live-dot signal (incl. standalone tasks) ─

test('isActiveSnapshot lights for a running phase / auto / lock', () => {
  assert.equal(isActiveSnapshot({ phases: { status: 'executing' } }), true);
  assert.equal(isActiveSnapshot({ auto: { active: true } }), true);
  assert.equal(isActiveSnapshot({ lock: { active: true, stale: false } }), true);
  assert.equal(isActiveSnapshot({ lock: { active: true, stale: true } }), false, 'stale lock is not active');
});

test('isActiveSnapshot lights for an active standalone task (task.status, not phase.status)', () => {
  // A new-task pipeline drives task.status while phases.status stays "planned".
  const snap = { phases: { status: 'planned' }, tasks: { active: [{ status: 'reviewing' }] } };
  assert.equal(isActiveSnapshot(snap), true);
});

test('isActiveSnapshot stays idle when nothing is running', () => {
  assert.equal(isActiveSnapshot({ phases: { status: 'planned' }, tasks: { active: [{ status: 'completed' }] } }), false);
  assert.equal(isActiveSnapshot({ tasks: { active: [] } }), false);
  assert.equal(isActiveSnapshot({}), false);
});
