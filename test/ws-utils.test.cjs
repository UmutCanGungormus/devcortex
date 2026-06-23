'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { computeAcceptKey, buildFrame, parseFrame } = require('../bin/lib/ws-utils.cjs');

// ─── RFC 6455 handshake (the bug that broke every browser WS UI) ───

test('computeAcceptKey matches the RFC 6455 §1.3 test vector', () => {
  // If the WS GUID is wrong, this value is wrong, and every real browser
  // rejects the handshake with "Incorrect Sec-WebSocket-Accept".
  assert.equal(
    computeAcceptKey('dGhlIHNhbXBsZSBub25jZQ=='),
    's3pPLMBiTxaQ9kYGzzhZRbK+xOo='
  );
});

// ─── frame round-trips (incl. >125-byte extended length) ──────

test('buildFrame/parseFrame round-trip a small text payload', () => {
  const frame = buildFrame('hello');
  const parsed = parseFrame(frame);
  assert.equal(parsed.opcode, 0x1);
  assert.equal(parsed.fin, true);
  assert.equal(parsed.payload.toString('utf8'), 'hello');
});

test('buildFrame emits a valid 16-bit extended length for >125-byte payloads', () => {
  const big = 'x'.repeat(2000);
  const frame = buildFrame(big);
  assert.equal(frame[1] & 0x7f, 126, 'uses 126 marker for extended length');
  // Server frames are unmasked; parseFrame should recover the full payload.
  const parsed = parseFrame(frame);
  assert.equal(parsed.payload.length, 2000);
  assert.equal(parsed.payload.toString('utf8'), big);
});
