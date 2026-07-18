'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { output } = require('../core.cjs');
const { resolveDevcortexDir } = require('../home.cjs');
const { readRecentAlerts, recordAlert } = require('../alerts.cjs');
const { desktopNotify } = require('../notify.cjs');

// `devcortex brief` — a morning digest assembled entirely from CACHED data
// (recent alerts, the activity ledger, synced integrations). No network; runs
// anywhere. With --alert it also fires a one-line desktop notification, so an
// 8am routine can ping you a summary.

function hhmm(ts) { return ts && ts.length >= 16 ? ts.slice(0, 16).replace('T', ' ') : (ts || ''); }
function itemLabel(it) {
  if (!it || typeof it !== 'object') return String(it);
  return it.title || it.subject || it.key || it.id || JSON.stringify(it).slice(0, 60);
}

async function run(args = [], opts = {}) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: 'string' },
      limit: { type: 'string' },
      alert: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const devcortexDir = resolveDevcortexDir(opts.devcortexDir);
  const projectPath = values.project ? path.resolve(values.project) : process.cwd();
  const limit = values.limit ? Math.max(1, parseInt(values.limit, 10) || 8) : 8;

  const alerts = readRecentAlerts(devcortexDir, 5);

  let activity = [];
  try {
    const { openLedger } = require('../ledger.cjs');
    const l = openLedger();
    try { activity = l.recent(projectPath, limit) || []; } finally { l.close(); }
  } catch { /* ledger optional */ }

  let sources = [];
  try {
    const { readIntegrations } = require('../integrations.cjs');
    sources = (readIntegrations(devcortexDir).sources || []).filter(s => s.enabled || s.synced_at);
  } catch { /* integrations optional */ }

  const L = ['# Morning brief - ' + new Date().toISOString().slice(0, 10), ''];

  if (sources.length) {
    L.push('## Inbox / sources');
    for (const s of sources) {
      L.push('- ' + s.source + ': ' + (s.count || 0) + ' item(s)'
        + (s.error ? ' (error: ' + s.error + ')' : '')
        + (s.synced_at ? ' - synced ' + hhmm(s.synced_at) : ' - not synced'));
      for (const it of (s.items || []).slice(0, 3)) L.push('    - ' + itemLabel(it));
    }
    L.push('');
  }

  if (activity.length) {
    L.push('## Recent activity');
    for (const r of activity.slice(0, limit)) {
      const who = [r.agent, r.step || r.action].filter(Boolean).join(' - ');
      L.push('- [' + hhmm(r.ts) + '] ' + (who || '(activity)')
        + (r.summary ? ': ' + String(r.summary).slice(0, 120) : ''));
    }
    L.push('');
  }

  if (alerts.length) {
    L.push('## Recent alerts');
    for (const a of alerts) L.push('- [' + hhmm(a.ts) + '] ' + (a.title ? a.title + ': ' : '') + a.message);
    L.push('');
  }

  if (!sources.length && !activity.length && !alerts.length) {
    L.push('_Nothing cached yet. Sync integrations or run some work, then check back._');
  }

  const digest = L.join('\n').trim();
  const srcItems = sources.reduce((n, s) => n + (s.count || 0), 0);
  const summary = srcItems + ' source item(s), ' + activity.length + ' recent action(s), ' + alerts.length + ' alert(s)';

  if (values.alert) {
    desktopNotify('devcortex brief', summary);
    recordAlert(devcortexDir, { title: 'brief', message: summary, level: 'info', source: 'brief' });
  }

  const result = { action: 'brief', summary, sources: sources.length, activity: activity.length, alerts: alerts.length, digest };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, digest + '\n');
  return result;
}

module.exports = { run, itemLabel };
