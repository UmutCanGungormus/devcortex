'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { checkFilesCommitted, spotCheckPlan } = require('../bin/lib/commands/execute.cjs');

function gitRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-gt-'));
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: ['pipe', 'pipe', 'pipe'] });
  g('init', '-q');
  g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  return { root, g };
}

test('checkFilesCommitted distinguishes committed from uncommitted files', () => {
  const { root, g } = gitRepo();
  fs.writeFileSync(path.join(root, 'committed.js'), 'export const a = 1;\n');
  g('add', 'committed.js'); g('commit', '-q', '-m', 'add committed.js');
  fs.writeFileSync(path.join(root, 'uncommitted.js'), 'export const b = 2;\n'); // exists, never committed

  const res = checkFilesCommitted(root, ['committed.js', 'uncommitted.js']);
  const byFile = Object.fromEntries(res.map(r => [r.file, r.committed]));
  assert.equal(byFile['committed.js'], true);
  assert.equal(byFile['uncommitted.js'], false, 'uncommitted file is caught even though it exists');
});

test('checkFilesCommitted is a no-op (empty) outside a git repo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-nogit-'));
  fs.writeFileSync(path.join(dir, 'x.js'), '1');
  assert.deepEqual(checkFilesCommitted(dir, ['x.js']), []);
});

test('spotCheckPlan FAILS when a key file exists but is not committed', () => {
  // Lay out <root>/.devcortex/phases/01-x so projectRoot resolves to <root>.
  const { root, g } = gitRepo();
  const phaseDir = path.join(root, '.devcortex', 'phases', '01-x');
  fs.mkdirSync(phaseDir, { recursive: true });

  // src/feature.js exists but is NOT committed → the agent's "done" is unbacked.
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'feature.js'), 'export const f = () => 42;\n');

  const summaryPath = path.join(phaseDir, 'SUMMARY-01.md');
  fs.writeFileSync(summaryPath, [
    '# Summary', '', 'Self-Check: PASSED', '', '## Key Files', '', '- `src/feature.js`', ''
  ].join('\n'));

  const res = spotCheckPlan(phaseDir, 1, summaryPath, 0);
  const committedCheck = res.checks.find(c => c.check === 'key-file-committed' && c.file === 'src/feature.js');
  assert.ok(committedCheck, 'a key-file-committed check is produced');
  assert.equal(committedCheck.passed, false, 'uncommitted key file fails the check');
  assert.equal(res.passed, false, 'spot-check overall FAILS — no longer fooled by markdown alone');

  // After committing, it passes.
  g('add', 'src/feature.js'); g('commit', '-q', '-m', 'add feature');
  const res2 = spotCheckPlan(phaseDir, 1, summaryPath, 0);
  assert.equal(res2.checks.find(c => c.check === 'key-file-committed').passed, true);
  assert.equal(res2.passed, true);
});
