'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { SCHEMA, CATEGORIES, validateConfig } = require('../bin/lib/config.cjs');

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
