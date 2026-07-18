'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { macScript } = require('../bin/lib/notify.cjs');
const { recordAlert, readRecentAlerts } = require('../bin/lib/alerts.cjs');
const { resolveDevcortexDir } = require('../bin/lib/home.cjs');
const alertCmd = require('../bin/lib/commands/alert.cjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dcx-alert-'));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

test('macScript escapes quotes and backslashes', () => {
  assert.strictEqual(macScript('T', 'hi'), 'display notification "hi" with title "T"');
  assert.ok(macScript('t', 'say "hi"').includes('say \\"hi\\"'));
});

test('recordAlert + readRecentAlerts round-trip newest-first', () => {
  const dir = path.join(TMP, 'store1');
  assert.deepStrictEqual(readRecentAlerts(dir), []);
  recordAlert(dir, { message: 'first' });
  recordAlert(dir, { message: 'second' });
  const rows = readRecentAlerts(dir, 10);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].message, 'second');
});

test('resolveDevcortexDir falls back to the global home', () => {
  process.env.DEVCORTEX_HOME = path.join(TMP, 'home');
  assert.strictEqual(resolveDevcortexDir('/no/such/.devcortex'), path.join(TMP, 'home'));
  delete process.env.DEVCORTEX_HOME;
});

test('alert command records the alert and reports the result', async () => {
  const dir = path.join(TMP, 'cmd'); fs.mkdirSync(dir, { recursive: true });
  const res = await alertCmd.run(['Daily standup is starting', '--title', 'Standup', '--no-desktop', '--json'], { devcortexDir: dir });
  assert.strictEqual(res.action, 'alert-fired');
  assert.strictEqual(res.desktop, 'skipped');
  assert.strictEqual(readRecentAlerts(dir, 5)[0].message, 'Daily standup is starting');
});

test('alert command errors on empty message', async () => {
  const res = await alertCmd.run(['--no-desktop'], { devcortexDir: TMP });
  assert.strictEqual(res.action, 'error');
});
