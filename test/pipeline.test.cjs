'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Isolate the global pipeline store (~/.devcortex/pipelines) into a temp dir.
const HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-pipe-'));
process.env.DEVCORTEX_LEDGER_DIR = HOME_DIR;

const recipes = require('../bin/lib/pipeline-recipes.cjs');
const { buildRunbook } = require('../bin/lib/commands/pipeline.cjs');
const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function cli(args) {
  const env = { ...process.env, DEVCORTEX_LEDGER_DIR: HOME_DIR };
  return execFileSync('node', [CLI, 'pipeline', ...args], { encoding: 'utf8', env });
}
function cliJson(args) { return JSON.parse(cli([...args, '--json'])); }

test('built-in recipes validate', () => {
  for (const name of recipes.listRecipes()) {
    const r = recipes.loadRecipe(name);
    assert.strictEqual(recipes.validateRecipe(r).valid, true, `${name} should be valid`);
  }
  assert.ok(recipes.listRecipes().includes('jira-assigned'));
  assert.ok(recipes.listRecipes().includes('sentry-triage'));
});

test('validateRecipe rejects a malformed recipe', () => {
  const v = recipes.validateRecipe({ source: {}, perItem: [] });
  assert.strictEqual(v.valid, false);
  assert.ok(v.errors.length >= 3);
});

test('run refuses a disabled recipe', () => {
  assert.throws(() => cli(['run', 'jira-assigned']), /disabled|Command failed/);
});

test('enable → run emits a runbook with guardrails and draft PR', () => {
  cli(['enable', 'jira-assigned']);
  const res = cliJson(['run', 'jira-assigned']);
  assert.strictEqual(res.action, 'pipeline-run');
  assert.match(res.runbook, /## Pipeline: jira-assigned/);
  assert.match(res.runbook, /max 3 item\(s\)\/run/);
  assert.match(res.runbook, /ship --pr --draft/);
  assert.match(res.runbook, /never merge/i);
  assert.match(res.runbook, /pipeline sync jira-assigned/);
});

test('buildRunbook enforces --draft on ship when draft_pr is on', () => {
  const r = recipes.loadRecipe('sentry-triage');
  const rb = buildRunbook(r, { max_items: 2, draft_pr: true });
  assert.match(rb, /ship --pr --draft/);
  const rb2 = buildRunbook(r, { max_items: 2, draft_pr: false });
  assert.doesNotMatch(rb2, /ship --pr --draft/);
  assert.match(rb2, /ship --pr/);
});

test('sync → next → record dedup cycle is idempotent', () => {
  cli(['enable', 'sentry-triage']);
  const items = JSON.stringify([
    { id: 'E1', title: 'boom', project: 'api' },
    { id: 'E2', title: 'crash', project: 'web' }
  ]);
  cli(['sync', 'sentry-triage', '--items', items]);

  const n1 = cliJson(['next', 'sentry-triage']);
  assert.strictEqual(n1.item.id, 'E1');
  assert.strictEqual(n1.remaining, 2);

  cli(['record', 'sentry-triage', '--processed', 'E1']);
  const n2 = cliJson(['next', 'sentry-triage']);
  assert.strictEqual(n2.item.id, 'E2', 'E1 is skipped after being processed');

  cli(['record', 'sentry-triage', '--processed', 'E2']);
  const n3 = cliJson(['next', 'sentry-triage']);
  assert.strictEqual(n3.done, true, 'all items processed');

  // re-syncing the same items yields no new pending work
  cli(['sync', 'sentry-triage', '--items', items]);
  assert.strictEqual(cliJson(['next', 'sentry-triage']).done, true);
});

test('max_items override caps pending processing (via state)', () => {
  cli(['enable', 'sentry-triage']);
  cli(['set', 'sentry-triage', '--max-items', '1']);
  const st = cliJson(['state', 'sentry-triage']);
  assert.strictEqual(st.guardrails.max_items, 1);
  const res = cliJson(['run', 'sentry-triage']);
  assert.match(res.runbook, /max 1 item\(s\)\/run/);
  assert.match(res.runbook, /Process up to 1 new item/);
});

test('overlap guard refuses a second run while one is in progress', () => {
  cli(['enable', 'jira-assigned']);
  cli(['record', 'jira-assigned', '--cursor', 'now']); // clear any leaked in-progress marker
  // first run sets runStartedAt
  const first = cliJson(['run', 'jira-assigned']);
  assert.strictEqual(first.action, 'pipeline-run');
  assert.throws(() => cli(['run', 'jira-assigned']), /in progress|Command failed/);
  // advancing the cursor clears the in-progress marker
  cli(['record', 'jira-assigned', '--cursor', 'now']);
  const res = cliJson(['run', 'jira-assigned']);
  assert.strictEqual(res.action, 'pipeline-run');
});
