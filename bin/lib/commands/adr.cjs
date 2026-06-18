'use strict';

const path = require('node:path');
const { output, error, success } = require('../core.cjs');
const { createADR, listADRs, searchADRs } = require('../adr.cjs');

/**
 * Parse --key value pairs from args array.
 * @param {string[]} args
 * @returns {object} Parsed key-value pairs
 */
function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--') && i + 1 < args.length) {
      const key = args[i].slice(2);
      flags[key] = args[i + 1];
      i++;
    }
  }
  return flags;
}

/**
 * Show ADR command usage.
 */
function showUsage() {
  const text = [
    'Usage: devcortex adr <subcommand> [options]',
    '',
    'Subcommands:',
    '  create              Create a new Architecture Decision Record',
    '    --title <text>      Decision title (required)',
    '    --context <text>    Why this decision came up',
    '    --decision <text>   What was chosen',
    '    --alternatives <t>  What was rejected',
    '    --consequences <t>  Impact of the decision',
    '    --phase <n>         Phase number',
    '    --plan <n>          Plan number',
    '',
    '  list [--phase <n>]  List all ADRs (optionally filtered by phase)',
    '',
    '  search <keyword>    Search ADR content by keyword'
  ].join('\n');
  console.log(text);
}

/**
 * Run the ADR command.
 * @param {string[]} args - Command arguments
 * @param {object} opts
 * @param {string} opts.devcortexDir - Path to .devcortex/ directory
 */
function run(args = [], opts = {}) {
  const devcortexDir = opts && opts.devcortexDir
    ? opts.devcortexDir
    : path.join(process.cwd(), '.devcortex');

  const subcommand = args && args[0];

  if (!subcommand || subcommand === 'help') {
    showUsage();
    return;
  }

  switch (subcommand) {
    case 'create': {
      const flags = parseFlags(args.slice(1));
      if (!flags.title) {
        error('--title is required for adr create');
        return;
      }
      const result = createADR(devcortexDir, {
        title: flags.title,
        context: flags.context || '',
        decision: flags.decision || '',
        alternatives: flags.alternatives || '',
        consequences: flags.consequences || '',
        phase: flags.phase || '',
        plan: flags.plan || '',
        deciders: flags.deciders || 'agent'
      });
      output(result, `Created ${result.id} at ${result.path}`);
      break;
    }

    case 'list': {
      const flags = parseFlags(args.slice(1));
      const adrs = listADRs(devcortexDir, flags.phase ? { phase: flags.phase } : undefined);
      if (adrs.length === 0) {
        output({ adrs: [] }, 'No ADRs found.');
        return;
      }
      const lines = adrs.map(a =>
        `${String(a.id).padStart(3, '0')}  ${a.status.padEnd(12)} ${a.title}`
      );
      output({ adrs }, lines.join('\n'));
      break;
    }

    case 'search': {
      const keyword = args[1];
      if (!keyword) {
        error('Usage: devcortex adr search <keyword>');
        return;
      }
      const results = searchADRs(devcortexDir, keyword);
      if (results.length === 0) {
        output({ results: [] }, `No ADRs matching "${keyword}".`);
        return;
      }
      const lines = results.map(a =>
        `${String(a.id).padStart(3, '0')}  ${a.status.padEnd(12)} ${a.title}`
      );
      output({ results }, lines.join('\n'));
      break;
    }

    default:
      error(`Unknown adr subcommand: '${subcommand}'. Use: create, list, search`);
      showUsage();
      break;
  }
}

module.exports = { run };
