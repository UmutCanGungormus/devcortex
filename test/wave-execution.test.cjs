'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const manifest = require('../bin/lib/phase-manifest.cjs');
const { parseWaves, getNextWave, readWaveStatus, writeWaveStatus, buildParallelWaveContract } = require('../bin/lib/wave-planner.cjs');
const { handleWaveJoin, handleParallelWave } = require('../bin/lib/commands/execute.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function plan(num, wave) {
  return `---\nphase: 1\nplan: ${num}\nwave: ${wave}\n---\n<task>\n<name>t1</name>\n</task>\n`;
}

function summary(selfCheck) {
  return `# Summary\n\nSelf-Check: ${selfCheck ? 'PASSED' : 'failed'}\n`;
}

function seedPhase(plans /* [{num,wave,summary?:bool}] */) {
  const dir = tmp('bd-wave-');
  for (const p of plans) {
    fs.writeFileSync(path.join(dir, `PLAN-${String(p.num).padStart(2, '0')}.md`), plan(p.num, p.wave));
    if (p.summary !== undefined) {
      fs.writeFileSync(path.join(dir, `SUMMARY-${String(p.num).padStart(2, '0')}.md`), summary(p.summary));
    }
  }
  return dir;
}

// ─── phase-manifest (B3) ───────────────────────────────────────

test('manifest caches plan list and rebuilds on signature change', () => {
  const dir = seedPhase([{ num: 1, wave: 1 }, { num: 2, wave: 1 }]);
  const m1 = manifest.loadManifest(dir);
  assert.equal(m1.plans.length, 2);
  assert.ok(fs.existsSync(path.join(dir, manifest.MANIFEST_FILE)), 'manifest file written');

  const sig1 = m1.signature;
  // Cache hit: signature unchanged -> same signature returned
  const m2 = manifest.loadManifest(dir);
  assert.equal(m2.signature, sig1);

  // Add a plan -> signature changes -> rebuild picks it up
  fs.writeFileSync(path.join(dir, 'PLAN-03.md'), plan(3, 2));
  const m3 = manifest.loadManifest(dir);
  assert.notEqual(m3.signature, sig1, 'signature changes when a plan is added');
  assert.equal(m3.plans.length, 3);
});

test('manifest tracks wave numbers and summaryComplete from self-check marker', () => {
  const dir = seedPhase([
    { num: 1, wave: 1, summary: true },
    { num: 2, wave: 1, summary: false },
    { num: 3, wave: 2 }
  ]);
  const m = manifest.loadManifest(dir);
  const byNum = Object.fromEntries(m.plans.map(p => [p.num, p]));
  assert.equal(byNum[1].wave, 1);
  assert.equal(byNum[3].wave, 2);
  assert.equal(byNum[1].summaryComplete, true, 'PASSED self-check -> complete');
  assert.equal(byNum[2].summaryComplete, false, 'failed self-check -> not complete');
  assert.equal(byNum[2].hasSummary, true, 'summary exists even if not complete');
  assert.equal(byNum[3].hasSummary, false);
});

test('manifest never throws on a missing directory', () => {
  const m = manifest.loadManifest('/no/such/phase/dir');
  assert.deepEqual(m.plans, []);
});

// ─── wave-planner (B1) ─────────────────────────────────────────

test('parseWaves groups plans by wave via the manifest', () => {
  const dir = seedPhase([{ num: 1, wave: 1 }, { num: 2, wave: 1 }, { num: 3, wave: 2 }]);
  const { waves, planCount, waveCount } = parseWaves(dir);
  assert.equal(planCount, 3);
  assert.equal(waveCount, 2);
  assert.deepEqual(waves.get(1), ['PLAN-01.md', 'PLAN-02.md']);
  assert.deepEqual(waves.get(2), ['PLAN-03.md']);
});

test('getNextWave returns a parallel wave when >1 plan is unfinished', () => {
  const dir = seedPhase([{ num: 1, wave: 1 }, { num: 2, wave: 1 }, { num: 3, wave: 2 }]);
  const wi = getNextWave(dir);
  assert.equal(wi.currentWave, 1);
  assert.equal(wi.isParallel, true);
  assert.deepEqual(wi.plansToExecute.sort(), ['PLAN-01.md', 'PLAN-02.md']);
  assert.equal(wi.allComplete, false);
});

test('getNextWave advances to next wave once wave 1 summaries are complete', () => {
  const dir = seedPhase([
    { num: 1, wave: 1, summary: true },
    { num: 2, wave: 1, summary: true },
    { num: 3, wave: 2 }
  ]);
  const wi = getNextWave(dir);
  assert.equal(wi.currentWave, 2);
  assert.deepEqual(wi.plansToExecute, ['PLAN-03.md']);
  assert.equal(wi.isParallel, false);
});

test('wave-status sidecar takes precedence over summary scan', () => {
  // Both plans have PASSED summaries, but wave-status marks plan 2 failed.
  const dir = seedPhase([{ num: 1, wave: 1, summary: true }, { num: 2, wave: 1, summary: true }]);
  writeWaveStatus(dir, 1, { wave: 1, plans: { 'PLAN-01.md': { status: 'passed' }, 'PLAN-02.md': { status: 'failed' } } });
  const wi = getNextWave(dir);
  assert.equal(wi.currentWave, 1);
  assert.deepEqual(wi.plansToExecute, ['PLAN-02.md'], 'only the failed plan is re-queued');
  assert.equal(wi.isParallel, false);

  const rt = readWaveStatus(dir, 1);
  assert.equal(rt.plans['PLAN-02.md'].status, 'failed');
});

// ─── execute --wave-join (B2) ──────────────────────────────────

function seedProjectPhase(plans) {
  const root = tmp('bd-join-');
  const devcortexDir = path.join(root, '.devcortex');
  const phaseDir = path.join(devcortexDir, 'phases', '01-test');
  fs.mkdirSync(phaseDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'test'; s.project.initialized = true;
  writeState(devcortexDir, s);
  for (const p of plans) {
    fs.writeFileSync(path.join(phaseDir, `PLAN-${String(p.num).padStart(2, '0')}.md`), plan(p.num, p.wave));
    if (p.summary !== undefined) {
      fs.writeFileSync(path.join(phaseDir, `SUMMARY-${String(p.num).padStart(2, '0')}.md`), summary(p.summary));
    }
  }
  return { root, devcortexDir, phaseDir, state: s };
}

test('handleParallelWave fans out a prompt per plan with a join contract (shared tree)', () => {
  const { devcortexDir, phaseDir, state } = seedProjectPhase([
    { num: 1, wave: 1 },
    { num: 2, wave: 1 }
  ]);
  const plans = manifest.getPhasePlans(phaseDir);
  const waveInfo = getNextWave(phaseDir);
  assert.equal(waveInfo.isParallel, true);

  const res = handleParallelWave({
    waveInfo, plans, phaseDir, devcortexDir, phaseNumber: 1, state,
    noWaveIsolation: true // shared tree — no git needed
  });

  assert.equal(res.action, 'execute-parallel-wave');
  assert.equal(res.plans.length, 2);
  assert.equal(res.isolated, false);
  assert.match(res.join_command, /--wave-join 1 --phase 1/);
  for (const p of res.plans) {
    assert.ok(p.prompt.length > 20, 'each plan carries a full executor prompt');
    assert.equal(p.worktree_path, null, 'no worktree in shared-tree mode');
  }
});

test('handleWaveJoin records all-passed and reports review next', () => {
  const { devcortexDir, phaseDir, state } = seedProjectPhase([
    { num: 1, wave: 1, summary: true },
    { num: 2, wave: 1, summary: true }
  ]);
  const res = handleWaveJoin(phaseDir, 1, devcortexDir, 1, state);
  assert.equal(res.action, 'wave-joined');
  assert.equal(res.failed, 0);
  assert.equal(res.passed, 2);
  assert.match(res.nextAction, /review/);

  const ws = readWaveStatus(phaseDir, 1);
  assert.equal(ws.plans['PLAN-01.md'].status, 'passed');
  assert.equal(ws.plans['PLAN-02.md'].status, 'passed');
});

test('handleWaveJoin flags a plan whose summary lacks the self-check marker', () => {
  const { devcortexDir, phaseDir, state } = seedProjectPhase([
    { num: 1, wave: 1, summary: true },
    { num: 2, wave: 1, summary: false }
  ]);
  const res = handleWaveJoin(phaseDir, 1, devcortexDir, 1, state);
  assert.equal(res.action, 'wave-join-failed');
  assert.equal(res.passed, 1);
  assert.equal(res.failed, 1);

  const ws = readWaveStatus(phaseDir, 1);
  assert.equal(ws.plans['PLAN-01.md'].status, 'passed');
  assert.equal(ws.plans['PLAN-02.md'].status, 'failed');

  // After the join, getNextWave re-queues ONLY the failed plan (sequential).
  const wi = getNextWave(phaseDir);
  assert.deepEqual(wi.plansToExecute, ['PLAN-02.md']);
});

test('buildParallelWaveContract spells out spawn + join protocol', () => {
  const c = buildParallelWaveContract({
    wave: 1, totalWaves: 2, phaseNumber: 3,
    plans: [{ plan_num: 1, worktree_path: '/wt/1', branch: 'b1' }, { plan_num: 2, worktree_path: '/wt/2', branch: 'b2' }]
  });
  assert.match(c, /SINGLE message/);
  assert.match(c, /--wave-join 1 --phase 3/);
  assert.match(c, /own git worktree/);
});
