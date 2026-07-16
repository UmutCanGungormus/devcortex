'use strict';

const { parseArgs } = require('node:util');
const { output, error, prefix } = require('../core.cjs');
const {
  readMemory,
  recordDecision,
  recordEntity,
  recordPattern,
  buildMemoryContext
} = require('../session-memory.cjs');

// CLI surface over session-memory.cjs — the persistent per-project learning
// store (decisions / entities / patterns). Agents (executor, reviewer) call
// these subcommands over Bash to write back what they learned; the same store
// is read back into plan/execute/review prompts via buildMemoryContext().
// No business logic lives here — this is a thin wrapper so the store, which
// used to be dead code, is reachable from the agent loop.

const USAGE = [
  'Usage: devcortex memory <subcommand> [options]',
  '',
  'Subcommands:',
  '  record-decision   --context <c> --decision <d> --rationale <r> [--phase <n>]',
  '  record-entity     --name <n> --type <t> --description <d> [--location <l>]',
  '  record-pattern    --pattern <p> [--description <d>]',
  '  show              [--json]   Print the current memory (context digest)',
  '  clear             --confirm  Wipe the session memory store'
].join('\n');

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || require('node:path').join(process.cwd(), '.devcortex');
  const sub = args[0];

  if (!sub || sub === '--help' || sub === 'help') {
    output({ action: 'memory-help', usage: USAGE }, prefix(USAGE));
    return { action: 'memory-help' };
  }

  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      context: { type: 'string' },
      decision: { type: 'string' },
      rationale: { type: 'string' },
      name: { type: 'string' },
      type: { type: 'string' },
      location: { type: 'string' },
      description: { type: 'string' },
      pattern: { type: 'string' },
      phase: { type: 'string' },
      json: { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false }
    },
    strict: false,
    allowPositionals: true
  });

  switch (sub) {
    case 'record-decision': {
      if (!values.context || !values.decision) {
        error('record-decision requires --context and --decision');
        return { action: 'error', error: 'missing-args' };
      }
      recordDecision(devcortexDir, {
        context: values.context,
        decision: values.decision,
        rationale: values.rationale || '',
        phase: values.phase ? parseInt(values.phase, 10) : undefined
      });
      output({ action: 'memory-recorded', kind: 'decision' },
        prefix(`Recorded decision: ${values.decision}`));
      return { action: 'memory-recorded', kind: 'decision' };
    }

    case 'record-entity': {
      if (!values.name || !values.type) {
        error('record-entity requires --name and --type');
        return { action: 'error', error: 'missing-args' };
      }
      recordEntity(devcortexDir, {
        name: values.name,
        type: values.type,
        location: values.location,
        description: values.description || ''
      });
      output({ action: 'memory-recorded', kind: 'entity' },
        prefix(`Recorded entity: ${values.name} (${values.type})`));
      return { action: 'memory-recorded', kind: 'entity' };
    }

    case 'record-pattern': {
      if (!values.pattern && !values.description) {
        error('record-pattern requires --pattern or --description');
        return { action: 'error', error: 'missing-args' };
      }
      recordPattern(devcortexDir, {
        pattern: values.pattern,
        description: values.description
      });
      output({ action: 'memory-recorded', kind: 'pattern' },
        prefix(`Recorded pattern: ${values.pattern || values.description}`));
      return { action: 'memory-recorded', kind: 'pattern' };
    }

    case 'show': {
      const memory = readMemory(devcortexDir);
      if (values.json) {
        output({ action: 'memory-show', memory }, JSON.stringify(memory, null, 2));
        return { action: 'memory-show', memory };
      }
      const digest = buildMemoryContext(devcortexDir);
      const counts = `${memory.decisions.length} decisions, ${memory.entities.length} entities, ${memory.patterns.length} patterns`;
      const human = digest
        ? prefix(counts) + '\n\n' + digest
        : prefix('Session memory is empty.');
      output({ action: 'memory-show', memory }, human);
      return { action: 'memory-show', memory };
    }

    case 'clear': {
      if (!values.confirm) {
        error('Refusing to clear memory without --confirm');
        return { action: 'error', error: 'not-confirmed' };
      }
      const { writeMemory } = require('../session-memory.cjs');
      writeMemory(devcortexDir, { decisions: [], entities: [], patterns: [], adrs: [], version: 1, _nextId: { dec: 1, ent: 1, pat: 1 } });
      output({ action: 'memory-cleared' }, prefix('Session memory cleared.'));
      return { action: 'memory-cleared' };
    }

    default:
      error(`Unknown memory subcommand: '${sub}'`);
      output({ action: 'memory-help', usage: USAGE }, prefix(USAGE));
      return { action: 'error', error: 'unknown-subcommand' };
  }
}

module.exports = { run };
