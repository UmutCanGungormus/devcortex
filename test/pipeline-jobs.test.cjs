'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dcx-jobs-'));
process.env.DEVCORTEX_LEDGER_DIR = TMP;

const { validateRecipe, loadRecipe } = require('../bin/lib/pipeline-recipes.cjs');
const store = require('../bin/lib/recipe-store.cjs');
const { buildJobRunbook, buildJobStepLines } = require('../bin/lib/commands/pipeline.cjs');

after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

test('validateRecipe: a job needs only steps[] (no source/route/dedup)', () => {
  assert.ok(validateRecipe({ kind: 'job', steps: ['notify: hi'] }).valid);
  const empty = validateRecipe({ kind: 'job' });
  assert.ok(!empty.valid);
  assert.match(empty.errors.join(' '), /non-empty steps/);
  assert.ok(!validateRecipe({ kind: 'job', steps: [1, 2] }).valid);
});

test('validateRecipe: pipeline recipes still require source/route/dedup', () => {
  const v = validateRecipe({ kind: 'pipeline', perItem: ['auto'] });
  assert.ok(!v.valid);
  assert.match(v.errors.join(' '), /source\.type required/);
  assert.match(v.errors.join(' '), /route\.by required/);
  assert.match(v.errors.join(' '), /dedup\.key required/);
});

test('saveRecipe persists a job without repo fields', () => {
  const saved = store.saveRecipe({
    title: 'My Standup', kind: 'job',
    schedule: { cron: '0 9 * * 1-5' }, source: { type: 'email', query: 'unread' },
    steps: ['fetch: mail', 'prompt: plan', 'notify: done']
  });
  assert.strictEqual(saved.kind, 'job');
  assert.strictEqual(saved.name, 'my-standup');
  assert.deepStrictEqual(saved.schedule, { cron: '0 9 * * 1-5' });
  assert.strictEqual(saved.steps.length, 3);
  assert.ok(!('route' in saved));
  assert.ok(!('dedup' in saved));
  assert.strictEqual(store.loadSavedRecipe('my-standup').kind, 'job');
});

test('buildJobStepLines maps the step vocabulary', () => {
  const lines = buildJobStepLines({ name: 't', steps: ['fetch: a', 'prompt: b', 'notify: c', 'quick "x"'] });
  assert.match(lines[0], /Fetch: a/);
  assert.strictEqual(lines[1].trim(), '2. b');
  assert.match(lines[2], /devcortex alert --title "t" "c"/);
  assert.match(lines[3], /`devcortex quick "x"`/);
});

test('buildJobRunbook: pure-notify job has no fetch and no PR language', () => {
  const rb = buildJobRunbook(loadRecipe('standup-alert'));
  assert.match(rb, /## Job: standup-alert/);
  assert.doesNotMatch(rb, /### 1\. Fetch/);
  assert.doesNotMatch(rb, /Open a PR|DRAFT PR only|pr-opened/);
  assert.match(rb, /devcortex alert --title "standup-alert" "Daily standup is starting now"/);
  assert.match(rb, /pipeline record standup-alert --cursor now/);
});

test('buildJobRunbook: fetch job includes a Fetch section', () => {
  const rb = buildJobRunbook(loadRecipe('standup-plan'));
  assert.match(rb, /### 1\. Fetch/);
  assert.match(rb, /`email`/);
  assert.match(rb, /### 2\. Steps/);
});
