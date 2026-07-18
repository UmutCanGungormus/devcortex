'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { evalExpr, tryEval, ExprError } = require('../bin/lib/expr-eval.cjs');

test('comparison operators over numbers and strings', () => {
  const item = { count: 5, name: 'api', level: 'error' };
  assert.strictEqual(evalExpr('count == 5', item), true);
  assert.strictEqual(evalExpr('count != 5', item), false);
  assert.strictEqual(evalExpr('count > 3', item), true);
  assert.strictEqual(evalExpr('count >= 5', item), true);
  assert.strictEqual(evalExpr('count < 3', item), false);
  assert.strictEqual(evalExpr('count <= 5', item), true);
  assert.strictEqual(evalExpr("name == 'api'", item), true);
  assert.strictEqual(evalExpr('level == "error"', item), true);
  assert.strictEqual(evalExpr('count == "5"', item), true, 'loose numeric equality');
});

test('boolean logic with && || ! and parentheses', () => {
  const item = { a: 1, b: 2, flag: true };
  assert.strictEqual(evalExpr('a == 1 && b == 2', item), true);
  assert.strictEqual(evalExpr('a == 1 && b == 3', item), false);
  assert.strictEqual(evalExpr('a == 9 || b == 2', item), true);
  assert.strictEqual(evalExpr('!(a == 9)', item), true);
  assert.strictEqual(evalExpr('!flag', item), false);
  assert.strictEqual(evalExpr('(a == 1 || a == 2) && b == 2', item), true);
  assert.strictEqual(evalExpr('flag', item), true, 'bare field truthiness');
});

test('membership: in [..]', () => {
  const item = { level: 'error' };
  assert.strictEqual(evalExpr("level in ['error', 'fatal']", item), true);
  assert.strictEqual(evalExpr("level in ['warning', 'info']", item), false);
  assert.strictEqual(evalExpr('1 in [1, 2, 3]', { }), true);
});

test('dotted field paths resolve against the item', () => {
  const item = { issue: { fields: { priority: { name: 'High' } } }, meta: { n: 10 } };
  assert.strictEqual(evalExpr("issue.fields.priority.name == 'High'", item), true);
  assert.strictEqual(evalExpr('meta.n > 5', item), true);
  assert.strictEqual(evalExpr('missing.deep.path == 1', item), false, 'missing path is undefined, not a crash');
});

test('evalExpr throws ExprError on parse failure', () => {
  assert.throws(() => evalExpr('count === 5', {}), ExprError, 'triple-equals is not in the grammar');
  assert.throws(() => evalExpr('a +', {}), ExprError);
  assert.throws(() => evalExpr('', {}), ExprError);
});

test('tryEval never throws; surfaces error message', () => {
  const ok = tryEval('a == 1', { a: 1 });
  assert.deepStrictEqual(ok, { ok: true, value: true, error: null });
  const bad = tryEval('a === 1', { a: 1 });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.value, false);
  assert.ok(typeof bad.error === 'string' && bad.error.length > 0);
});

test('SECURITY: rejects malicious / code-like input', () => {
  // None of these should evaluate as code; they must throw (rejected by grammar)
  // or resolve to a harmless boolean over item fields — never execute.
  const malicious = [
    'require("fs")',
    'process.exit(1)',
    'global.process',
    'this.constructor.constructor("return 1")()',
    '__proto__.polluted == 1',
    'constructor == 1',
    'a; b',
    'a`b`',
    '1 + 1'
  ];
  for (const expr of malicious) {
    const r = tryEval(expr, { a: 1, b: 2 });
    // Must be safe: either a parse error, or a benign boolean. Never a thrown
    // non-ExprError, never side effects.
    assert.ok(r.ok === false || typeof r.value === 'boolean', `unsafe result for: ${expr}`);
  }
  // process must be untouched
  assert.strictEqual(typeof process.exit, 'function');
});

test('SECURITY: prototype-pollution keys are refused', () => {
  assert.throws(() => evalExpr('__proto__ == 1', {}), ExprError);
  assert.throws(() => evalExpr('a.constructor == 1', { a: {} }), ExprError);
});

test('function calls are not part of the grammar', () => {
  assert.throws(() => evalExpr('foo()', {}), ExprError);
  assert.throws(() => evalExpr('a.b()', { a: {} }), ExprError);
});
