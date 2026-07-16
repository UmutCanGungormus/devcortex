'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const { getConfig } = require('../config.cjs');
const { openLedger, projectKey } = require('../ledger.cjs');

// `devcortex recall <query>` — cross-session recall over the activity ledger.
// Searches what past subagents actually did (summaries/actions/steps) and prints
// a compact digest. The digest is designed to be pasted/injected into a prompt
// so a fresh session inherits relevant prior work; summarization is left to the
// reading agent (we surface the raw high-signal rows, not an LLM summary).

function hhmmss(ts) { return ts && ts.length >= 19 ? ts.slice(0, 19).replace('T', ' ') : (ts || ''); }
function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/**
 * Render matched activity rows as a recall digest.
 * @param {string} query
 * @param {object[]} rows - events from ledger.search()
 * @returns {string}
 */
function renderRecall(query, rows) {
  if (!rows.length) return '';
  const lines = [`## Recall: "${query}"`, `_${rows.length} prior activity match(es) from the ledger._`, ''];
  for (const r of rows) {
    const when = hhmmss(r.ts);
    const who = [r.agent, r.step || r.action].filter(Boolean).join(' · ');
    const head = `- [${when}]${r.task != null ? ` (task ${r.task})` : ''} ${who}`.trimEnd();
    lines.push(head);
    if (r.summary) lines.push(`    ${short(r.summary, 180)}`);
    if (Array.isArray(r.files) && r.files.length) lines.push(`    files: ${r.files.slice(0, 4).join(', ')}`);
  }
  return lines.join('\n');
}

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');

  const { values, positionals } = parseArgs({
    args,
    options: {
      all: { type: 'boolean', default: false },
      limit: { type: 'string' },
      project: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const query = positionals.join(' ').trim();
  if (!query) {
    error('Usage: devcortex recall <query> [--all] [--limit N] [--json]');
    return { action: 'error', error: 'no-query' };
  }

  const scope = values.all ? null : (values.project ? path.resolve(values.project) : process.cwd());
  const ftsEnabled = getConfig(devcortexDir, 'ledger.fts') !== false;

  let ledger;
  try {
    ledger = openLedger();
  } catch (e) {
    error(`Ledger unavailable: ${e.message}`);
    return { action: 'error', error: 'ledger-unavailable' };
  }

  let rows;
  try {
    rows = ledger.search(query, {
      projectPath: scope,
      limit: values.limit ? parseInt(values.limit, 10) : 20,
      fts: ftsEnabled
    });
  } finally {
    ledger.close();
  }

  const digest = renderRecall(query, rows);
  const result = {
    action: 'recall',
    query,
    scope: scope ? projectKey(scope) : 'all',
    backend: ledger.backend,
    fts: !!ledger.hasFts && ftsEnabled,
    matches: rows.length,
    rows,
    digest
  };

  if (values.json) {
    output(result, JSON.stringify(result, null, 2));
    return result;
  }

  output(result, rows.length
    ? prefix(`${rows.length} match(es):`) + '\n\n' + digest
    : prefix(`No ledger activity matched "${query}".`));
  return result;
}

module.exports = { run, renderRecall };
