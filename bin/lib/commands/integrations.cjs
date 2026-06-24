'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const { SOURCES, writeSource, readIntegrations } = require('../integrations.cjs');

// `devcortex integrations` — the write/read seam between a Claude session (which
// holds the MCP connections) and the dashboard (which renders cached snapshots).
// The integrations skill calls Jira/Figma over MCP, then pipes normalized items
// here. This command never touches the network — it only validates + persists.

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

function formatShow(snap) {
  const lines = [];
  for (const s of snap.sources) {
    if (!s.synced_at && !s.count) { lines.push(prefix(`${s.source}: (never synced)`)); continue; }
    const when = s.synced_at ? new Date(s.synced_at).toLocaleString() : '—';
    lines.push(prefix(`${s.source}: ${s.count} item(s) · mode=${s.mode || '?'} · synced ${when}${s.error ? ' · ERROR: ' + s.error : ''}`));
    for (const it of s.items.slice(0, 10)) {
      lines.push(prefix(`  • ${it.key}  ${it.title}${it.status ? '  [' + it.status + ']' : ''}`));
    }
  }
  return lines.join('\n');
}

async function run(args = [], ctx = {}) {
  const devcortexDir = ctx.devcortexDir;
  const hasSub = args[0] && !args[0].startsWith('-');
  const sub = hasSub ? args[0] : 'show';
  const rest = hasSub ? args.slice(1) : args;

  let values;
  try {
    ({ values } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        source: { type: 'string' },
        file: { type: 'string' },
        query: { type: 'string' },
        mode: { type: 'string' },
        json: { type: 'boolean', default: false }
      }
    }));
  } catch (e) {
    error(e.message);
    return { action: 'error' };
  }

  if (sub === 'show') {
    const snap = readIntegrations(devcortexDir);
    return output(snap, formatShow(snap));
  }

  if (sub === 'sync') {
    if (!SOURCES.includes(values.source)) {
      error(`integrations sync requires --source <${SOURCES.join('|')}>`);
      return { action: 'error' };
    }
    const raw = values.file ? safeReadFile(values.file) : readStdin();
    if (raw == null) { error(`cannot read --file ${values.file}`); return { action: 'error' }; }
    let parsed;
    try { parsed = JSON.parse(raw || '[]'); } catch (e) { error('invalid JSON input: ' + e.message); return { action: 'error' }; }
    // Accept either a bare array of items or an envelope { items, query, mode, error }.
    const envelope = Array.isArray(parsed) ? { items: parsed } : (parsed || {});
    const rec = writeSource(devcortexDir, values.source, {
      items: envelope.items,
      query: values.query || envelope.query || null,
      mode: values.mode || envelope.mode || null,
      error: envelope.error || null
    });
    return output(rec, `[devcortex] synced ${rec.count} ${values.source} item(s) → .devcortex/integrations/${values.source}.json`);
  }

  if (sub === 'clear') {
    if (!SOURCES.includes(values.source)) {
      error(`integrations clear requires --source <${SOURCES.join('|')}>`);
      return { action: 'error' };
    }
    const { sourceFile } = require('../integrations.cjs');
    try { fs.unlinkSync(sourceFile(devcortexDir, values.source)); } catch { /* already gone */ }
    return output({ cleared: values.source }, `[devcortex] cleared ${values.source} snapshot`);
  }

  error(`Unknown integrations subcommand: '${sub}'. Use: show | sync | clear`);
  return { action: 'error' };
}

function safeReadFile(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

module.exports = { run };
