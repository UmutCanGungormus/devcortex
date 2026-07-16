'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Isolate the (global) ledger into a temp dir for the whole file. node --test
// runs each test file in its own process, so this env write does not leak.
const LEDGER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-ledger-'));
process.env.DEVCORTEX_LEDGER_DIR = LEDGER_DIR;

const { openLedger } = require('../bin/lib/ledger.cjs');
const { mineSkillsFromExperience, classifyStatus } = require('../bin/lib/skill-generator.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function seedProject(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-mine-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = name || 'mine-test'; s.project.initialized = true;
  writeState(devcortexDir, s);
  return { root, devcortexDir };
}

function recordN(l, projectPath, n, fields) {
  for (let i = 0; i < n; i++) l.record({ projectPath, ...fields });
}

test('classifyStatus maps free-form statuses', () => {
  assert.strictEqual(classifyStatus('ok'), 'ok');
  assert.strictEqual(classifyStatus('verified'), 'ok');
  assert.strictEqual(classifyStatus('FAILED'), 'fail');
  assert.strictEqual(classifyStatus('in-progress'), 'unknown');
});

test('mining surfaces recurring successful workflows and excludes rare ones', () => {
  const { root, devcortexDir } = seedProject();
  const l = openLedger();
  recordN(l, root, 4, { task: 1, step: 'run migrations', action: 'php artisan migrate', status: 'ok', files: ['database/migrations/x.php'] });
  l.record({ projectPath: root, step: 'one-off chore', action: 'thing', status: 'ok' });
  l.close();

  const res = mineSkillsFromExperience(devcortexDir, { projectPath: root });
  const titles = res.candidates.map(c => c.title);
  assert.ok(titles.includes('run migrations'), 'recurring step mined');
  assert.ok(!titles.includes('one-off chore'), 'rare step excluded');
  const mig = res.candidates.find(c => c.title === 'run migrations');
  assert.strictEqual(mig.occurrences, 4);
  assert.strictEqual(mig.successRate, 100);
  assert.ok(mig.steps.includes('php artisan migrate'));
});

test('mining excludes failure-dominated workflows', () => {
  const { root, devcortexDir } = seedProject('fail-proj');
  const l = openLedger();
  // 4 occurrences but mostly failing -> below 60% success threshold
  recordN(l, root, 1, { step: 'flaky deploy', action: 'deploy', status: 'ok' });
  recordN(l, root, 3, { step: 'flaky deploy', action: 'deploy', status: 'failed' });
  l.close();
  const res = mineSkillsFromExperience(devcortexDir, { projectPath: root });
  assert.ok(!res.candidates.some(c => c.title === 'flaky deploy'), 'low-success workflow excluded');
});

test('skills mine (suggestion mode) writes a review doc, not commands', () => {
  const { root, devcortexDir } = seedProject('suggest-proj');
  const l = openLedger();
  recordN(l, root, 3, { step: 'seed database', action: 'php artisan db:seed', status: 'ok' });
  l.close();

  const env = { ...process.env, DEVCORTEX_LEDGER_DIR: LEDGER_DIR };
  execFileSync('node', [CLI, 'skills', 'mine'], { cwd: root, encoding: 'utf8', env });

  const docPath = path.join(devcortexDir, 'skill-candidates.md');
  assert.ok(fs.existsSync(docPath), 'candidates doc written');
  assert.match(fs.readFileSync(docPath, 'utf8'), /seed database/);
  assert.ok(!fs.existsSync(path.join(root, '.claude', 'commands', 'learned')), 'no commands written in suggestion mode');
});

test('skills mine --write promotes candidates to learned commands', () => {
  const { root } = seedProject('write-proj');
  const l = openLedger();
  recordN(l, root, 3, { step: 'build assets', action: 'npm run build', status: 'ok' });
  l.close();

  const env = { ...process.env, DEVCORTEX_LEDGER_DIR: LEDGER_DIR };
  execFileSync('node', [CLI, 'skills', 'mine', '--write'], { cwd: root, encoding: 'utf8', env });

  const learnedDir = path.join(root, '.claude', 'commands', 'learned');
  assert.ok(fs.existsSync(learnedDir), 'learned commands dir created');
  const files = fs.readdirSync(learnedDir);
  assert.ok(files.some(f => f === 'build-assets.md'), 'slugified command file written');
  assert.match(fs.readFileSync(path.join(learnedDir, 'build-assets.md'), 'utf8'), /npm run build/);
});
