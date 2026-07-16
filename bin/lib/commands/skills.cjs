'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const { getConfig } = require('../config.cjs');
const { getDetectedFramework } = require('../stack-expert.cjs');
const { mineSkillsFromExperience, renderSkillCandidatesDoc, writeMinedSkills } = require('../skill-generator.cjs');

// `devcortex skills mine` — the experience-learning counterpart to init's static
// stack-command scaffolding. Reads the activity ledger + error history and
// surfaces recurring, mostly-successful workflows as candidate skills. Writes a
// review doc by default; only promotes to real slash-commands when
// skills.auto_mine is enabled (or --write is passed).

const USAGE = [
  'Usage: devcortex skills <mine> [options]',
  '',
  'Subcommands:',
  '  mine   Mine recurring workflows from the activity ledger',
  '',
  'Options (mine):',
  '  --write            Force-write candidates as /stack:learned-* commands',
  '  --min <n>          Min occurrences to qualify (default 3)',
  '  --json             Machine-readable output'
].join('\n');

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const cwd = path.dirname(devcortexDir);
  const sub = args[0];

  if (!sub || sub === '--help' || sub === 'help') {
    output({ action: 'skills-help', usage: USAGE }, prefix(USAGE));
    return { action: 'skills-help' };
  }

  if (sub !== 'mine') {
    error(`Unknown skills subcommand: '${sub}'`);
    output({ action: 'skills-help', usage: USAGE }, prefix(USAGE));
    return { action: 'error', error: 'unknown-subcommand' };
  }

  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      write: { type: 'boolean', default: false },
      min: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  const framework = getDetectedFramework(devcortexDir);
  const mineResult = mineSkillsFromExperience(devcortexDir, {
    projectPath: cwd,
    framework,
    minOccurrences: values.min ? parseInt(values.min, 10) : 3
  });

  const autoMine = getConfig(devcortexDir, 'skills.auto_mine') === true;
  const shouldWrite = values.write || autoMine;

  let written = { generated: [] };
  let candidatesPath = null;

  if (shouldWrite) {
    written = writeMinedSkills(cwd, mineResult);
  } else {
    // Suggestion mode: write the review doc into .devcortex/
    candidatesPath = path.join(devcortexDir, 'skill-candidates.md');
    try {
      fs.writeFileSync(candidatesPath, renderSkillCandidatesDoc(mineResult), 'utf8');
    } catch (e) {
      error(`Failed to write skill candidates: ${e.message}`);
      return { action: 'error', error: 'write-failed' };
    }
  }

  const result = {
    action: 'skills-mine',
    scanned: mineResult.scanned,
    candidates: mineResult.candidates.length,
    mode: shouldWrite ? 'write' : 'suggest',
    generated: written.generated,
    candidatesPath
  };

  if (values.json) {
    output(result, JSON.stringify(result, null, 2));
    return result;
  }

  const lines = [
    prefix(`Scanned ${mineResult.scanned} ledger rows; found ${mineResult.candidates.length} candidate workflow(s).`)
  ];
  if (shouldWrite) {
    lines.push(prefix(written.generated.length
      ? `Wrote ${written.generated.length} learned command(s): ${written.generated.join(', ')}`
      : 'No candidates met the threshold — nothing written.'));
  } else {
    lines.push(prefix(`Suggestions written to ${candidatesPath}`));
    lines.push(prefix('Review them, then re-run with --write (or set skills.auto_mine=true) to promote.'));
  }
  output(result, lines.join('\n'));
  return result;
}

module.exports = { run };
