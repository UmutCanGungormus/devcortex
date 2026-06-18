'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { output, error, success, prefix } = require('../core.cjs');
const { readState, writeState } = require('../state.cjs');
const { acquireLock, releaseLock } = require('../lock.cjs');
const { canSpend } = require('../cost.cjs');
const { checkTimeouts } = require('../stuck.cjs');
const { logEvent } = require('../logger.cjs');
const { isPhaseComplete } = require('../phase-utils.cjs');

/**
 * Run the auto command — the autonomous execution engine.
 *
 * Generates a "runbook" — a sequence of steps that tells Claude Code
 * how to chain the agent calls. Auto does NOT directly execute agents.
 * It calls the existing command modules (plan, execute, verify, complete)
 * which generate prompts. Auto chains these prompts into a single
 * compound instruction.
 *
 * Flags:
 *   --dry-run  Show the runbook without acquiring a lock or modifying state
 *   --stop     Stop auto mode, release lock, record history
 *   --phase N  Start from a specific phase number
 *   --json     Force JSON output
 *
 * @param {string[]} args - CLI arguments
 * @param {object} [opts] - Options (devcortexDir for testing)
 * @returns {object} Structured result
 */
async function run(args = [], opts = {}) {
  const { values } = parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean', default: false },
      stop: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      phase: { type: 'string' },
      json: { type: 'boolean', default: false }
    },
    strict: false
  });

  const devcortexDir = opts.devcortexDir || path.join(process.cwd(), '.devcortex');
  const state = readState(devcortexDir);

  if (!state) {
    error("No devcortex state found. Run 'devcortex init' first.");
    return { action: 'error', error: 'no-state', recovery: "Run 'devcortex init' to initialize a new project" };
  }

  // Ensure state.auto exists for all paths (including --stop, --dry-run)
  if (!state.auto) {
    state.auto = { active: false, started_at: null, current_step: null, phases_completed: 0, error_count: 0, max_errors: 3, max_operations: 100, max_duration_minutes: 120, history: [] };
  }

  // Handle --stop
  if (values.stop) return handleStop(devcortexDir, state);

  // Handle --dry-run
  if (values['dry-run']) return handleDryRun(devcortexDir, state, values);

  // Pre-flight checks
  if (!state.project || !state.project.initialized) {
    error("Project not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'not-initialized', recovery: "Run 'devcortex new-project' to initialize the project" };
  }

  // Validate --phase if provided
  if (values.phase !== undefined) {
    const parsed = parseInt(values.phase, 10);
    if (isNaN(parsed) || parsed < 1) {
      error(`--phase must be a positive integer, got: '${values.phase}'`);
      return { action: 'error', error: 'invalid-phase', recovery: "Provide a valid positive integer for --phase" };
    }
    const phaseTotal = state.phase?.total || state.phase?.phases?.length || 0;
    if (phaseTotal > 0 && parsed > phaseTotal) {
      error(`--phase ${parsed} exceeds total phases (${phaseTotal}).`);
      return { action: 'error', error: 'phase-out-of-range', recovery: `Phase number must be between 1 and ${phaseTotal}` };
    }
  }

  // Budget pre-flight: estimate a conservative cost for the auto run
  // budget_multiplier controls the fraction used for pre-flight check (default 0.5 = 50%)
  const budgetMultiplier = state.auto?.budget_multiplier ?? 0.5;
  const estimatedCost = (state.budget?.ceiling_usd || 10) * budgetMultiplier;
  const budgetCheck = canSpend(devcortexDir, estimatedCost);
  if (!budgetCheck.allowed) {
    error(`Budget exceeded: ${budgetCheck.reason}`);
    return { action: 'error', error: 'budget-exceeded', reason: budgetCheck.reason, budget_status: budgetCheck.budget_status, recovery: "Increase budget with: devcortex config budget.ceiling_usd <amount>" };
  }
  if (budgetCheck.reason) {
    output({ warning: budgetCheck.reason }, prefix(`Warning: ${budgetCheck.reason}`));
  }

  // Timeout pre-flight: check if already stuck
  const timeoutCheck = checkTimeouts(devcortexDir, state);
  if (timeoutCheck.tier === 'hard') {
    error(`Hard timeout active: ${timeoutCheck.message}`);
    return { action: 'error', error: 'hard-timeout', message: timeoutCheck.message, recovery: "Run 'devcortex recover --fix' to clear the timeout" };
  }

  // Acquire lock
  const lockResult = acquireLock(devcortexDir, {
    phase: state.phase.current,
    operation: 'auto',
    agent: 'orchestrator'
  });
  if (!lockResult.acquired) {
    error('Another operation is in progress. Use /devcortex:recover if this is a stale lock.');
    return { action: 'error', error: 'lock-held', previousLock: lockResult.previousLock, recovery: "Run 'devcortex recover --dismiss' to clear if stale, or wait for the other operation to finish" };
  }

  // Update state for auto mode — wrapped in try/finally to always release lock
  try {
    state.auto.active = true;
    state.auto.started_at = new Date().toISOString();
    state.auto.current_step = 'starting';
    state.auto.error_count = 0;
    state.auto.phases_completed = 0;
    writeState(devcortexDir, state);

    logEvent(devcortexDir, state.phase.current, {
      type: 'auto_start',
      phase: state.phase.current
    });

    // Build runbook
    const runbook = buildRunbook(devcortexDir, state, values);

    // Guard: empty runbook means nothing to do
    if (runbook.phases.length === 0) {
      state.auto.active = false;
      writeState(devcortexDir, state);
      logEvent(devcortexDir, state.phase.current, { type: 'auto_stop', reason: 'empty-runbook', phases_completed: 0 });
      const msg = 'Auto mode: nothing to do — all phases complete or no phases defined.';
      output({ action: 'auto-run', phases: [], totalSteps: 0, lockHeld: false }, prefix(msg));
      return { action: 'auto-run', phases: [], totalSteps: 0, lockHeld: false };
    }

    // Build result
    const result = {
      action: 'auto-run',
      ...runbook,
      lockHeld: false,
      instructions: buildInstructions(runbook, devcortexDir)
    };

    const humanLines = [
      prefix('Auto mode started'),
      prefix(`Phases: ${runbook.startPhase} → ${runbook.endPhase} (${runbook.phases.length} phases, ${runbook.totalSteps} steps)`),
      prefix(`Guardrails: max ${runbook.config.max_errors} errors, ${runbook.config.max_operations} ops, ${runbook.config.max_duration_minutes}m`),
      '',
      result.instructions
    ];
    output(result, humanLines.join('\n'));

    return result;
  } catch (err) {
    state.auto.active = false;
    try { writeState(devcortexDir, state); } catch { /* best effort */ }
    throw err;
  } finally {
    // Release lock — execution happens in the AI agent's turn, not in this process
    releaseLock(devcortexDir);
  }
}

/**
 * Build the runbook — a structured plan of phases and steps to execute.
 * @param {string} devcortexDir
 * @param {object} state
 * @param {object} options - Parsed CLI values
 * @returns {object} Runbook with phases, steps, and config
 */
function buildRunbook(devcortexDir, state, options) {
  const startPhase = options.phase ? parseInt(options.phase, 10) : (state.phase?.current || 1);
  const phaseTotal = state.phase?.total || state.phase?.phases?.length || 0;
  const maxPhases = state.auto?.max_phases || phaseTotal || 1;
  const endPhase = Math.min(startPhase + maxPhases - 1, phaseTotal || startPhase);

  const phases = [];
  for (let p = startPhase; p <= endPhase; p++) {
    const phaseInfo = Array.isArray(state.phase.phases)
      ? state.phase.phases.find(ph => typeof ph === 'object' && ph.number === p)
      : null;

    if (!phaseInfo) continue;
    if (isPhaseComplete(phaseInfo.status)) continue;

    phases.push({
      number: p,
      name: phaseInfo.name || `Phase ${p}`,
      status: phaseInfo.status || 'pending',
      steps: determineSteps(phaseInfo.status || 'pending', state)
    });
  }

  return {
    startPhase,
    endPhase,
    phases,
    totalSteps: phases.reduce((sum, p) => sum + p.steps.length, 0),
    config: {
      max_errors: state.auto.max_errors || 3,
      max_operations: state.auto.max_operations || 100,
      max_duration_minutes: state.auto.max_duration_minutes || 120,
      skip_discuss: state.auto.skip_discuss || false
    }
  };
}

/**
 * Determine which steps remain for a phase based on its current status.
 * The full pipeline is: discuss → plan → execute → review → verify → complete.
 * @param {string} currentStatus - Phase status string
 * @param {object} state - Devcortex state (for config flags)
 * @returns {string[]} Remaining step names
 */
function determineSteps(currentStatus, state) {
  const allSteps = ['discuss', 'plan', 'execute', 'review', 'verify', 'complete'];
  const statusToStep = {
    'initialized': 0,
    'pending': 0,
    'mapped': 0,
    'ready': 0,
    'discussing': 1,
    'discussed': 1,
    'researching': 0, // research is pre-plan — restart from discuss to ensure research gate
    'planning': 1,
    'planned': 2,
    'executing': 2,
    'executed': 3,
    'reviewing': 3,
    'reviewed': 4,
    'review-failed': 2,
    'verifying': 4,
    'verified': 5,
    'verification-failed': 2,
    'partial': 2,
    'paused': 2,
    'failed': 2,
    'complete': 6,
    'completed': 6
  };

  const normalizedStatus = (currentStatus || '').toLowerCase();
  const startIdx = statusToStep[normalizedStatus] || 0;
  let steps = allSteps.slice(startIdx);

  // Skip discuss if configured or if auto mode has skip_discuss
  if (state.auto && state.auto.skip_discuss && steps[0] === 'discuss') {
    steps = steps.slice(1);
  }

  return steps;
}

/**
 * Build human-readable instructions for Claude Code to follow.
 * This is the core output — a markdown runbook that tells the agent
 * exactly which commands to run in sequence.
 * @param {object} runbook - Built runbook
 * @param {string} devcortexDir - Path to .devcortex/
 * @returns {string} Markdown instruction text
 */
function buildInstructions(runbook, devcortexDir) {
  const lines = [];
  lines.push(`## Auto Mode — ${runbook.phases.length} phase${runbook.phases.length !== 1 ? 's' : ''}, ${runbook.totalSteps} steps`);
  lines.push(`Guardrails: max ${runbook.config.max_errors} errors, ${runbook.config.max_operations} operations, ${runbook.config.max_duration_minutes}m duration`);
  lines.push('');

  for (const phase of runbook.phases) {
    lines.push(`### Phase ${phase.number}: ${phase.name}`);
    lines.push(`Current status: ${phase.status}`);
    lines.push('');

    let stepNum = 1;
    for (const step of phase.steps) {
      switch (step) {
        case 'discuss':
          lines.push(`${stepNum}. Run: \`npx devcortex discuss --phase ${phase.number}\` → follow the discuss agent prompt`);
          break;
        case 'plan':
          lines.push(`${stepNum}. Run: \`npx devcortex plan --phase ${phase.number}\` → follow the planner agent prompt, then plan-checker loop`);
          break;
        case 'execute':
          lines.push(`${stepNum}. Run: \`npx devcortex execute --phase ${phase.number}\` → repeat until all plans executed`);
          break;
        case 'review':
          lines.push(`${stepNum}. Run: \`npx devcortex review --phase ${phase.number}\` → spawn reviewer agent, follow its prompt`);
          lines.push(`   After reviewer writes REVIEW.md, run: \`npx devcortex review --result --phase ${phase.number}\` to finalize`);
          lines.push(`   If review-failed: read REVIEW.md for issues, fix them, then repeat this step`);
          break;
        case 'verify':
          lines.push(`${stepNum}. Run: \`npx devcortex verify --phase ${phase.number}\` → follow the verifier agent prompt`);
          break;
        case 'complete':
          lines.push(`${stepNum}. Run: \`npx devcortex complete --phase ${phase.number}\` → advance to next phase`);
          break;
      }
      stepNum++;
    }
    lines.push('');
  }

  lines.push('### Error Recovery Decision Tree');
  lines.push('');
  lines.push('If a step fails, use this decision tree:');
  lines.push('');
  lines.push('1. **Test failure**: Re-run `npx devcortex execute --plan <failed-plan-id>` targeting the specific plan');
  lines.push('2. **Stuck/timeout**: Run `npx devcortex recover --fix` to clear lock and resume');
  lines.push('3. **Budget exceeded**: Run `npx devcortex auto --stop` and report to user');
  lines.push('4. **Review failed**: Read REVIEW.md for issues, fix via `execute`, then re-run review steps');
  lines.push('5. **Verification gaps_found**: Re-run execute for the gap files, then re-verify');
  lines.push('6. **Same step fails 3 times**: Stop auto mode — `npx devcortex auto --stop`');
  lines.push('');
  lines.push('**Loop guard**: If the same step is attempted 3 times, stop auto mode with LOOP DETECTED status.');
  lines.push('');
  lines.push('Between each step, check: `npx devcortex progress --cost` for budget status.');
  lines.push('');
  lines.push('### Completion');
  lines.push('- When all phases complete or auto stops, run: `npx devcortex auto --stop` to release the lock');

  return lines.join('\n');
}

/**
 * Handle --stop: deactivate auto mode, release lock, record history.
 * @param {string} devcortexDir
 * @param {object} state
 * @returns {object} Result
 */
function handleStop(devcortexDir, state) {
  const wasActive = state.auto.active;

  state.auto.active = false;
  state.auto.current_step = 'stopped';

  // Record history entry
  if (state.auto.started_at) {
    if (!Array.isArray(state.auto.history)) {
      state.auto.history = [];
    }
    state.auto.history.push({
      started: state.auto.started_at,
      ended: new Date().toISOString(),
      phases_completed: state.auto.phases_completed || 0,
      result: 'stopped',
      errors: state.auto.error_count || 0
    });
  }

  writeState(devcortexDir, state);
  const lockReleased = releaseLock(devcortexDir);
  if (!lockReleased) {
    output({ action: 'auto-stop-warning', warning: 'lock-owned-by-other-process' },
      prefix('Warning: lock held by another process. Use devcortex recover --dismiss to force-clear.'));
  }

  logEvent(devcortexDir, state.phase.current, {
    type: 'auto_stop',
    phases_completed: state.auto.phases_completed || 0
  });

  const result = {
    action: 'auto-stopped',
    phases_completed: state.auto.phases_completed || 0,
    was_active: wasActive
  };

  const msg = wasActive
    ? `Auto mode stopped. ${result.phases_completed} phase(s) completed.`
    : 'Auto mode was not active. Lock released.';
  output(result, prefix(msg));

  return result;
}

/**
 * Handle --dry-run: build and display the runbook without modifying state.
 * @param {string} devcortexDir
 * @param {object} state
 * @param {object} options - Parsed CLI values
 * @returns {object} Result
 */
function handleDryRun(devcortexDir, state, options) {
  if (!state.project || !state.project.initialized) {
    error("Project not initialized. Run '/devcortex:new-project' first.");
    return { action: 'error', error: 'not-initialized', recovery: "Run 'devcortex new-project' to initialize the project" };
  }

  const runbook = buildRunbook(devcortexDir, state, options);
  const instructions = buildInstructions(runbook, devcortexDir);

  const result = {
    action: 'auto-dry-run',
    ...runbook,
    instructions
  };

  const humanLines = [
    prefix('Auto mode dry run (no state changes)'),
    prefix(`Phases: ${runbook.startPhase} → ${runbook.endPhase} (${runbook.phases.length} phases, ${runbook.totalSteps} steps)`),
    '',
    instructions
  ];
  output(result, humanLines.join('\n'));

  return result;
}

module.exports = { run };
