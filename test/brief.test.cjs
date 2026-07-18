'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dcx-brief-'));
process.env.DEVCORTEX_LEDGER_DIR = TMP;

const { recordAlert } = require('../bin/lib/alerts.cjs');
const brief = require('../bin/lib/commands/brief.cjs');

after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

test('brief on an empty home returns a digest without throwing', async () => {
  const dir = path.join(TMP, 'empty'); fs.mkdirSync(dir, { recursive: true });
  const res = await brief.run(['--json'], { devcortexDir: dir });
  assert.strictEqual(res.action, 'brief');
  assert.match(res.digest, /Morning brief/);
  assert.strictEqual(res.alerts, 0);
});

test('brief surfaces recorded alerts', async () => {
  const dir = path.join(TMP, 'withalerts'); fs.mkdirSync(dir, { recursive: true });
  recordAlert(dir, { title: 'Standup', message: 'starts at 10', level: 'info' });
  const res = await brief.run(['--json'], { devcortexDir: dir });
  assert.strictEqual(res.alerts, 1);
  assert.match(res.digest, /Recent alerts/);
  assert.match(res.digest, /starts at 10/);
});

test('itemLabel prefers title/subject/key', () => {
  assert.strictEqual(brief.itemLabel({ title: 'T' }), 'T');
  assert.strictEqual(brief.itemLabel({ subject: 'S' }), 'S');
  assert.strictEqual(brief.itemLabel({ key: 'COUR-1' }), 'COUR-1');
});
