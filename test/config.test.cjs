'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { SCHEMA, CATEGORIES, validateConfig } = require('../bin/lib/config.cjs');
const { createDefaultState, writeState } = require('../bin/lib/state.cjs');

const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function seedProject(route) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-cfgget-'));
  const devcortexDir = path.join(root, '.devcortex');
  fs.mkdirSync(devcortexDir, { recursive: true });
  const s = createDefaultState('claude-code');
  s.project.name = 'cfgget-test'; s.project.initialized = true;
  if (route) s.checkpoint = { route };
  writeState(devcortexDir, s);
  return root;
}

test('checkpoint.route is declared with a non-breaking default', () => {
  const e = SCHEMA['checkpoint.route'];
  assert.ok(e, 'checkpoint.route missing from SCHEMA');
  assert.strictEqual(e.type, 'enum');
  assert.deepStrictEqual(e.values, ['auto', 'dashboard', 'native']);
  assert.strictEqual(e.default, 'auto'); // non-breaking: preserves today's TTY-detect behavior
  assert.strictEqual(e.category, 'Checkpoint');
});

test('Checkpoint is a registered category', () => {
  assert.ok(CATEGORIES.includes('Checkpoint'), "'Checkpoint' missing from CATEGORIES");
});

test('checkpoint.route validates its enum domain', () => {
  for (const v of ['auto', 'dashboard', 'native']) {
    assert.strictEqual(validateConfig('checkpoint.route', v).valid, true, `expected ${v} valid`);
  }
});

test('checkpoint.route rejects values outside its enum', () => {
  assert.strictEqual(validateConfig('checkpoint.route', 'terminal').valid, false);
  assert.strictEqual(validateConfig('checkpoint.route', 'foo').valid, false);
});

// Regression: `config get <key>` over a pipe (non-TTY — how skills capture it)
// must print the VALUE, not `null`. The bug passed null as the structured arg to
// output(), so non-TTY consumers always saw "null" even for a set key — which
// silently broke checkpoint.route routing in the skills.
test('config get prints the value (not null) for a set nested key over a pipe', () => {
  const root = seedProject('dashboard');
  const out = execFileSync('node', [CLI, 'config', 'get', 'checkpoint.route'], {
    cwd: root, encoding: 'utf8'
  }).trim();
  assert.strictEqual(out, '"dashboard"', `expected the JSON value, got: ${out}`);
});
