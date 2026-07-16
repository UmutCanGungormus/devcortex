'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-piperoute-'));
process.env.DEVCORTEX_LEDGER_DIR = HOME_DIR;

const { resolveRepo } = require('../bin/lib/pipeline-router.cjs');
const { normalize } = require('../bin/lib/pipeline-sources.cjs');
const CLI = path.join(__dirname, '..', 'bin', 'devcortex.cjs');

function cli(args) {
  const env = { ...process.env, DEVCORTEX_LEDGER_DIR: HOME_DIR };
  return execFileSync('node', [CLI, 'pipeline', ...args], { encoding: 'utf8', env });
}
function cliJson(args) { return JSON.parse(cli([...args, '--json'])); }

// --- router ---------------------------------------------------------------

test('resolveRepo: explicit routing map wins', () => {
  const repo = resolveRepo({ projectKey: 'DCV7' }, { by: 'projectKey' },
    { routing: { DCV7: '/code/dcv7-import' }, knownProjects: [] });
  assert.strictEqual(repo, '/code/dcv7-import');
});

test('resolveRepo: exact basename auto-match against known repos', () => {
  const repo = resolveRepo({ project: 'courier-services' }, { by: 'project' },
    { knownProjects: ['/home/u/code/courier-services', '/home/u/code/other'] });
  assert.strictEqual(repo, '/home/u/code/courier-services');
});

test('resolveRepo: fuzzy substring match', () => {
  const repo = resolveRepo({ project: 'courier' }, { by: 'project' },
    { knownProjects: ['/home/u/code/courier-services-second'] });
  assert.strictEqual(repo, '/home/u/code/courier-services-second');
});

test('resolveRepo: unresolved returns null (quarantine)', () => {
  assert.strictEqual(resolveRepo({ project: 'ghost' }, { by: 'project' }, { knownProjects: ['/code/x'] }), null);
  assert.strictEqual(resolveRepo({}, { by: 'project' }, { knownProjects: ['/code/x'] }), null);
});

// --- source normalization -------------------------------------------------

test('normalize sentry: id + project slug + title', () => {
  const n = normalize('sentry', { id: '99', title: 'NPE', level: 'error',
    project: { slug: 'api' }, count: '12', permalink: 'https://s/99' });
  assert.deepStrictEqual(
    { id: n.id, project: n.project, level: n.level, count: n.count, url: n.url },
    { id: '99', project: 'api', level: 'error', count: 12, url: 'https://s/99' });
});

test('normalize jira-assigned: derives projectKey from key prefix', () => {
  const n = normalize('jira-assigned', { key: 'DCV7-42', summary: 'fix import' });
  assert.strictEqual(n.key, 'DCV7-42');
  assert.strictEqual(n.projectKey, 'DCV7');
  assert.strictEqual(n.title, 'fix import');
});

test('normalize drops items with no stable id', () => {
  assert.strictEqual(normalize('sentry', { title: 'no id' }), null);
  assert.strictEqual(normalize('jira', { summary: 'no key' }), null);
});

// --- end-to-end: sync raw items → next resolves the routed repo -----------

test('next resolves repo via a routing map set on the recipe', () => {
  cli(['enable', 'jira-assigned']);
  cli(['record', 'jira-assigned', '--cursor', 'now']); // clean slate marker
  cli(['set', 'jira-assigned', '--route', JSON.stringify({ DCV7: '/code/dcv7-import' })]);
  // raw Jira items (as an MCP pull would return) — normalization derives projectKey
  const raw = JSON.stringify([
    { key: 'DCV7-1', summary: 'boom in importer' },
    { key: 'UNKNOWN-9', summary: 'unmapped project' }
  ]);
  cli(['sync', 'jira-assigned', '--items', raw]);

  const n1 = cliJson(['next', 'jira-assigned']);
  assert.strictEqual(n1.item.key, 'DCV7-1');
  assert.strictEqual(n1.repo, '/code/dcv7-import', 'routed via map');

  cli(['record', 'jira-assigned', '--processed', 'DCV7-1']);
  const n2 = cliJson(['next', 'jira-assigned']);
  assert.strictEqual(n2.item.key, 'UNKNOWN-9');
  assert.strictEqual(n2.repo, null, 'unmapped project → quarantine (null repo)');
});
