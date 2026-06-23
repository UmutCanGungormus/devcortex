'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'pre-tool-use.sh');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

function project(status, { review } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-enf-'));
  const dc = path.join(root, '.devcortex');
  const phaseDir = path.join(dc, 'phases', '01-x');
  fs.mkdirSync(phaseDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.initialized = true;
  s.phase = { current: 1, total: 1, status, phases: [{ number: 1, name: 'x', status }] };
  writeState(dc, s);
  if (review) fs.writeFileSync(path.join(phaseDir, 'REVIEW.md'), `---\nstatus: ${review}\n---\n# Review\n`);
  return root;
}

function runHook(root, tool, input) {
  try {
    execFileSync('bash', [HOOK], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_TOOL_NAME: tool },
      input: JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe']
    });
    return 0;
  } catch (e) { return e.status; }
}

// The whole point: exit 2 must actually BLOCK (it was being overridden to 0).

test('git commit is BLOCKED post-execution with no passed review', () => {
  const root = project('executed');
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'git commit -m "x"' } }), 2);
});

test('git commit is ALLOWED once REVIEW.md is passed', () => {
  const root = project('executed', { review: 'passed' });
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'git commit -m "x"' } }), 0);
});

test('file Write is BLOCKED during a non-coding phase (planning)', () => {
  const root = project('planning');
  assert.equal(runHook(root, 'Write', { tool_input: { file_path: path.join(root, 'src/x.js') } }), 2);
});

test('file Write is ALLOWED during execution', () => {
  const root = project('executing');
  assert.equal(runHook(root, 'Write', { tool_input: { file_path: path.join(root, 'src/x.js') } }), 0);
});

test('safe commands (npm test, npm run lint) pass any phase', () => {
  const root = project('planning');
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'npm test' } }), 0);
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'npm run lint' } }), 0);
});

test('npm run <arbitrary-script> is gated during a non-coding phase', () => {
  const root = project('planning');
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'npm run migrate' } }), 2);
});

test('devcortex state files cannot be Edited directly', () => {
  const root = project('executing');
  assert.equal(runHook(root, 'Write', { tool_input: { file_path: path.join(root, '.devcortex/devcortex.json') } }), 2);
});

test('no devcortex project -> hook allows everything', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-noenf-'));
  assert.equal(runHook(root, 'Bash', { tool_input: { command: 'git commit -m "x"' } }), 0);
});
