'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { openLedger, resume, renderDigest } = require('../bin/lib/ledger.cjs');
const reg = require('../bin/lib/task-registry.cjs');
const wt = require('../bin/lib/worktree.cjs');
const { createDefaultState, writeState, readState } = require('../bin/lib/state.cjs');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedDevcortex(root) {
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'test'; s.project.initialized = true;
  writeState(devcortexDir, s);
  return devcortexDir;
}

function gitRepo() {
  const root = tmp('bd-wt-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t.co'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), '# x\n');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return root;
}

// --- ledger ----------------------------------------------------------------

for (const backend of ['sqlite', 'jsonl']) {
  test(`ledger [${backend}] records activity and builds a resume digest`, () => {
    const dir = tmp('bd-led-');
    const env = backend === 'jsonl' ? 'jsonl' : undefined;
    const prev = process.env.DEVCORTEX_LEDGER_BACKEND;
    if (env) process.env.DEVCORTEX_LEDGER_BACKEND = env; else delete process.env.DEVCORTEX_LEDGER_BACKEND;
    try {
      const l = openLedger({ dir });
      // sqlite may be unavailable on flagged Node — only assert when we got it.
      if (backend === 'sqlite' && l.backend !== 'sqlite') return;
      assert.strictEqual(l.backend, backend);

      const proj = '/tmp/proj-' + backend;
      l.record({ projectPath: proj, task: 1, agent: 'devcortex-researcher', step: 'research', files: ['a.js'], status: 'ok' });
      l.record({ projectPath: proj, task: 1, agent: 'devcortex-executor', step: 'execute', files: ['a.js', 'b.js'], status: 'failed', summary: 'tests red' });
      l.record({ projectPath: proj, task: 2, agent: 'cli', step: 'init', action: 'create' });
      l.recordArtifact({ projectPath: proj, task: 1, kind: 'plan', path: '/x/PLAN-1.md', digest: 'abc' });
      l.recordArtifact({ projectPath: proj, task: 1, kind: 'plan', path: '/x/PLAN-1.md', digest: 'def' }); // upsert, not dup

      const d = resume(l, proj, 1);
      assert.strictEqual(d.lastStep, 'execute');
      assert.deepStrictEqual(d.steps, ['research', 'execute']);
      assert.deepStrictEqual(d.filesTouched.sort(), ['a.js', 'b.js']);
      assert.strictEqual(d.failures.length, 1);
      assert.strictEqual(d.artifacts.length, 1, 'artifact upsert must not duplicate');
      assert.deepStrictEqual(l.activeTasks(proj).sort(), [1, 2]);
      assert.match(renderDigest(d), /Resume Digest/);
      l.close();
    } finally {
      if (prev) process.env.DEVCORTEX_LEDGER_BACKEND = prev; else delete process.env.DEVCORTEX_LEDGER_BACKEND;
    }
  });
}

// --- registry --------------------------------------------------------------

test('withRegistry mutates and persists state under the lock', () => {
  const devcortexDir = seedDevcortex(tmp('bd-reg-'));
  const num = reg.withRegistry(devcortexDir, (s) => {
    const n = (s.tasks.count || 0) + 1;
    s.tasks.count = n;
    s.tasks.active.push({ num: n, slug: 'x', status: 'initialized' });
    s.tasks.current = n;
    return n;
  });
  assert.strictEqual(num, 1);
  const s = readState(devcortexDir);
  assert.strictEqual(s.tasks.count, 1);
  assert.strictEqual(s.tasks.current, 1);
  assert.strictEqual(reg.findActive(s, 1).slug, 'x');
});

test('withRegistry releases the lock so a second call succeeds', () => {
  const devcortexDir = seedDevcortex(tmp('bd-reg2-'));
  reg.withRegistry(devcortexDir, (s) => { s.tasks.count = 1; });
  reg.withRegistry(devcortexDir, (s) => { s.tasks.count = 2; }); // would hang/throw if not released
  assert.strictEqual(readState(devcortexDir).tasks.count, 2);
  assert.ok(!fs.existsSync(path.join(devcortexDir, reg.REGISTRY_LOCK)), 'lock file must be gone');
});

test('upsertActive and moveToHistory keep registry consistent', () => {
  const devcortexDir = seedDevcortex(tmp('bd-reg3-'));
  reg.withRegistry(devcortexDir, (s) => { s.tasks.count = 1; reg.upsertActive(s, 1, { slug: 'a', status: 'initialized' }); s.tasks.current = 1; });
  reg.withRegistry(devcortexDir, (s) => reg.upsertActive(s, 1, { status: 'planning' }));
  assert.strictEqual(readState(devcortexDir).tasks.active[0].status, 'planning');
  reg.withRegistry(devcortexDir, (s) => reg.moveToHistory(s, 1, { completed: 'now' }));
  const s = readState(devcortexDir);
  assert.strictEqual(s.tasks.active.length, 0);
  assert.strictEqual(s.tasks.history.length, 1);
  assert.strictEqual(s.tasks.current, null);
});

// --- worktree --------------------------------------------------------------

test('createTaskWorktree makes an isolated branch + worktree', () => {
  const root = gitRepo();
  const res = wt.createTaskWorktree(root, 3, 'add-auth');
  assert.strictEqual(res.branch, 'devcortex/task-03-add-auth');
  assert.strictEqual(res.name, 'task-03-add-auth');
  assert.ok(fs.existsSync(res.worktreePath), 'worktree dir exists');
  const list = wt.listWorktrees(root);
  assert.ok(list.some(w => w.branch === 'refs/heads/devcortex/task-03-add-auth'), 'task worktree is listed');
  // cleanup removes it
  wt.cleanupWorktree(root, res.worktreePath);
  assert.ok(!fs.existsSync(res.worktreePath), 'worktree removed after cleanup');
});

test('isGitRepo distinguishes git from non-git dirs', () => {
  assert.strictEqual(wt.isGitRepo(gitRepo()), true);
  assert.strictEqual(wt.isGitRepo(tmp('bd-nogit-')), false);
});

// --- new-task CLI integration ----------------------------------------------

test('parallel tasks get distinct numbers + isolated worktrees', async () => {
  const root = gitRepo();
  const devcortexDir = seedDevcortex(root);
  process.env.DEVCORTEX_LEDGER_DIR = path.join(root, '.ledger');
  const newTask = require('../bin/lib/commands/new-task.cjs');

  const a = await newTask.run(['add auth', '--parallel'], { devcortexDir });
  const b = await newTask.run(['add billing', '--parallel'], { devcortexDir });
  assert.strictEqual(a.action, 'task-created');
  assert.strictEqual(b.action, 'task-created');
  assert.notStrictEqual(a.task.num, b.task.num);
  assert.ok(a.worktree && b.worktree && a.worktree.path !== b.worktree.path);
  assert.ok(fs.existsSync(a.worktree.path) && fs.existsSync(b.worktree.path));

  // --continue targets a specific task without touching the other
  const cont = await newTask.run(['--continue', String(b.task.num)], { devcortexDir });
  assert.strictEqual(cont.action, 'task-continue');
  assert.strictEqual(cont.task.num, b.task.num);

  // status digest is available per task
  const st = await newTask.run(['--status', String(a.task.num)], { devcortexDir });
  assert.strictEqual(st.action, 'task-status');
  delete process.env.DEVCORTEX_LEDGER_DIR;
});

test('bare --status reports all active tasks; --status N reports one', async () => {
  const root = gitRepo();
  const devcortexDir = seedDevcortex(root);
  process.env.DEVCORTEX_LEDGER_DIR = path.join(root, '.ledger');
  const newTask = require('../bin/lib/commands/new-task.cjs');
  const a = await newTask.run(['task a', '--parallel'], { devcortexDir });
  const b = await newTask.run(['task b', '--parallel'], { devcortexDir });

  const all = await newTask.run(['--status'], { devcortexDir });
  assert.deepStrictEqual(all.tasks.map(t => t.num).sort(), [a.task.num, b.task.num].sort());

  const one = await newTask.run(['--status', String(b.task.num)], { devcortexDir });
  assert.deepStrictEqual(one.tasks.map(t => t.num), [b.task.num]);
  delete process.env.DEVCORTEX_LEDGER_DIR;
});

test('non-parallel second task is still blocked while one is active', async () => {
  const root = gitRepo();
  const devcortexDir = seedDevcortex(root);
  process.env.DEVCORTEX_LEDGER_DIR = path.join(root, '.ledger');
  const newTask = require('../bin/lib/commands/new-task.cjs');
  await newTask.run(['first task'], { devcortexDir });
  const blocked = await newTask.run(['second task'], { devcortexDir });
  assert.strictEqual(blocked.action, 'error');
  assert.strictEqual(blocked.error, 'task-active');
  delete process.env.DEVCORTEX_LEDGER_DIR;
});

test('--parallel without git is rejected', async () => {
  const root = tmp('bd-nogit2-');
  const devcortexDir = seedDevcortex(root);
  const newTask = require('../bin/lib/commands/new-task.cjs');
  const res = await newTask.run(['x', '--parallel'], { devcortexDir });
  assert.strictEqual(res.action, 'error');
  assert.strictEqual(res.error, 'not-a-git-repo');
});

// --- ledger query methods + ledger command ---------------------------------

test('ledger query methods: recent / projects / counts / rawQuery', () => {
  const dir = tmp('bd-lq-');
  delete process.env.DEVCORTEX_LEDGER_BACKEND;
  const l = openLedger({ dir });
  const p1 = '/tmp/p1', p2 = '/tmp/p2';
  l.record({ projectPath: p1, task: 1, agent: 'a', step: 'research', status: 'ok' });
  l.record({ projectPath: p1, task: 1, agent: 'b', step: 'plan', status: 'ok' });
  l.record({ projectPath: p2, task: 1, agent: 'c', step: 'init', status: 'ok' });

  assert.strictEqual(l.recent(p1).length, 2);
  assert.strictEqual(l.recent(null).length, 3, 'null scope = all projects');
  assert.strictEqual(l.recent(p1)[0].step, 'plan', 'recent is newest-first');

  const projs = l.projects();
  assert.strictEqual(projs.length, 2);

  const c = l.counts();
  assert.strictEqual(c.activity, 3);
  assert.strictEqual(c.projects, 2);

  if (l.backend === 'sqlite') {
    const rows = l.rawQuery('SELECT COUNT(*) AS n FROM activity');
    assert.strictEqual(rows[0].n, 3);
    assert.throws(() => l.rawQuery('DELETE FROM activity'), /SELECT/);
  }
  l.close();
});

test('ledger command returns structured data and rejects non-SELECT sql', async () => {
  const root = gitRepo();
  const devcortexDir = seedDevcortex(root);
  process.env.DEVCORTEX_LEDGER_DIR = path.join(root, '.ledger');
  const newTask = require('../bin/lib/commands/new-task.cjs');
  const ledgerCmd = require('../bin/lib/commands/ledger.cjs');
  await newTask.run(['task a', '--parallel'], { devcortexDir });

  // commands run from the project root so cwd-scoping matches the recorded project
  const prevCwd = process.cwd();
  process.chdir(root);
  try {
    const overview = await ledgerCmd.run([]);
    assert.strictEqual(overview.action, 'ledger-overview');
    assert.ok(overview.counts.activity >= 1);

    const recent = await ledgerCmd.run(['--recent', '10']);
    assert.strictEqual(recent.action, 'ledger-recent');
    assert.ok(recent.recent.length >= 1);

    const rejected = await ledgerCmd.run(['--sql', 'DROP TABLE activity']);
    assert.strictEqual(rejected.action, 'error');
    assert.strictEqual(rejected.error, 'sql-rejected');
  } finally {
    process.chdir(prevCwd);
    delete process.env.DEVCORTEX_LEDGER_DIR;
  }
});
