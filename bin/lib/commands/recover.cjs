'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const { output, error, success, prefix } = require('../core.cjs');
const { readState } = require('../state.cjs');
const { readLock, isLockStale } = require('../lock.cjs');
const recovery = require('../recovery.cjs');

/**
 * Recover command handler.
 * Detects and recovers from crashed/interrupted executions.
 *
 * Flags:
 *   --fix       Attempt auto-resume from last checkpoint
 *   --rollback  Revert state to pre-execution
 *   --dismiss   Clear stale lock without recovery
 *   --json      Force JSON output
 *
 * Default (no flags): check mode — show recovery briefing
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir override)
 * @returns {object} Result object
 */
async function run(args = [], opts = {}) {
  const { values } = parseArgs({
    args,
    options: {
      fix: { type: 'boolean', default: false },
      rollback: { type: 'boolean', default: false },
      dismiss: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false }
    },
    strict: false
  });

  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');

  // Validate devcortexDir exists
  const state = readState(devcortexDir);
  if (!state) {
    const result = { action: 'recover', status: 'error', message: 'No .devcortex directory or devcortex.json found' };
    if (values.json) {
      console.log(JSON.stringify(result));
    } else {
      error('No .devcortex directory found. Run `devcortex init` first.');
    }
    return result;
  }

  // Mutually exclusive flags check
  const flagCount = [values.fix, values.rollback, values.dismiss].filter(Boolean).length;
  if (flagCount > 1) {
    const result = { action: 'recover', status: 'error', message: 'Use only one of --fix, --rollback, or --dismiss' };
    if (values.json) {
      console.log(JSON.stringify(result));
    } else {
      error('Use only one of --fix, --rollback, or --dismiss.');
    }
    return result;
  }

  // Dismiss mode: clear stale lock without recovery
  if (values.dismiss) {
    const result = recovery.recover(devcortexDir, { dismiss: true });
    const resultObj = { action: 'recover', status: result.recovered ? 'dismissed' : 'no-action', ...result };

    if (values.json) {
      console.log(JSON.stringify(resultObj, null, 2));
    } else if (result.recovered) {
      success('Stale lock dismissed. No state changes made.');
    } else {
      output(resultObj, prefix(result.briefing));
    }
    return resultObj;
  }

  // Fix mode: auto-resume recovery
  if (values.fix) {
    const result = recovery.recover(devcortexDir, { fix: true });
    const resultObj = { action: 'recover', status: result.recovered ? 'fixed' : 'no-action', ...result };

    if (values.json) {
      console.log(JSON.stringify(resultObj, null, 2));
    } else if (result.recovered) {
      // Show briefing then success
      console.log('');
      console.log(result.briefing);
      console.log('');
      success(`Recovery complete. ${result.nextAction}`);
      if (result.result?.changes) {
        for (const change of result.result.changes) {
          console.log(prefix(`  - ${change}`));
        }
      }
    } else {
      error('Recovery failed: auto-resume could not repair the state. Try: devcortex recover --rollback');
      output(resultObj, prefix(result.briefing));
    }
    return resultObj;
  }

  // Rollback mode: revert state
  if (values.rollback) {
    const result = recovery.recover(devcortexDir, { rollback: true });
    const resultObj = { action: 'recover', status: result.recovered ? 'rolled-back' : 'no-action', ...result };

    if (values.json) {
      console.log(JSON.stringify(resultObj, null, 2));
    } else if (result.recovered) {
      console.log('');
      console.log(result.briefing);
      console.log('');
      success(`Rollback complete. ${result.nextAction}`);
      if (result.result?.changes) {
        for (const change of result.result.changes) {
          console.log(prefix(`  - ${change}`));
        }
      }
    } else {
      output(resultObj, prefix(result.briefing));
    }
    return resultObj;
  }

  // Default: check mode — show briefing without making changes
  const result = recovery.recover(devcortexDir, {});
  const resultObj = { action: 'recover', status: result.mode, ...result };

  if (values.json) {
    console.log(JSON.stringify(resultObj, null, 2));
  } else {
    console.log('');
    console.log(result.briefing);
    console.log('');

    if (result.mode === 'clean' || result.mode === 'active' || result.mode === 'none') {
      success(result.briefing);
    } else {
      // There is something to recover
      const recommendation = result.result?.recommended;
      if (recommendation === 'auto-resume') {
        console.log(prefix('Suggested: devcortex recover --fix'));
      } else if (recommendation === 'rollback') {
        console.log(prefix('Suggested: devcortex recover --rollback'));
      } else {
        console.log(prefix('Review the briefing above and choose: --fix, --rollback, or --dismiss'));
      }
    }
  }

  return resultObj;
}

module.exports = { run };
