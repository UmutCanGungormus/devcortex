'use strict';

const path = require('node:path');
const { readState, writeState } = require('../state.cjs');
const { clearStaleLock, isLocked } = require('../lock.cjs');
const cp = require('../checkpoint.cjs');
const { output, error } = require('../core.cjs');

// devcortex session — manage the live-session markers the dashboard derives
// "active / awaiting" from. This does NOT kill an external agent process (the
// dashboard cannot reach it); it only resets local state so the project reads
// as idle: clear the lock, stop auto, drop any pending checkpoint, and demote a
// running phase to 'planned' (the phase status is what lights the live dot).

const RUNNING = ['executing', 'planning', 'discussing', 'reviewing', 'verifying'];

async function run(args = [], opts = {}) {
  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');

  if (args.includes('--close')) {
    const cleared = { lock: false, auto: false, checkpoint: false, phase: null };

    if (isLocked(devcortexDir)) { clearStaleLock(devcortexDir); cleared.lock = true; }

    const state = readState(devcortexDir);
    if (state) {
      if (state.auto && state.auto.active) { state.auto.active = false; cleared.auto = true; }
      const ph = state.phase;
      if (ph && RUNNING.includes(String(ph.status))) {
        cleared.phase = `${ph.status} -> planned`;
        ph.status = 'planned';
        // Keep the roadmap entry for the current phase in sync with the demotion.
        const entry = Array.isArray(ph.phases) ? ph.phases.find(p => p.number === ph.current) : null;
        if (entry && RUNNING.includes(String(entry.status))) entry.status = 'planned';
      }
      writeState(devcortexDir, state);
    }

    if (cp.readRequest(devcortexDir)) { cp.clear(devcortexDir); cleared.checkpoint = true; }

    output({ action: 'session-closed', cleared },
      `[devcortex] session closed — lock:${cleared.lock} auto:${cleared.auto} checkpoint:${cleared.checkpoint}${cleared.phase ? ' phase:' + cleared.phase : ''}`);
    return { action: 'session-closed', cleared };
  }

  error('Usage: devcortex session --close');
  return { action: 'error', error: 'usage' };
}

module.exports = { run };
