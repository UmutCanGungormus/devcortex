'use strict';

const { FatalError, RecoverableError, ERROR_CODES } = require('./errors.cjs');
const { VALID_PHASE_STATUSES } = require('./state-defaults.cjs');

/**
 * Valid state transitions. Each key maps to an array of allowed next statuses.
 * Recovery paths are included to support crash recovery and manual intervention.
 */
const VALID_TRANSITIONS = {
  'initialized': ['pending', 'discussing', 'discussed', 'researching', 'planning', 'mapped', 'ready', 'paused'],
  'pending':     ['discussing', 'discussed', 'researching', 'planning', 'mapped', 'ready', 'paused'],
  'mapped':      ['pending', 'discussing', 'researching', 'planning', 'ready', 'paused'],
  'ready':       ['discussing', 'discussed', 'researching', 'planning', 'paused'],
  'discussing':  ['discussed', 'researching', 'planning', 'paused'],
  'discussed':   ['discussing', 'researching', 'planning', 'planned', 'paused'],
  'researching': ['planning', 'planned', 'discussing', 'paused'],
  'planning':    ['planned', 'executing', 'paused'],
  'planned':     ['executing', 'executed', 'planning', 'paused'],
  'executing':   ['executed', 'partial', 'failed', 'planned', 'planning', 'paused'],
  'executed':    ['reviewing', 'planned', 'paused'],
  'reviewing':   ['reviewed', 'review-failed', 'paused'],
  'reviewed':    ['verifying', 'reviewing', 'paused'],
  'review-failed': ['executing', 'reviewing', 'planned', 'paused'],
  'verifying':   ['verified', 'verification-failed', 'reviewed', 'executing', 'paused'],
  'verified':    ['complete', 'paused'],
  'verification-failed': ['executing', 'verifying', 'planned', 'paused'],
  'partial':     ['executing', 'planned', 'paused'],
  'failed':      ['planned', 'pending', 'executing', 'paused'],
  'paused':      ['initialized', 'pending', 'mapped', 'ready', 'discussing', 'discussed', 'researching', 'planning', 'planned', 'executing', 'executed', 'partial', 'failed', 'reviewing', 'reviewed', 'review-failed', 'verifying', 'verified', 'verification-failed', 'complete', 'completed'],
  'complete':    ['pending', 'paused'],
  'completed':   ['pending', 'paused']
};

/**
 * Sync phase status for a specific target phase.
 * @param {object} state - devcortex.json state object
 * @param {string} newStatus - New status value
 * @param {number} targetPhase - Which phase to update (required)
 * @param {object} [opts] - Options
 * @param {boolean} [opts.force=false] - If true, skip transition validation
 */
function syncPhaseStatus(state, newStatus, targetPhase, opts = {}) {
  const { force = false } = opts;

  if (targetPhase === undefined || targetPhase === null || typeof targetPhase !== 'number' || isNaN(targetPhase)) {
    throw new FatalError('syncPhaseStatus requires a valid numeric targetPhase argument', {
      code: ERROR_CODES.COMMAND_INVALID_ARGS,
      context: { targetPhase, newStatus },
    });
  }
  if (!VALID_PHASE_STATUSES.includes(newStatus)) {
    throw new RecoverableError(`Invalid phase status: '${newStatus}'. Valid: ${VALID_PHASE_STATUSES.join(', ')}`, {
      code: ERROR_CODES.PHASE_INVALID_STATUS,
      context: { newStatus, validStatuses: VALID_PHASE_STATUSES },
    });
  }

  const isCurrentPhase = targetPhase === state.phase.current;

  // Validate transition for current phase
  if (isCurrentPhase && force) {
    const currentStatus = state.phase.status || 'initialized';
    if (currentStatus !== newStatus) {
      const allowed = VALID_TRANSITIONS[currentStatus];
      if (allowed && !allowed.includes(newStatus)) {
        process.stderr.write(`[devcortex] Force override: '${currentStatus}' -> '${newStatus}' for phase ${targetPhase}\n`);
      }
    }
  }
  if (isCurrentPhase && !force) {
    const currentStatus = state.phase.status || 'initialized';
    if (currentStatus !== newStatus) {
      const allowed = VALID_TRANSITIONS[currentStatus];
      if (allowed && !allowed.includes(newStatus)) {
        throw new FatalError(
          `Blocked state transition: '${currentStatus}' -> '${newStatus}' for phase ${targetPhase}. ` +
          `This transition is not allowed and could cause data loss.`,
          {
            code: ERROR_CODES.STATE_REGRESSION,
            recovery: `Use --force flag to override, or run: devcortex recover --phase ${targetPhase}`,
            context: { currentStatus, newStatus, targetPhase, allowedTransitions: allowed },
          }
        );
      }
    }
  }

  // Validate transition for non-current phases
  if (!isCurrentPhase && force) {
    const phaseEntry = Array.isArray(state.phase.phases) ? state.phase.phases.find(p => p.number === targetPhase) : null;
    if (phaseEntry) {
      const currentStatus = phaseEntry.status || 'initialized';
      if (currentStatus !== newStatus) {
        const allowed = VALID_TRANSITIONS[currentStatus];
        if (allowed && !allowed.includes(newStatus)) {
          process.stderr.write(`[devcortex] Force override: '${currentStatus}' -> '${newStatus}' for phase ${targetPhase}\n`);
        }
      }
    }
  }
  if (!isCurrentPhase && !force) {
    const phaseEntry = Array.isArray(state.phase.phases) ? state.phase.phases.find(p => p.number === targetPhase) : null;
    if (phaseEntry) {
      const currentStatus = phaseEntry.status || 'initialized';
      if (currentStatus !== newStatus) {
        const allowed = VALID_TRANSITIONS[currentStatus];
        if (allowed && !allowed.includes(newStatus)) {
          throw new FatalError(
            `Blocked state transition: '${currentStatus}' -> '${newStatus}' for phase ${targetPhase}.`,
            { code: ERROR_CODES.STATE_REGRESSION, recovery: `Use --force flag to override`, context: { currentStatus, newStatus, targetPhase } }
          );
        }
      }
    }
  }

  // Update top-level status only for current phase
  if (isCurrentPhase) {
    const clearTimerStatuses = [
      'initialized', 'mapped', 'pending', 'ready', 'discussing', 'discussed',
      'researching', 'planning', 'planned', 'reviewing', 'reviewed', 'review-failed',
      'verified', 'verification-failed', 'complete', 'completed',
      'failed', 'partial'
    ];
    if (clearTimerStatuses.includes(newStatus)) {
      state.phase.execution_started_at = null;
    }
    state.phase.status = newStatus;
  }

  // Per-phase array always updates the correct target
  if (Array.isArray(state.phase.phases) && targetPhase > 0) {
    const idx = state.phase.phases.findIndex(p => p.number === targetPhase);
    if (idx >= 0) {
      state.phase.phases[idx].status = newStatus;
    }
  }
}

/**
 * Check if a target phase can be operated on.
 * @param {object} state - devcortex.json state object
 * @param {number} targetPhase - Phase number to check
 * @returns {string|null} Error message or null if OK
 */
function validatePhaseOrder(state, targetPhase) {
  if (!Array.isArray(state.phase?.phases) || targetPhase <= 1) return null;

  for (const p of state.phase.phases) {
    if (p.number >= targetPhase) break;
    const s = (p.status || '').toLowerCase();
    if (s !== 'complete' && s !== 'completed') {
      return `Phase ${p.number} (${p.name || 'unnamed'}) must be completed before working on Phase ${targetPhase}. Current status: "${p.status}".`;
    }
  }
  return null;
}

module.exports = { syncPhaseStatus, validatePhaseOrder, VALID_TRANSITIONS, VALID_PHASE_STATUSES };
