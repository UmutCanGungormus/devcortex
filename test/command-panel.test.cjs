'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { isAllowedDevcortexCommand, capChunk } = require('../bin/lib/dashboard-server.cjs');

// ─── isAllowedDevcortexCommand (security boundary) ─────────────

test('isAllowedDevcortexCommand accepts a known subcommand and returns verb + args', () => {
  assert.deepEqual(isAllowedDevcortexCommand(['progress']), { sub: 'progress', args: [] });
  assert.deepEqual(isAllowedDevcortexCommand(['health']), { sub: 'health', args: [] });
  assert.deepEqual(
    isAllowedDevcortexCommand(['review', '--phase', '2']),
    { sub: 'review', args: ['--phase', '2'] }
  );
});

test('isAllowedDevcortexCommand rejects an unknown verb', () => {
  assert.ok(isAllowedDevcortexCommand(['rm-rf']).error, 'rm-rf rejected');
  assert.ok(isAllowedDevcortexCommand(['execute-arbitrary']).error, 'execute-arbitrary rejected');
  assert.ok(isAllowedDevcortexCommand(['git']).error, 'git rejected (not a devcortex subcommand)');
  assert.ok(isAllowedDevcortexCommand(['npm']).error, 'npm rejected');
});

test('isAllowedDevcortexCommand rejects empty / non-array / whitespace verb', () => {
  assert.ok(isAllowedDevcortexCommand([]).error, 'empty argv rejected');
  assert.ok(isAllowedDevcortexCommand(null).error, 'null rejected');
  assert.ok(isAllowedDevcortexCommand('progress').error, 'string (non-array) rejected');
  assert.ok(isAllowedDevcortexCommand(['']).error, 'empty verb rejected');
  assert.ok(isAllowedDevcortexCommand(['   ']).error, 'whitespace verb rejected');
  assert.ok(isAllowedDevcortexCommand([42]).error, 'non-string verb rejected');
});

test('isAllowedDevcortexCommand rejects shell metacharacters anywhere in argv (defense-in-depth)', () => {
  assert.ok(isAllowedDevcortexCommand(['progress; rm -rf /']).error, 'semicolon rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a$(whoami)']).error, '$ / paren rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'x|y']).error, 'pipe rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a&b']).error, 'ampersand rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a`b`']).error, 'backtick rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a>b']).error, 'redirect-out rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a<b']).error, 'redirect-in rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a\\b']).error, 'backslash rejected');
  assert.ok(isAllowedDevcortexCommand(['progress', 'a\nb']).error, 'newline rejected');
});

// ─── capChunk (bounded output) ─────────────────────────────────

test('capChunk passes a chunk through unchanged under the cap', () => {
  const r = capChunk(0, 'hello', 100);
  assert.equal(r.slice, 'hello');
  assert.equal(r.total, 5);
  assert.equal(r.truncated, false);
});

test('capChunk truncates exactly at the cap and flips truncated', () => {
  const r = capChunk(8, 'abcdef', 10); // 8 already used, cap 10 → only 2 bytes fit
  assert.equal(r.slice, 'ab');
  assert.equal(r.total, 10);
  assert.equal(r.truncated, true);
});

test('capChunk stays truncated and forwards nothing on subsequent chunks', () => {
  const r = capChunk(10, 'more output', 10);
  assert.equal(r.slice, '');
  assert.equal(r.total, 10);
  assert.equal(r.truncated, true);
});

test('capChunk accounts bytes (not chars) for multi-byte input', () => {
  // '€' is 3 bytes in UTF-8; cap 4 → first € (3 bytes) fits, second would not
  const r = capChunk(0, '€€', 4);
  assert.equal(Buffer.byteLength(r.slice, 'utf8') <= 4, true);
  assert.equal(r.truncated, true);
  assert.equal(r.total, 4);
});
