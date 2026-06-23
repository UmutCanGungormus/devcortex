'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const cp = require('../bin/lib/checkpoint.cjs');

function tmpDevcortex() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-ckpt-'));
  const dc = path.join(root, '.devcortex');
  fs.mkdirSync(dc, { recursive: true });
  return dc;
}

test('checkpoint request/answer files round-trip', () => {
  const dc = tmpDevcortex();
  cp.writeRequest(dc, { id: 'cp-1', question: 'Proceed?', options: ['yes', 'no'] });
  const r = cp.readRequest(dc);
  assert.equal(r.id, 'cp-1');
  assert.equal(r.question, 'Proceed?');
  assert.deepEqual(r.options, ['yes', 'no']);

  cp.writeAnswer(dc, { id: 'cp-1', answer: 'yes' });
  assert.equal(cp.readAnswer(dc).answer, 'yes');

  cp.clear(dc);
  assert.equal(cp.readRequest(dc), null);
  assert.equal(cp.readAnswer(dc), null);
});

test('full loop: --ask blocks, an external answer unblocks it', async () => {
  const dc = tmpDevcortex();
  const cli = path.join(__dirname, '..', 'bin', 'devcortex.cjs');
  const projectRoot = path.dirname(dc);

  // Need a minimal devcortex.json so the CLI treats this as a project.
  const { createDefaultState, writeState } = require('../bin/lib/state.cjs');
  const s = createDefaultState('claude-code'); s.project.initialized = true;
  writeState(dc, s);

  const child = execFile('node', [cli, 'checkpoint', '--ask', '{"question":"go?","options":["yes","no"]}', '--timeout', '20'], { cwd: projectRoot });
  let stdout = '';
  child.stdout.on('data', d => { stdout += d; });

  // Poll until the request file appears, then answer it.
  const deadline = Date.now() + 8000;
  let req = null;
  while (Date.now() < deadline && !req) {
    req = cp.readRequest(dc);
    if (!req) await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(req && req.id, 'request file written by --ask');
  cp.writeAnswer(dc, { id: req.id, answer: 'yes' });

  const code = await new Promise(resolve => child.on('exit', resolve));
  assert.equal(code, 0, 'CLI exits 0 after being answered');
  assert.match(stdout, /yes/, 'CLI prints the answer');
  assert.equal(cp.readRequest(dc), null, 'request cleaned up after answer');
});
