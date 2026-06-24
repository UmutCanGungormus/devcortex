'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('../checkpoint.cjs');
const { output, error } = require('../core.cjs');

/**
 * devcortex checkpoint — human-in-the-loop gate.
 *   --ask '<json>'     Post a checkpoint and BLOCK until answered (agent use).
 *                      JSON: {"question":"...","options":["a","b"],"context":"..."}
 *                      Accepts @file.json to read the JSON from a file.
 *   --timeout <secs>   Max wait for --ask (default 1800).
 *   --detect           Print {interactive:<bool>} — the shared headless cue.
 *   --status           Print the pending checkpoint, if any.
 *   --clear            Remove any pending checkpoint + answer.
 * @param {string[]} args
 * @param {object} opts
 */
async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');

  if (args.includes('--detect')) {
    const d = cp.detect();
    output({ action: 'checkpoint-detect', ...d }, `[devcortex] interactive: ${d.interactive}`);
    return { action: 'checkpoint-detect', ...d };
  }
  if (args.includes('--status')) {
    const r = cp.readRequest(devcortexDir);
    output({ action: 'checkpoint-status', pending: r }, r ? `[devcortex] pending checkpoint: ${r.question}` : '[devcortex] no pending checkpoint');
    return { action: 'checkpoint-status', pending: r };
  }
  if (args.includes('--clear')) {
    cp.clear(devcortexDir);
    output({ action: 'checkpoint-cleared' }, '[devcortex] checkpoint cleared');
    return { action: 'checkpoint-cleared' };
  }

  const askIdx = args.indexOf('--ask');
  if (askIdx >= 0) {
    let raw = args[askIdx + 1];
    if (raw && raw[0] === '@') { try { raw = fs.readFileSync(raw.slice(1), 'utf8'); } catch { error('Cannot read --ask file'); return { action: 'error', error: 'bad-file' }; } }
    let req;
    try { req = JSON.parse(raw); } catch { error('--ask requires JSON: {"question":"...","options":[...]}'); return { action: 'error', error: 'bad-json' }; }
    if (!req || typeof req.question !== 'string') { error('--ask JSON must include a "question" string'); return { action: 'error', error: 'no-question' }; }

    const toIdx = args.indexOf('--timeout');
    const timeoutMs = toIdx >= 0 ? Math.max(10, parseInt(args[toIdx + 1], 10) || 1800) * 1000 : undefined;

    const ans = cp.ask(devcortexDir, req, { timeoutMs });
    // Emit the action on stdout (like every other branch) so a calling agent can
    // see `checkpoint-timeout` and fall back, not just a stderr line it won't parse.
    if (!ans) { output({ action: 'checkpoint-timeout' }, '[devcortex] checkpoint timed out with no answer'); return { action: 'checkpoint-timeout' }; }
    output({ action: 'checkpoint-answered', answer: ans.answer, raw: ans }, `[devcortex] checkpoint answer: ${ans.answer}`);
    return { action: 'checkpoint-answered', answer: ans.answer };
  }

  error('Usage: devcortex checkpoint --ask <json> | --detect | --status | --clear');
  return { action: 'error', error: 'usage' };
}

module.exports = { run };
