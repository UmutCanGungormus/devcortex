'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readLock, isLockStale, clearStaleLock } = require('./lock.cjs');
const { readLog } = require('./logger.cjs');
const { readState, writeState, VALID_PHASE_STATUSES, syncPhaseStatus } = require('./state.cjs');
const { padPhaseNumber, isPhaseComplete } = require('./phase-utils.cjs');

/**
 * Analyze the JSONL execution log for a crashed phase.
 * Finds the last successful checkpoint and what was in progress.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} staleLock - The stale lock data (contains phase info)
 * @returns {{ lastEvent: object|null, completedTasks: string[], inProgressTask: string|null, events: object[], phaseNumber: number }}
 */
function analyzeLog(devcortexDir, staleLock) {
  const phaseNumber = staleLock?.phase || 0;
  if (!phaseNumber) {
    return { lastEvent: null, completedTasks: [], inProgressTask: null, events: [], phaseNumber: 0 };
  }

  const events = readLog(devcortexDir, phaseNumber);
  if (events.length === 0) {
    return { lastEvent: null, completedTasks: [], inProgressTask: null, events, phaseNumber };
  }

  const completedTasks = [];
  let inProgressTask = null;
  let lastEvent = null;

  for (const event of events) {
    lastEvent = event;

    // A passed spot-check means that plan was completed successfully
    if (event.type === 'spot-check' && event.passed && event.plan) {
      completedTasks.push(event.plan);
      if (inProgressTask === event.plan) {
        inProgressTask = null;
      }
    }

    // A spawn marks a task as in-progress
    if (event.type === 'spawn' && event.agent === 'executor' && event.plan) {
      inProgressTask = event.plan;
    }

    // A completed event also counts
    if (event.type === 'complete' && event.plan) {
      completedTasks.push(event.plan);
      if (inProgressTask === event.plan) {
        inProgressTask = null;
      }
    }
  }

  return { lastEvent, completedTasks, inProgressTask, events, phaseNumber };
}

/**
 * Verify consistency between devcortex.json state and actual disk artifacts.
 * Cross-references phase status with PLAN and SUMMARY files on disk.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} state - Parsed devcortex.json state
 * @returns {{ consistent: boolean, issues: Array<{ type: string, description: string, fix: string }> }}
 */
function verifyStateConsistency(devcortexDir, state) {
  const issues = [];
  const phase = state.phase || {};
  const phaseNumber = phase.current || 0;

  if (phaseNumber === 0) {
    return { consistent: true, issues };
  }

  // Check: phases directory exists
  const phasesDir = path.join(devcortexDir, 'phases');
  if (!fs.existsSync(phasesDir)) {
    if (phase.status === 'executing' || phase.status === 'planned') {
      issues.push({
        type: 'missing-dir',
        description: `State says phase ${phaseNumber} is "${phase.status}" but phases/ directory does not exist`,
        fix: 'Reset phase status to "initialized"'
      });
    }
    return { consistent: issues.length === 0, issues };
  }

  // Find the current phase directory
  const padded = padPhaseNumber(phaseNumber);
  const phaseDirs = fs.readdirSync(phasesDir).filter(d => d.startsWith(padded + '-'));
  const phaseDir = phaseDirs.length > 0 ? path.join(phasesDir, phaseDirs[0]) : null;

  // Check: phase dir exists when status implies it should
  if (!phaseDir && (phase.status === 'executing' || phase.status === 'planned')) {
    issues.push({
      type: 'missing-phase-dir',
      description: `State says phase ${phaseNumber} is "${phase.status}" but no phase directory found`,
      fix: 'Reset phase status to "initialized"'
    });
  }

  if (phaseDir) {
    // Check: PLAN files exist when status is "executing"
    if (phase.status === 'executing') {
      const planFiles = fs.existsSync(phaseDir)
        ? fs.readdirSync(phaseDir).filter(f => f.startsWith('PLAN'))
        : [];
      if (planFiles.length === 0) {
        issues.push({
          type: 'missing-plans',
          description: `Phase ${phaseNumber} is "executing" but no PLAN files found in ${phaseDirs[0]}`,
          fix: 'Revert status to "planned" to re-generate execution plans'
        });
      }
    }

    // Check: SUMMARY file when status is "completed"
    if (isPhaseComplete(phase.status)) {
      const summaryFiles = fs.existsSync(phaseDir)
        ? fs.readdirSync(phaseDir).filter(f => f.toUpperCase().startsWith('SUMMARY'))
        : [];
      if (summaryFiles.length === 0) {
        issues.push({
          type: 'missing-summary',
          description: `Phase ${phaseNumber} is "completed" but no SUMMARY file found`,
          fix: 'Revert status to "executing" to regenerate summary'
        });
      }
    }
  }

  // Check: phase list consistency
  if (Array.isArray(phase.phases) && phaseNumber > phase.phases.length && phase.phases.length > 0) {
    issues.push({
      type: 'phase-overflow',
      description: `Current phase ${phaseNumber} exceeds total phases defined (${phase.phases.length})`,
      fix: 'Set current phase to last valid phase number'
    });
  }

  // Check: status is a known value
  if (phase.status && !VALID_PHASE_STATUSES.includes(phase.status)) {
    issues.push({
      type: 'invalid-status',
      description: `Phase status "${phase.status}" is not a recognized value`,
      fix: 'Reset to last known valid status'
    });
  }

  return { consistent: issues.length === 0, issues };
}

/**
 * Determine the appropriate recovery mode based on analysis results.
 *
 * @param {object} logAnalysis - Output from analyzeLog()
 * @param {object} consistency - Output from verifyStateConsistency()
 * @param {object} staleLock - The stale lock data
 * @param {object} state - Current devcortex.json state
 * @returns {{ mode: 'auto-resume'|'manual-review'|'rollback', reason: string, details: object }}
 */
function determineRecoveryMode(logAnalysis, consistency, staleLock, state) {
  const autoRecover = state.workflow?.auto_recover === true;
  const hasProgress = logAnalysis.completedTasks.length > 0;

  // Rollback: no progress at all
  if (!hasProgress && logAnalysis.events.length === 0) {
    return {
      mode: 'rollback',
      reason: 'No execution progress found; nothing to resume',
      details: { completedTasks: 0, events: 0 }
    };
  }

  // Manual review: state is inconsistent
  if (!consistency.consistent) {
    return {
      mode: 'manual-review',
      reason: `State inconsistency detected: ${consistency.issues.length} issue(s)`,
      details: { issues: consistency.issues }
    };
  }

  // Manual review: auto_recover is disabled
  if (!autoRecover) {
    return {
      mode: 'manual-review',
      reason: 'Auto-recovery is disabled (workflow.auto_recover=false)',
      details: { completedTasks: logAnalysis.completedTasks.length, inProgress: logAnalysis.inProgressTask }
    };
  }

  // Auto-resume: consistent state + auto_recover + progress exists
  if (consistency.consistent && autoRecover && hasProgress) {
    return {
      mode: 'auto-resume',
      reason: `State is consistent with ${logAnalysis.completedTasks.length} completed task(s); auto-recovery enabled`,
      details: { completedTasks: logAnalysis.completedTasks, inProgress: logAnalysis.inProgressTask }
    };
  }

  // Fallback to manual review
  return {
    mode: 'manual-review',
    reason: 'Recovery conditions partially met; manual review recommended',
    details: { autoRecover, consistent: consistency.consistent, hasProgress }
  };
}

/**
 * Generate a human-readable recovery briefing report.
 *
 * @param {object} analysis - { logAnalysis, consistency, recoveryMode, staleLock, state }
 * @returns {string} Markdown-formatted briefing
 */
function generateRecoveryBriefing(analysis) {
  const { logAnalysis, consistency, recoveryMode, staleLock } = analysis;
  const lines = [
    '# Crash Recovery Briefing',
    '',
    '## Stale Lock',
    `- PID: ${staleLock?.pid || 'unknown'}`,
    `- Phase: ${staleLock?.phase || 'unknown'}`,
    `- Operation: ${staleLock?.operation || 'unknown'}`,
    `- Acquired: ${staleLock?.acquiredAt || 'unknown'}`,
    `- Last heartbeat: ${staleLock?.heartbeat || 'unknown'}`,
    ''
  ];

  lines.push('## Log Analysis');
  lines.push(`- Phase: ${logAnalysis.phaseNumber}`);
  lines.push(`- Total events: ${logAnalysis.events.length}`);
  lines.push(`- Completed tasks: ${logAnalysis.completedTasks.length > 0 ? logAnalysis.completedTasks.join(', ') : 'none'}`);
  lines.push(`- In-progress task: ${logAnalysis.inProgressTask || 'none'}`);
  if (logAnalysis.lastEvent) {
    lines.push(`- Last event: [${logAnalysis.lastEvent.type || '?'}] at ${logAnalysis.lastEvent.timestamp || '?'}`);
  }
  lines.push('');

  lines.push('## State Consistency');
  if (consistency.consistent) {
    lines.push('- Status: consistent');
  } else {
    lines.push('- Status: INCONSISTENT');
    for (const issue of consistency.issues) {
      lines.push(`  - [${issue.type}] ${issue.description}`);
      lines.push(`    Fix: ${issue.fix}`);
    }
  }
  lines.push('');

  lines.push('## Recovery Recommendation');
  lines.push(`- Mode: ${recoveryMode.mode}`);
  lines.push(`- Reason: ${recoveryMode.reason}`);
  lines.push('');

  if (recoveryMode.mode === 'auto-resume') {
    lines.push('## Next Action');
    lines.push('Run `devcortex recover --fix` to auto-resume from last checkpoint.');
  } else if (recoveryMode.mode === 'rollback') {
    lines.push('## Next Action');
    lines.push('Run `devcortex recover --rollback` to revert to pre-execution state.');
  } else {
    lines.push('## Next Action');
    lines.push('Review the issues above, then run:');
    lines.push('- `devcortex recover --fix` to attempt auto-repair and resume');
    lines.push('- `devcortex recover --rollback` to revert to pre-execution state');
    lines.push('- `devcortex recover --dismiss` to clear the stale lock without recovery');
  }

  return lines.join('\n');
}

/**
 * Auto-resume: repair state to last checkpoint and prepare for re-execution.
 * Clears the stale lock and updates state to reflect recovered position.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} logAnalysis - Output from analyzeLog()
 * @param {object} state - Current devcortex.json state
 * @returns {{ repaired: boolean, changes: string[], nextAction: string }}
 */
function autoResume(devcortexDir, logAnalysis, state) {
  const changes = [];

  // Guard: check max_retries before auto-resuming
  const maxRetries = state.timeout?.max_retries ?? 1;
  const currentStuckCount = state.phase?.stuck_count || 0;
  if (currentStuckCount >= maxRetries) {
    return {
      repaired: false,
      changes: [`Stuck count (${currentStuckCount}) reached max_retries (${maxRetries}). Manual intervention required.`],
      nextAction: 'Run /devcortex:recover --rollback or --dismiss manually'
    };
  }

  // Clear the stale lock
  clearStaleLock(devcortexDir);
  changes.push('Cleared stale lock');

  // Update phase status based on what was happening when the crash occurred
  if (state.phase) {
    if (state.phase.status === 'executing' && logAnalysis.inProgressTask) {
      // There was work in progress - set to planned so execution can retry
      syncPhaseStatus(state, 'planned', state.phase.current);
      changes.push(`Reset phase status from "executing" to "planned" (task "${logAnalysis.inProgressTask}" was in progress)`);
    } else if (state.phase.status === 'executing' && !logAnalysis.inProgressTask && logAnalysis.completedTasks && logAnalysis.completedTasks.length > 0) {
      // All tasks were completed — advance to executed so pipeline continues to review
      syncPhaseStatus(state, 'executed', state.phase.current);
      changes.push(`Advanced phase status to "executed" (all ${logAnalysis.completedTasks.length} tasks were completed)`);
    } else if (state.phase.status === 'executing') {
      // No task info available — conservative reset to planned
      syncPhaseStatus(state, 'planned', state.phase.current);
      changes.push(`Reset phase status to "planned" (no task progress info available)`);
    }

    // Record recovery in stuck tracking
    state.phase.stuck_count = (state.phase.stuck_count || 0) + 1;
    state.phase.last_stuck_at = new Date().toISOString();
    changes.push(`Incremented stuck_count to ${state.phase.stuck_count}`);
  }

  // Clear auto mode if it was active
  if (state.auto && state.auto.active) {
    state.auto.active = false;
    state.auto.current_step = null;
    changes.push('Deactivated auto mode');
  }

  // Write repaired state
  writeState(devcortexDir, state);
  changes.push('Wrote repaired state to devcortex.json and STATE.md');

  const nextAction = logAnalysis.inProgressTask
    ? `Re-execute from task "${logAnalysis.inProgressTask}" (${logAnalysis.completedTasks.length} task(s) already completed)`
    : `Resume execution for phase ${logAnalysis.phaseNumber}`;

  return { repaired: true, changes, nextAction };
}

/**
 * Rollback: revert state to pre-execution and clear partial artifacts.
 * Preserves logs for forensics but resets phase status.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} staleLock - The stale lock data
 * @param {object} state - Current devcortex.json state
 * @returns {{ rolledBack: boolean, changes: string[] }}
 */
function rollback(devcortexDir, staleLock, state) {
  const changes = [];

  // Clear the stale lock
  clearStaleLock(devcortexDir);
  changes.push('Cleared stale lock');

  // Reset phase status — status-aware: only roll back to pre-execution states
  if (state.phase) {
    const previousStatus = state.phase.status;
    const preExecStatuses = ['initialized', 'pending', 'mapped', 'ready', 'discussing', 'discussed', 'researching', 'planning', 'planned'];
    // If already in a pre-exec state, keep it; otherwise roll back to planned
    const targetStatus = preExecStatuses.includes(previousStatus) ? previousStatus : 'planned';
    if (previousStatus !== targetStatus) {
      syncPhaseStatus(state, targetStatus, state.phase.current, { force: true });
    }
    changes.push(`Phase status: "${previousStatus}" → "${targetStatus}"`);
  }

  // Clear auto mode if it was active
  if (state.auto?.active) {
    state.auto.active = false;
    state.auto.current_step = null;
    changes.push('Deactivated auto mode');
  }

  // Write rolled-back state
  writeState(devcortexDir, state);
  changes.push('Wrote rolled-back state to devcortex.json and STATE.md');

  return { rolledBack: true, changes };
}

/**
 * Master recovery entry point.
 * Detects stale lock, analyzes state, determines recovery mode, and acts.
 *
 * @param {string} devcortexDir - Path to .devcortex/ directory
 * @param {object} [opts] - Options
 * @param {boolean} [opts.fix=false] - Attempt auto-resume
 * @param {boolean} [opts.rollback=false] - Force rollback
 * @param {boolean} [opts.dismiss=false] - Clear lock without recovery
 * @returns {{ recovered: boolean, mode: string, briefing: string, nextAction: string|null, result: object|null }}
 */
function recover(devcortexDir, opts = {}) {
  // Step 1: Read current state
  const state = readState(devcortexDir);
  if (!state) {
    return {
      recovered: false,
      mode: 'none',
      briefing: 'No devcortex.json found. Nothing to recover.',
      nextAction: null,
      result: null
    };
  }

  // Step 2: Check for stale lock
  const lock = readLock(devcortexDir);
  let staleLock = null;

  if (lock) {
    const { stale, reason } = isLockStale(lock);
    if (stale) {
      staleLock = { ...lock, staleReason: reason };
    } else {
      return {
        recovered: false,
        mode: 'active',
        briefing: `Lock is active (PID ${lock.pid}). No recovery needed.`,
        nextAction: null,
        result: null
      };
    }
  }

  // No lock at all — check if state looks like it needs recovery
  if (!staleLock) {
    // Check for signs of interrupted execution without a lock
    if (state.phase?.status === 'executing' && !lock) {
      staleLock = { phase: state.phase.current, operation: 'unknown', pid: null, staleReason: 'No lock file but state is "executing"' };
    } else {
      return {
        recovered: false,
        mode: 'clean',
        briefing: 'No stale lock detected. System appears healthy.',
        nextAction: null,
        result: null
      };
    }
  }

  // Step 3: Dismiss mode — clear lock and reset synthetic-lock stuck state
  if (opts.dismiss) {
    clearStaleLock(devcortexDir);
    // If staleLock was synthetic (no lock file but state=executing), reset state to 'planned'
    if (staleLock && !lock && state.phase?.status === 'executing') {
      syncPhaseStatus(state, 'planned', state.phase.current, { force: true });
      writeState(devcortexDir, state);
    }
    return {
      recovered: true,
      mode: 'dismiss',
      briefing: 'Stale lock cleared.' + (staleLock && !lock ? ' State reset to planned.' : ' No state changes made.'),
      nextAction: 'Run your next command normally.',
      result: { dismissed: true }
    };
  }

  // Step 4: Analyze
  const logAnalysis = analyzeLog(devcortexDir, staleLock);
  const consistency = verifyStateConsistency(devcortexDir, state);
  const recoveryMode = determineRecoveryMode(logAnalysis, consistency, staleLock, state);

  const analysis = { logAnalysis, consistency, recoveryMode, staleLock, state };
  const briefing = generateRecoveryBriefing(analysis);

  // Step 5: Act based on mode or user request
  if (opts.rollback) {
    const result = rollback(devcortexDir, staleLock, state);
    return { recovered: result.rolledBack !== false, mode: 'rollback', briefing, nextAction: 'State rolled back. Re-run planning or execution.', result };
  }

  if (opts.fix) {
    const result = autoResume(devcortexDir, logAnalysis, state);
    return { recovered: result.repaired !== false, mode: 'auto-resume', briefing, nextAction: result.nextAction, result };
  }

  // Default: check mode — return briefing only
  return {
    recovered: false,
    mode: recoveryMode.mode,
    briefing,
    nextAction: null,
    result: { recommended: recoveryMode.mode, reason: recoveryMode.reason }
  };
}

module.exports = {
  analyzeLog,
  verifyStateConsistency,
  determineRecoveryMode,
  generateRecoveryBriefing,
  autoResume,
  rollback,
  recover
};
