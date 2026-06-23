'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { buildAdversarialSection } = require('../bin/lib/commands/verify.cjs');

test('adversarial section forces a refutation stance with concrete checks', () => {
  const s = buildAdversarialSection();
  assert.match(s, /Adversarial Pass \(MANDATORY/);
  assert.match(s, /REFUTE/);
  assert.match(s, /stub|TODO|empty shell/i, 'checks for fake implementations');
  assert.match(s, /WIRED in|dead code/i, 'checks the code is actually reached');
  assert.match(s, /COMMITTED/, 'checks the change is committed');
  assert.match(s, /survived-refutation/, 'requires a per-must_have refutation verdict');
});
