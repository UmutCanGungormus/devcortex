'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const { openLedger, resume, renderDigest, projectKey } = require('../ledger.cjs');

// Inspect the cross-session activity ledger from inside devcortex, so you never
// have to hand-write sqlite queries. Scopes to the current project by default;
// the ledger itself is global (~/.devcortex/ledger.db), shared across projects.

function pad(s, n) { s = String(s ?? ''); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }
function hhmmss(ts) { return ts && ts.length >= 19 ? ts.slice(11, 19) : (ts || ''); }
function shortPath(p, n = 40) { p = String(p || ''); return p.length > n ? '…' + p.slice(-(n - 1)) : p; }

function table(rows, cols) {
  // Format every cell first, then size columns to the formatted text — otherwise
  // a column like a full ISO timestamp inflates the width even though we only
  // display HH:MM:SS.
  const cells = rows.map(r => cols.map(c => String((c.fmt ? c.fmt(r[c.key], r) : r[c.key]) ?? '')));
  const widths = cols.map((c, i) => Math.max(c.title.length, ...cells.map(row => row[i].length), 0));
  const head = cols.map((c, i) => pad(c.title, widths[i])).join('  ');
  const sep = widths.map(w => '-'.repeat(w)).join('  ');
  const body = cells.map(row => row.map((v, i) => pad(v, widths[i])).join('  '));
  return [head, sep, ...body].map(l => prefix(l)).join('\n');
}

async function run(args = []) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      recent: { type: 'boolean', default: false },
      task: { type: 'string' },
      artifacts: { type: 'boolean', default: false },
      projects: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      project: { type: 'string' },
      limit: { type: 'string' },
      sql: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  // A bare positional integer after --recent/--task is treated as the count/number.
  const positionalNum = positionals.find(p => /^\d+$/.test(p));
  const limit = values.limit ? parseInt(values.limit, 10) : (values.recent && positionalNum ? parseInt(positionalNum, 10) : 20);
  const taskNum = values.task ? parseInt(values.task, 10) : (positionalNum && !values.recent ? parseInt(positionalNum, 10) : null);

  const scope = values.all ? null : (values.project ? path.resolve(values.project) : process.cwd());
  const scopeKey = scope ? projectKey(scope) : null;

  let l;
  try {
    l = openLedger();
  } catch (e) {
    error(`Ledger unavailable: ${e.message}`);
    return { action: 'error', error: 'ledger-unavailable' };
  }

  try {
    // --- raw SELECT (sqlite only) ---------------------------------------
    if (values.sql) {
      let rows;
      try { rows = l.rawQuery(values.sql); }
      catch (e) { error(e.message); return { action: 'error', error: 'sql-rejected', message: e.message }; }
      output({ action: 'ledger-sql', rows }, rows.length
        ? prefix(`${rows.length} row(s):\n`) + JSON.stringify(rows, null, 2)
        : prefix('0 rows.'));
      return { action: 'ledger-sql', rows };
    }

    // --- projects overview ----------------------------------------------
    if (values.projects) {
      const rows = l.projects();
      const human = rows.length
        ? table(rows, [
            { key: 'events', title: 'events' },
            { key: 'tasks', title: 'tasks' },
            { key: 'last', title: 'last', fmt: v => (v || '').slice(0, 19) },
            { key: 'project', title: 'project', fmt: v => shortPath(v, 60) }
          ])
        : prefix('No activity recorded yet.');
      output({ action: 'ledger-projects', backend: l.backend, projects: rows }, human);
      return { action: 'ledger-projects', projects: rows };
    }

    // --- single task: digest + timeline ---------------------------------
    if (taskNum) {
      const digest = resume(l, scope, taskNum);
      const timeline = l.timeline(scope, taskNum);
      const lines = [prefix(`Ledger: ${l.backend}  |  project: ${shortPath(scopeKey, 60)}`), '', renderDigest(digest) || prefix(`No activity for task #${taskNum}.`)];
      if (timeline.length) {
        lines.push('', prefix('Timeline:'));
        lines.push(table(timeline, [
          { key: 'ts', title: 'time', fmt: hhmmss },
          { key: 'agent', title: 'agent' },
          { key: 'step', title: 'step' },
          { key: 'action', title: 'action' },
          { key: 'status', title: 'status' },
          { key: 'files', title: 'files', fmt: v => (v || []).join(', ') }
        ]));
      }
      output({ action: 'ledger-task', task: taskNum, digest, timeline }, lines.join('\n'));
      return { action: 'ledger-task', task: taskNum, digest };
    }

    // --- artifacts ------------------------------------------------------
    if (values.artifacts) {
      const tasks = l.activeTasks(scope);
      const rows = [];
      for (const t of tasks) for (const a of l.artifacts(scope, t)) rows.push({ task: t, ...a });
      const human = rows.length
        ? table(rows, [
            { key: 'task', title: 'task' },
            { key: 'kind', title: 'kind' },
            { key: 'digest', title: 'digest' },
            { key: 'path', title: 'path', fmt: v => shortPath(v, 50) }
          ])
        : prefix('No artifacts recorded for this project yet.');
      output({ action: 'ledger-artifacts', artifacts: rows }, human);
      return { action: 'ledger-artifacts', artifacts: rows };
    }

    // --- recent activity ------------------------------------------------
    if (values.recent) {
      const rows = l.recent(scope, limit);
      const human = rows.length
        ? table(rows, [
            { key: 'ts', title: 'time', fmt: hhmmss },
            { key: 'task', title: 'task' },
            { key: 'agent', title: 'agent' },
            { key: 'step', title: 'step' },
            { key: 'action', title: 'action' },
            { key: 'status', title: 'status' }
          ])
        : prefix('No activity recorded yet.');
      const head = prefix(`Recent activity (${rows.length})  |  ${scope ? 'project: ' + shortPath(scopeKey, 50) : 'ALL projects'}  |  backend: ${l.backend}`);
      output({ action: 'ledger-recent', scope: scopeKey, recent: rows }, head + '\n' + human);
      return { action: 'ledger-recent', recent: rows };
    }

    // --- default: overview ----------------------------------------------
    const counts = l.counts();
    const active = scope ? l.activeTasks(scope) : [];
    const lines = [
      prefix(`Activity Ledger`),
      prefix(`  backend:   ${l.backend}`),
      prefix(`  location:  ${l.location}`),
      prefix(`  totals:    ${counts.activity} events, ${counts.artifacts} artifacts, ${counts.projects} project(s)`),
      prefix(`  project:   ${shortPath(scopeKey, 60)}`)
    ];
    if (active.length) {
      lines.push('', prefix('Tasks in this project:'));
      for (const t of active) {
        const d = resume(l, scope, t);
        lines.push(prefix(`  #${t}  last: ${d.lastStep || '?'}  (${d.events} events${d.failures.length ? `, ${d.failures.length} open failure(s)` : ''})`));
      }
    } else {
      lines.push('', prefix('No tasks recorded for this project. Try: devcortex ledger --projects'));
    }
    lines.push('', prefix('More: --recent [N] | --task N | --artifacts | --projects | --all | --sql "SELECT ..."'));
    output({ action: 'ledger-overview', backend: l.backend, location: l.location, counts, project: scopeKey, tasks: active }, lines.join('\n'));
    return { action: 'ledger-overview', counts, tasks: active };
  } finally {
    try { l.close(); } catch { /* ignore */ }
  }
}

module.exports = { run };
