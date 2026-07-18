'use strict';

const { parseArgs } = require('node:util');
const { output, error } = require('../core.cjs');
const { resolveDevcortexDir } = require('../home.cjs');
const { desktopNotify } = require('../notify.cjs');
const { recordAlert } = require('../alerts.cjs');

const LEVELS = ['info', 'warn', 'urgent'];
const USAGE = 'devcortex alert "<message>" [--title <t>] [--level info|warn|urgent] [--no-desktop] [--json]';

async function run(args = [], opts = {}) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      title: { type: 'string' },
      level: { type: 'string' },
      'no-desktop': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });
  const message = positionals.join(' ').trim();
  if (!message) { error('Usage: ' + USAGE); return { action: 'error', error: 'no-message' }; }
  const title = (values.title || 'devcortex').trim() || 'devcortex';
  const level = LEVELS.includes(values.level) ? values.level : 'info';
  const devcortexDir = resolveDevcortexDir(opts.devcortexDir);
  const desktop = values['no-desktop'] ? 'skipped' : desktopNotify(title, message).method;
  recordAlert(devcortexDir, { title, message, level, source: 'alert' });
  const tag = level === 'urgent' ? '[!]' : '[*]';
  const result = { action: 'alert-fired', title, message, level, desktop };
  if (values.json) { output(result, JSON.stringify(result, null, 2)); return result; }
  output(result, `[devcortex] ${tag} ${title}: ${message}`);
  return result;
}

module.exports = { run };
